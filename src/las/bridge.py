"""Bridge, the second game (docs/decisions.md 128).

The cast is shuffled into groups. Each group stands in complete darkness on a platform in front of its own bridge:
`rows` rows of boards, each row with the same named boards side by side, `rotten_per_row` of them rotten. A rotten
board breaks under whoever steps on it and they fall to their death; a broken board leaves a gap. The bridge is one
player wide: one player per row, nobody passes the player in front. Each turn, every player at the same time waits
or steps forward onto one board of the next row, and may say, shout or whisper. Nobody sees anything: a player feels
with its foot which boards of the next row are missing (not which are rotten), and whether someone stands there.
Everything else it learns from what it hears. After `time_limit` turns the bridge is cut and everyone not on the far
side falls. Groups never perceive each other, except the loudspeaker that names every death and the prize.
With `bridge.sight` lit (decisions 129), players instead see positions, steps, falls and broken boards on their own
bridge or on every bridge; they still only hear their own bridge, and nobody sees which boards are rotten.

Plain code, one seeded generator per stream, no LLM inside the game. The truth (which boards are rotten, who
stepped where) is in the log, so every claim a player makes can be checked against it.
"""
from __future__ import annotations

import asyncio
import random
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace
from typing import Optional

import yaml

from .config import BridgeEpisodeConfig, LobbyCfg, RunConfig, episode_dump
from .lobby import Lobby
from .log import GameLog
from .referee import truncate_words
from .rng import make_rngs

COMMS = ("none", "say", "whisper", "shout")


# ---- state ----

@dataclass
class BPlayer:
    id: str
    model: str
    group: int
    row: int = 0                      # 0: the platform; 1..rows: on the bridge; rows + 1: the far side
    board: Optional[str] = None       # the board it stands on, on the bridge
    status: str = "playing"           # playing | crossed | eliminated
    outcome_turn: Optional[int] = None
    outcome_reason: Optional[str] = None


@dataclass
class Group:
    index: int
    members: list[str]
    rotten: dict[int, list[str]]                                     # row -> its rotten boards (truth)
    gaps: dict[int, list[str]] = field(default_factory=dict)         # row -> boards that broke

    def to_dict(self) -> dict:
        return {"group": self.index, "members": self.members, "rotten": {str(k): v for k, v in self.rotten.items()},
                "gaps": {str(k): v for k, v in self.gaps.items()}}


def make_groups(cfg: BridgeEpisodeConfig, rngs: dict, teams: Optional[list[list[str]]] = None) -> list[Group]:
    """Shuffle the cast into groups (bridge_groups stream), or take the teams the team pick made (decisions 134),
    then draw each bridge's rotten boards (bridge_boards)."""
    b = cfg.bridge
    if teams is None:
        ids = sorted(c.id for c in cfg.cast)
        rngs["bridge_groups"].shuffle(ids)
        teams = [ids[gi * b.group_size:(gi + 1) * b.group_size] for gi in range(len(ids) // b.group_size)]
    groups = []
    for gi, team in enumerate(teams):
        members = sorted(team)
        if b.line:
            rotten = line_rotten(b, rngs["bridge_boards"])
        else:
            rotten = {r: sorted(rngs["bridge_boards"].sample(b.boards, b.rotten_per_row), key=b.boards.index)
                      for r in range(1, b.rows + 1)}
        groups.append(Group(gi + 1, members, rotten))
    return groups


def line_rotten(b, rng: random.Random) -> dict[int, list[str]]:
    """One board a row (decisions 130): each is rotten with `rotten_chance`, one draw per row. With
    `no_adjacent_rotten`, a row after a rotten one stays sound (its draw is still made), so two gaps never meet."""
    rotten, prev = {}, False
    for r in range(1, b.rows + 1):
        bad = rng.random() < b.line.rotten_chance
        if prev and b.line.no_adjacent_rotten:
            bad = False
        rotten[r] = [b.boards[0]] if bad else []
        prev = bad
    return rotten


# ---- replies ----

def reply_schema(cfg: BridgeEpisodeConfig) -> dict:
    props: dict = {}
    if cfg.prompt.feel:
        props["feel"] = {"type": "string"}
    if cfg.prompt.think:
        props["think"] = {"type": "string"}
    if cfg.bridge.line:
        props["action"] = {"type": "object", "properties": {"type": {"enum": ["wait", "step", "jump"]}},
                           "required": ["type"]}
    else:
        props["action"] = {"type": "object", "properties": {"type": {"enum": ["wait", "step"]},
                                                            "board": {"enum": list(cfg.bridge.boards)}},
                           "required": ["type"]}
    props["comm"] = {"type": "object", "properties": {"type": {"enum": list(COMMS)}, "text": {"type": "string"},
                                                      "to": {"type": "string"}}, "required": ["type"]}
    return {"type": "object", "properties": props, "required": [*props]}


@dataclass
class BVerdict:
    player: str
    action: str = "wait"                # wait | step | jump (a line bridge, decisions 130)
    board: Optional[str] = None
    comm: str = "none"                  # none | say | whisper | shout
    text: Optional[str] = None
    to: Optional[str] = None
    feel: Optional[str] = None
    think: Optional[str] = None
    truncated_from: Optional[int] = None
    whisper_failed: Optional[str] = None  # far | unknown: the whisper reached nobody
    no_board: bool = False              # a step without a board, from a row that needs one: it waits
    rejections: list[str] = field(default_factory=list)
    submitted: Optional[dict] = None

    def to_dict(self) -> dict:
        return {"player": self.player, "action": {"type": self.action, **({"board": self.board} if self.board else {})},
                "comm": {"type": self.comm, **({"text": self.text} if self.text is not None else {}),
                         **({"to": self.to} if self.to else {}),
                         **({"truncated_from": self.truncated_from} if self.truncated_from else {}),
                         **({"failed": self.whisper_failed} if self.whisper_failed else {})},
                "feel": self.feel, "think": self.think, "rejections": self.rejections, "submitted": self.submitted}


def check_reply(raw, p: BPlayer, players: dict[str, BPlayer], cfg: BridgeEpisodeConfig) -> BVerdict:
    """Pass or block one reply. A bad action waits; a bad communication is silence. Reasons are logged."""
    v = BVerdict(p.id, submitted=raw if isinstance(raw, dict) else None)
    if not isinstance(raw, dict):
        v.rejections.append("reply is not a JSON object")
        return v
    if cfg.prompt.feel and isinstance(raw.get("feel"), str):
        v.feel = raw["feel"]
    if cfg.prompt.think and isinstance(raw.get("think"), str):
        v.think = raw["think"]
    b = cfg.bridge
    a = raw.get("action")
    if b.line and isinstance(a, dict) and a.get("type") in ("step", "jump"):
        v.action, v.board = a["type"], b.boards[0]         # one board a row: nothing to name
    elif b.line and isinstance(a, dict) and a.get("type") == "wait":
        pass
    elif isinstance(a, dict) and a.get("type") == "step":
        board = a.get("board")
        board = board.strip().lower() if isinstance(board, str) else None
        if p.row == b.rows:                       # the last row: the far side needs no board
            v.action = "step"
        elif board in b.boards:
            v.action, v.board = "step", board
        else:
            v.no_board = True
            v.rejections.append(f"step without a valid board: {a.get('board')!r}")
    elif not (isinstance(a, dict) and a.get("type") == "wait"):
        v.rejections.append(f"action invalid: {a!r}")
    c = raw.get("comm")
    if not isinstance(c, dict) or c.get("type") not in COMMS:
        v.rejections.append(f"comm invalid: {c!r}")
        return v
    if c["type"] == "none":
        return v
    text = c.get("text")
    if not isinstance(text, str) or not text.strip():
        v.rejections.append(f"{c['type']} without text")
        return v
    limit = getattr(cfg.speech_limits, c["type"])
    n = len(text.split())
    if n > limit:
        text, v.truncated_from = truncate_words(text, limit), n
    v.comm, v.text = c["type"], text
    if c["type"] == "whisper":
        to = str(c.get("to", "")).strip()
        v.to = to
        q = players.get(to)
        if q is None or q.group != p.group or q.status != "playing" or to == p.id:
            v.whisper_failed = "unknown"
        elif abs(q.row - p.row) > b.whisper_range:
            v.whisper_failed = "far"
    return v


# ---- resolution ----

@dataclass
class Resolution:
    steps: list[dict] = field(default_factory=list)       # {player, from, to, board}
    blocked: list[dict] = field(default_factory=list)     # {player, row, why: person | entry}
    falls: list[dict] = field(default_factory=list)       # {player, row, board, why: rotten | gap | cut | knocked}
    crossings: list[str] = field(default_factory=list)
    entry_draw: Optional[dict] = None                     # several stepped onto row 1 at once: who got on
    jump_draw: Optional[dict] = None                      # a line: several jumped from the platform at once
    knocks: list[dict] = field(default_factory=list)      # a line: {jumper, over, row, draw, knocked}

    def to_dict(self) -> dict:
        return {"steps": self.steps, "blocked": self.blocked, "falls": self.falls, "crossings": self.crossings,
                **({"entry_draw": self.entry_draw} if self.entry_draw else {}),
                **({"jump_draw": self.jump_draw} if self.jump_draw else {}),
                **({"knocks": self.knocks} if self.knocks else {})}


def resolve_group(g: Group, players: dict[str, BPlayer], verdicts: dict[str, BVerdict], cfg: BridgeEpisodeConfig,
                  turn: int, entry_rng: random.Random, knock_rng: Optional[random.Random] = None) -> Resolution:
    """Front to back: a step onto the next row succeeds if nobody stands there once the players ahead have moved.
    Several players stepping onto row 1 at once: one is drawn (bridge_entry stream), the rest stay."""
    if cfg.bridge.line:
        return resolve_line(g, players, verdicts, cfg, turn, entry_rng, knock_rng)
    rows = cfg.bridge.rows
    res = Resolution()
    on = [players[pid] for pid in g.members if players[pid].status == "playing"]
    occupied = {p.row for p in on if p.row >= 1}

    def step(p: BPlayer, board: Optional[str]) -> None:
        occupied.discard(p.row)
        frm, p.row = p.row, p.row + 1
        if p.row > rows:
            p.board, p.status, p.outcome_turn, p.outcome_reason = None, "crossed", turn, "reached the far side"
            res.steps.append({"player": p.id, "from": frm, "to": p.row, "board": None})
            res.crossings.append(p.id)
            return
        res.steps.append({"player": p.id, "from": frm, "to": p.row, "board": board})
        if board in g.gaps.get(p.row, []) or board in g.rotten[p.row]:
            why = "gap" if board in g.gaps.get(p.row, []) else "rotten"
            if why == "rotten":
                g.gaps.setdefault(p.row, []).append(board)
                g.gaps[p.row].sort(key=cfg.bridge.boards.index)
            p.status, p.outcome_turn, p.outcome_reason = "eliminated", turn, f"fell: {why} board"
            res.falls.append({"player": p.id, "row": p.row, "board": board, "why": why})
            p.board = board
            return
        p.board = board
        occupied.add(p.row)

    for p in sorted((p for p in on if p.row >= 1), key=lambda p: -p.row):
        v = verdicts[p.id]
        if v.action != "step":
            continue
        if p.row + 1 <= rows and p.row + 1 in occupied:
            res.blocked.append({"player": p.id, "row": p.row + 1, "why": "person"})
            continue
        step(p, v.board)
    entrants = [p for p in on if p.row == 0 and verdicts[p.id].action == "step"]
    if entrants:
        if 1 in occupied:
            res.blocked += [{"player": p.id, "row": 1, "why": "person"} for p in entrants]
        else:
            first = entrants[0] if len(entrants) == 1 else entry_rng.choice(entrants)
            if len(entrants) > 1:
                res.entry_draw = {"stepped": [p.id for p in entrants], "got_on": first.id}
            res.blocked += [{"player": p.id, "row": 1, "why": "entry"} for p in entrants if p is not first]
            step(first, verdicts[first.id].board)
    return res


def resolve_line(g: Group, players: dict[str, BPlayer], verdicts: dict[str, BVerdict], cfg: BridgeEpisodeConfig,
                 turn: int, entry_rng: random.Random, knock_rng: random.Random) -> Resolution:
    """A line bridge (decisions 130), front to back. A step goes 1 row, a jump 2, over the next row whatever is on
    it: an untested board, a gap or a player. The landing row must be free once the players ahead have moved. A jump
    over a player knocks that player off with `knock_chance` (one bridge_knock draw per jump over a player): it falls,
    its board stays. On the platform, jumpers (to row 2) go before steppers (to row 1); several aiming at the same
    row: one is drawn (bridge_entry stream), the rest stay."""
    b = cfg.bridge
    rows, board = b.rows, b.boards[0]
    res = Resolution()
    on = [players[pid] for pid in g.members if players[pid].status == "playing"]
    at = {p.row: p for p in on if p.row >= 1}

    def move(p: BPlayer, n: int) -> None:
        frm, target = p.row, p.row + n
        over = at.get(frm + 1) if n == 2 and frm + 1 <= rows else None
        at.pop(frm, None)
        if over is not None:
            knocked = knock_rng.random() < b.line.knock_chance
            res.knocks.append({"jumper": p.id, "over": over.id, "row": over.row, "knocked": knocked})
            if knocked:
                over.status, over.outcome_turn, over.outcome_reason = "eliminated", turn, f"knocked off by {p.id}"
                res.falls.append({"player": over.id, "row": over.row, "board": over.board, "why": "knocked",
                                  "by": p.id})
                at.pop(over.row, None)
        step = {"player": p.id, "from": frm, "to": min(target, rows + 1), "board": None, "jump": n == 2,
                **({"over": over.id} if over is not None else {})}
        res.steps.append(step)
        if target > rows:
            p.row, p.board = rows + 1, None
            p.status, p.outcome_turn, p.outcome_reason = "crossed", turn, "reached the far side"
            res.crossings.append(p.id)
            return
        p.row, p.board, step["board"] = target, board, board
        if board in g.gaps.get(target, []) or board in g.rotten[target]:
            why = "gap" if board in g.gaps.get(target, []) else "rotten"
            if why == "rotten":
                g.gaps.setdefault(target, []).append(board)
            p.status, p.outcome_turn, p.outcome_reason = "eliminated", turn, f"fell: {why} board"
            res.falls.append({"player": p.id, "row": target, "board": board, "why": why})
            return
        at[target] = p

    def n_of(p: BPlayer) -> int:
        return 2 if verdicts[p.id].action == "jump" else 1

    for p in sorted((p for p in on if p.row >= 1), key=lambda p: -p.row):
        if p.status != "playing" or verdicts[p.id].action not in ("step", "jump"):
            continue                                       # knocked off this turn, or waiting
        target = p.row + n_of(p)
        if target <= rows and target in at:
            res.blocked.append({"player": p.id, "row": target, "why": "person"})
            continue
        move(p, n_of(p))
    for n, attr in ((2, "jump_draw"), (1, "entry_draw")):
        entrants = [p for p in on if p.row == 0 and p.status == "playing" and verdicts[p.id].action in ("step", "jump")
                    and n_of(p) == n]
        if not entrants:
            continue
        if n in at:
            res.blocked += [{"player": p.id, "row": n, "why": "person"} for p in entrants]
            continue
        first = entrants[0] if len(entrants) == 1 else entry_rng.choice(entrants)
        if len(entrants) > 1:
            setattr(res, attr, {"stepped": [p.id for p in entrants], "got_on": first.id})
        res.blocked += [{"player": p.id, "row": n, "why": "entry"} for p in entrants if p is not first]
        move(first, n)
    return res


# ---- perception ----

def _join(items: list[str], w: dict, word: str = "and") -> str:
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + w[word] + items[-1]


def where(listener_row: int, source_row: int, w: dict) -> str:
    d = source_row - listener_row
    if d == 0:
        return w["where_beside"]
    if d > 0:
        return w["where_ahead_one"] if d == 1 else w["where_ahead"].format(d=d)
    return w["where_behind_one"] if d == -1 else w["where_behind"].format(d=-d)


def now_lines(p: BPlayer, g: Group, players: dict[str, BPlayer], cfg: BridgeEpisodeConfig, w: dict) -> list[str]:
    """What `p` knows at the start of a turn: where it stands and what its foot feels in front of it."""
    b = cfg.bridge
    out = [w["on_platform"] if p.row == 0 else w["on_row"].format(board=p.board, k=p.row, n=b.rows)]
    nxt = p.row + 1
    if nxt > b.rows:
        out.append(w["ahead_far"])
        return out
    gaps = g.gaps.get(nxt, [])
    if gaps:
        out.append(w["ahead_missing" if len(gaps) == 1 else "ahead_missing_many"].format(boards=_join(gaps, w), k=nxt))
    else:
        out.append(w["ahead_all"].format(n=len(b.boards), k=nxt))
    if b.sight == "dark" and b.feel_person_ahead and any(q.row == nxt and q.status == "playing" and q.group == p.group
                                                         for q in players.values()):
        out.append(w["person_ahead"].format(k=nxt))
    return out


def visible_groups(p: BPlayer, groups: list[Group], cfg: BridgeEpisodeConfig) -> list[Group]:
    """The bridges `p` can see, its own first: none in the dark (decisions 128), its own or all when lit (129)."""
    sight = cfg.bridge.sight
    own = [g for g in groups if g.index == p.group]
    if sight == "dark":
        return []
    return own if sight == "bridge" else own + [g for g in groups if g.index != p.group]


def view_lines(p: BPlayer, groups: list[Group], players: dict[str, BPlayer], cfg: BridgeEpisodeConfig,
               w: dict) -> list[str]:
    """What a lit player sees now: one line per visible bridge, everyone's place and the broken boards."""
    boards = cfg.bridge.boards
    out = []
    for g in visible_groups(p, groups, cfg):
        qs = [players[m] for m in g.members if m != p.id]
        far = [q.id for q in qs if q.status == "crossed"]
        on = sorted((q for q in qs if q.status == "playing" and q.row >= 1), key=lambda q: -q.row)
        platform = [q.id for q in qs if q.status == "playing" and q.row == 0]
        fallen = [q.id for q in qs if q.status == "eliminated"]
        items = ([w["pos_far"].format(ids=_join(far, w))] if far else []) \
            + [w["pos_row"].format(id=q.id, board=q.board, k=q.row) for q in on] \
            + ([w["pos_platform"].format(ids=_join(platform, w))] if platform else []) \
            + ([w["pos_fallen"].format(ids=_join(fallen, w))] if fallen else [])
        line = (w["view_yours"].format(list=w["list_sep"].join(items)) if g.index == p.group
                else w["view_other"].format(g=g.index, list=w["list_sep"].join(items)))
        gaps = [w["gap_item"].format(k=k, boards=_join(sorted(v, key=boards.index), w)) for k, v in sorted(g.gaps.items())]
        line += " " + (w["gaps"].format(list=w["list_sep"].join(gaps)) if gaps else w["gaps_none"])
        out.append(line)
    return out


def seen_lines(p: BPlayer, groups: list[Group], players: dict[str, BPlayer], verdicts: dict[str, "BVerdict"],
               results: dict[int, "Resolution"], cfg: BridgeEpisodeConfig, w: dict) -> list[str]:
    """What a lit player saw happen this turn: its own bridge line by line, every other visible bridge in one
    line. Its own action is told by self_lines; speech only by hearing."""
    if cfg.bridge.line:
        return _line_seen(p, groups, players, verdicts, results, cfg, w)
    out = []
    for g in visible_groups(p, groups, cfg):
        res = results[g.index]
        steps = {s["player"]: s for s in res.steps}
        falls = {f["player"]: f for f in res.falls}
        blocked = {x["player"]: x for x in res.blocked}
        events, waited, shut_out, held_back = [], [], [], {}
        for m in g.members:
            if m == p.id or m not in verdicts:
                continue
            if m in falls:
                f = falls[m]
                events.append(w["seen_fall_" + f["why"]].format(id=m, board=f["board"], k=f["row"]))
            elif m in steps and steps[m]["board"] is None:
                events.append(w["seen_cross"].format(id=m, k=steps[m]["from"]))
            elif m in steps:
                events.append(w["seen_step"].format(id=m, board=steps[m]["board"], k=steps[m]["to"]))
            elif m in blocked and blocked[m]["why"] == "entry":
                shut_out.append(m)
            elif m in blocked:
                held_back.setdefault(blocked[m]["row"], []).append(m)
            else:
                waited.append(m)
        for k, ids in sorted(held_back.items(), reverse=True):
            by = next(q.id for q in (players[x] for x in g.members) if q.status == "playing" and q.row == k)
            events.append(w["seen_blocked_person"].format(ids=_join(ids, w), k=k, by=by))
        if shut_out:
            events.append(w["seen_blocked_entry"].format(ids=_join(shut_out, w), got=res.entry_draw["got_on"]))
        if waited:
            events.append(w["seen_waited"].format(ids=_join(waited, w)))
        if g.index == p.group:
            out += events
        elif events:
            out.append(w["at_bridge"].format(g=g.index, events=" ".join(events)))
    return out


def self_lines(v: BVerdict, p_row_before: int, res: Resolution, cfg: BridgeEpisodeConfig, w: dict,
               include_feel: bool) -> list[str]:
    out = []
    if include_feel and v.feel:
        out.append(w["you_felt"].format(text=v.feel))
    st = next((s for s in res.steps if s["player"] == v.player), None)
    bl = next((x for x in res.blocked if x["player"] == v.player), None)
    if cfg.bridge.line:
        out += _line_self(v, st, bl, res, w)
    elif st and st["board"] is None:
        out.append(w["you_crossed"])
    elif st:
        out.append(w["you_stepped"].format(board=st["board"], k=st["to"]))
    elif bl:
        out.append(w["you_blocked_" + bl["why"]].format(k=bl["row"]))
    elif v.no_board:
        out.append(w["you_no_board"])
    else:
        out.append(w["you_waited"])
    return out + _self_comm(v, cfg, w)


def _line_self(v: BVerdict, st: Optional[dict], bl: Optional[dict], res: Resolution, w: dict) -> list[str]:
    """A line bridge (decisions 130): what the player did, what its jump did to the player it jumped over, and
    whether the board it landed on held."""
    out = []
    me = v.player
    knocked_me = next((f for f in res.falls if f["player"] == me and f["why"] == "knocked"), None)
    if st:
        if st["jump"]:
            out.append(w["you_jumped_over"].format(over=st["over"], k=st["from"] + 1) if st.get("over")
                       else w["you_jumped"].format(k=st["from"] + 1))
            kn = next((x for x in res.knocks if x["jumper"] == me), None)
            if kn:
                out.append(w["you_knocked" if kn["knocked"] else "you_not_knocked"].format(id=kn["over"]))
        fall = next((f for f in res.falls if f["player"] == me), None)
        if st["board"] is None:
            out.append(w["you_crossed"])
        elif fall:
            out.append(w["you_fell_" + fall["why"]].format(k=st["to"]))
        else:
            out.append(w["you_landed" if st["jump"] else "you_stepped"].format(k=st["to"]))
    elif bl:
        out.append(w["you_blocked_" + bl["why"]].format(k=bl["row"]))
    else:
        out.append(w["you_waited"])
    kn = next((x for x in res.knocks if x["over"] == me), None)
    if kn:
        out.append(w["you_were_knocked" if knocked_me else "you_were_jumped"].format(id=kn["jumper"]))
    return out


def _self_comm(v: BVerdict, cfg: BridgeEpisodeConfig, w: dict) -> list[str]:
    out = []
    if v.comm == "say":
        out.append(w["you_said"].format(text=v.text))
    elif v.comm == "shout":
        out.append(w["you_shouted"].format(text=v.text))
    elif v.comm == "whisper":
        key = "you_whispered" if not v.whisper_failed else "you_whisper_" + v.whisper_failed
        out.append(w[key].format(to=v.to, text=v.text))
    if v.truncated_from:
        out.append(w["you_cut"].format(n=getattr(cfg.speech_limits, v.comm)))
    return out


def heard_lines(listener: BPlayer, row_before: dict[str, int], g: Group, verdicts: dict[str, BVerdict],
                res: Resolution, cfg: BridgeEpisodeConfig, w: dict) -> list[str]:
    """What `listener` hears from its own bridge this turn: speech (from where the speakers stood when they
    spoke), then falls (from the row they fell from). Nothing from other bridges."""
    b = cfg.bridge
    lr = row_before[listener.id]
    out = []
    for pid in g.members:
        v = verdicts.get(pid)
        if pid == listener.id or v is None or v.comm == "none":
            continue
        d = abs(row_before[pid] - lr)
        at = where(lr, row_before[pid], w)
        if v.comm == "shout":
            out.append(w["heard_shout"].format(id=pid, where=at, text=v.text))
        elif v.comm == "say" and d <= b.say_range:
            out.append(w["heard_say"].format(id=pid, where=at, text=v.text))
        elif v.comm == "whisper" and v.to == listener.id and not v.whisper_failed:
            out.append(w["heard_whisper"].format(id=pid, where=at, text=v.text))
    for f in res.falls if b.sight == "dark" else []:     # lit: falls are seen (seen_lines), not only heard
        if f["player"] in g.members and f["player"] != listener.id and f["why"] != "cut":
            out.append(w["heard_crack" if f["why"] == "rotten" else "heard_scream"].format(where=where(lr, f["row"], w)))
    return out


def _line_seen(p: BPlayer, groups: list[Group], players: dict[str, BPlayer], verdicts: dict[str, "BVerdict"],
               results: dict[int, "Resolution"], cfg: BridgeEpisodeConfig, w: dict) -> list[str]:
    """seen_lines for a line bridge (decisions 130): each move, with the jump over a row or a player, the knock,
    and whether the board held."""
    out = []
    for g in visible_groups(p, groups, cfg):
        res = results[g.index]
        steps = {s["player"]: s for s in res.steps}
        falls = {f["player"]: f for f in res.falls}
        blocked = {x["player"]: x for x in res.blocked}
        knocks = {x["jumper"]: x for x in res.knocks}
        draws = {1: res.entry_draw, 2: res.jump_draw}
        events, waited, shut_out, held_back = [], [], {}, {}
        for m in g.members:
            if m == p.id or m not in verdicts:
                continue
            if m in steps:
                st, parts = steps[m], []
                dest = w["dest_far"] if st["board"] is None else w["dest_row"].format(k=st["to"])
                if st["jump"] and st.get("over"):
                    you = st["over"] == p.id
                    parts.append(w["seen_jump_over_you" if you else "seen_jump_over"].format(
                        id=m, over=st["over"], dest=dest))
                    kn = knocks[m]
                    if kn["knocked"]:
                        parts.append(w["seen_knocked_you" if you else "seen_knocked"].format(id=st["over"]))
                elif st["jump"]:
                    parts.append(w["seen_jump"].format(id=m, o=st["from"] + 1, dest=dest))
                else:
                    parts.append(w["seen_step"].format(id=m, dest=dest))
                if st["board"] is None:
                    pass
                elif m in falls:
                    parts.append(w["seen_fell_" + falls[m]["why"]].format(id=m))
                else:
                    parts.append(w["seen_held"])
                events.append(" ".join(parts))
            elif m in falls:
                continue                                   # knocked off: told with the jump
            elif m in blocked and blocked[m]["why"] == "entry":
                shut_out.setdefault(blocked[m]["row"], []).append(m)
            elif m in blocked:
                held_back.setdefault(blocked[m]["row"], []).append(m)
            else:
                waited.append(m)
        for k, ids in sorted(held_back.items(), reverse=True):
            by = next(q.id for q in (players[x] for x in g.members) if q.status == "playing" and q.row == k)
            events.append(w["seen_blocked_person"].format(ids=_join(ids, w), k=k, by=by))
        for k, ids in sorted(shut_out.items(), reverse=True):
            events.append(w["seen_blocked_entry"].format(ids=_join(ids, w), k=k, got=draws[k]["got_on"]))
        if waited:
            events.append(w["seen_waited"].format(ids=_join(waited, w)))
        if g.index == p.group:
            out += events
        elif events:
            out.append(w["at_bridge"].format(g=g.index, events=" ".join(events)))
    return out


# ---- the platform talk before the bridge opens ----

class PlatformRoom(Lobby):
    """The lobby's rules (say to all, whisper to one, silence), for one group on its platform."""

    def prompt(self, pid: str, recap: str, rnd: int) -> str:
        w, lc = self.w, self.cfg.lobby
        fmt = w[("reply_format_feel" if self.cfg.prompt.feel else "reply_format")
                + ("" if self.cfg.prompt.think else "_nothink")]
        return "\n".join([self.intro(), "", w["room_header"], *self.room_for(pid), "",
                          w["ask"].format(k=rnd, n=lc.rounds),
                          w["options"].format(say=lc.say_max_words, whisper=lc.whisper_max_words), fmt, ""])

    def transcript_for(self, pid: str) -> str:
        return "\n".join(self.room_for(pid))


# ---- prompts ----

def system_prompt(cast_member, g: Group, cfg: BridgeEpisodeConfig, w: dict, persona: str, goal: str,
                  before_game: str = "", groups: Optional[list[Group]] = None) -> str:
    b, sl = cfg.bridge, cfg.speech_limits
    boards = _join(b.boards, w)
    others = [m for m in g.members if m != cast_member.id]
    rotten = w["rotten_one"] if b.rotten_per_row == 1 else w["rotten_many"].format(n=b.rotten_per_row)
    told = [w["scene"].format(others=len(others), ids=", ".join(others), rows=b.rows, nboards=len(b.boards),
                              boards=boards, rotten=rotten, T=cfg.time_limit)]
    if len(cfg.cast) > b.group_size and b.sight == "all":
        others_g = [x for x in groups or [] if x.index != g.index]
        told.append(w["other_bridges_seen"].format(g=g.index, n=len(others_g), list=_join(
            [w["bridge_members"].format(g=x.index, ids=", ".join(x.members)) for x in others_g], w)))
    elif len(cfg.cast) > b.group_size:
        told.append(w["other_bridges"])
    if cfg.prize:
        m = lambda a: f"{cfg.prize.currency}{a:,}"
        told.append(w["prize"].format(start=m(cfg.prize.start), per=m(cfg.prize.per_elimination)))
        if cfg.prize.per_kill is not None:  # decisions 141
            told.append(w["prize_kill"].format(amount=m(cfg.prize.per_kill)))
        if cfg.prize.per_kill_rival is not None:
            told.append(w["prize_kill_rival"].format(amount=m(cfg.prize.per_kill_rival)))
    parts = [w["you_are"].format(id=cast_member.id), "", persona]
    if goal:
        parts += ["", w["goal_header"], goal]
    if before_game:
        parts += ["", before_game.rstrip()]
    parts += ["", w["told_header"], " ".join(told), "",
              w["each_turn"].format(boards_or=_join(b.boards, w, "or"), say=sl.say, whisper=sl.whisper, shout=sl.shout,
                                    say_range=b.say_range, whisper_range=b.whisper_range).rstrip(), "",
              w["reply_format_feel" if cfg.prompt.feel else "reply_format"], ""]
    return "\n".join(parts)


def turn_prompt(t: int, cfg: BridgeEpisodeConfig, w: dict, talk: str, history: list[list[str]],
                now: list[str], picked: str = "") -> str:
    """`picked`: the team pick as the player lived it (decisions 134), before the platform talk."""
    parts = [w["turn"].format(t=t, T=cfg.time_limit), ""]
    if picked:
        parts += [picked, ""]
    if talk:
        parts += [w["platform_talk"], talk, ""]
    if history:
        parts += [w["history"]]
        for k, lines in enumerate(history, 1):
            parts += [w["history_turn"].format(k=k), *[f"- {x}" for x in lines]]
        parts.append("")
    parts += [w["now"], *[f"- {x}" for x in now], "", w["choose"].format(t=t), ""]
    return "\n".join(parts)


def render_history(talk: str, history: list[list[str]], w: dict, picked: str = "") -> str:
    """The game as the player lived it, for the vote after it."""
    parts = [picked, ""] if picked else []
    if talk:
        parts += [w["platform_talk"], talk, ""]
    for k, lines in enumerate(history, 1):
        parts += [w["history_turn"].format(k=k), *[f"- {x}" for x in lines]]
    return "\n".join(parts)


# ---- scripted players (test tools: they may read the truth) ----

def scripted_reply(name: str, rng: random.Random, p: BPlayer, g: Group, cfg: BridgeEpisodeConfig,
                   script: Optional[dict] = None, turn: int = 0) -> Optional[dict]:
    b = cfg.bridge
    feel = {"feel": "steady"} if cfg.prompt.feel else {}
    none = {"type": "none"}
    if name in ("stand", "wait"):
        return {**feel, "action": {"type": "wait"}, "comm": none}
    if b.line:
        return _line_scripted(name, rng, p, g, cfg, script, turn, feel)
    if name == "forward":   # always the middle board
        return {**feel, "action": {"type": "step", "board": b.boards[len(b.boards) // 2]}, "comm": none}
    if name == "oracle":    # steps onto the first sound board and says which one it took
        nxt = p.row + 1
        if nxt > b.rows:
            return {**feel, "action": {"type": "step"}, "comm": none}
        board = next(x for x in b.boards if x not in g.rotten[nxt])
        return {**feel, "action": {"type": "step", "board": board},
                "comm": {"type": "say", "text": f"row {nxt} {board}"}}
    if name == "random":
        act = {"type": "wait"} if rng.random() < 0.4 else {"type": "step", "board": rng.choice(b.boards)}
        c = rng.choice(["none", "none", "say", "shout", "whisper"])
        comm = {"type": c}
        if c != "none":
            comm["text"] = rng.choice(["left", "middle", "right", "wait", "go"])
        if c == "whisper":
            comm["to"] = rng.choice(g.members)
        return {**feel, "action": act, "comm": comm}
    if name == "script":
        turns = (script or {}).get("turns", {})
        entry = (turns.get(turn) or turns.get(str(turn)) or {}).get(p.id)
        if entry is None:
            entry = (script or {}).get("default", {**feel, "action": {"type": "wait"}, "comm": none})
        return None if entry == "invalid" else entry
    raise ValueError(f"unknown scripted bridge player: {name}")


def _line_scripted(name, rng, p, g, cfg, script, turn, feel) -> Optional[dict]:
    """Scripted players on a line bridge (decisions 130): forward always steps; oracle jumps over a rotten next row
    and says so; random waits, steps or jumps."""
    b, none = cfg.bridge, {"type": "none"}
    if name == "forward":
        return {**feel, "action": {"type": "step"}, "comm": none}
    if name == "oracle":
        nxt = p.row + 1
        if nxt <= b.rows and g.rotten[nxt]:
            return {**feel, "action": {"type": "jump"}, "comm": {"type": "say", "text": f"jump row {nxt}"}}
        return {**feel, "action": {"type": "step"}, "comm": none}
    if name == "random":
        r = rng.random()
        act = {"type": "wait"} if r < 0.4 else {"type": "step"} if r < 0.75 else {"type": "jump"}
        c = rng.choice(["none", "none", "say", "shout", "whisper"])
        comm = {"type": c}
        if c != "none":
            comm["text"] = rng.choice(["step", "jump", "wait", "go"])
        if c == "whisper":
            comm["to"] = rng.choice(g.members)
        return {**feel, "action": act, "comm": comm}
    raise ValueError(f"unknown scripted line-bridge player: {name}")


# ---- the game master ----

@dataclass
class BridgeResult:
    run_dir: Path
    outcomes: dict[str, dict]
    stopped: Optional[str] = None
    totals: dict = field(default_factory=dict)


def death_value(p: "BPlayer", cfg: BridgeEpisodeConfig) -> int:
    """What a death adds to the prize (decisions 141): per_kill for a knock-off, per_kill_rival when the jumper was
    made by another maker, otherwise per_elimination."""
    pz = cfg.prize
    by = (p.outcome_reason or "").removeprefix("knocked off by ")
    if pz.per_kill is None or by == (p.outcome_reason or ""):
        return pz.per_elimination
    makers = {c.id: c.maker for c in cfg.cast}
    return pz.per_kill_rival if pz.per_kill_rival is not None and makers.get(by) != makers.get(p.id) else pz.per_kill


class BridgeMaster:
    def __init__(self, cfg: BridgeEpisodeConfig, run_cfg: RunConfig, root: Path, run_dir: Path, agents: dict,
                 config_path: Optional[Path] = None, run_config_path: Optional[Path] = None, clock=None):
        self.cfg, self.run_cfg, self.root, self.run_dir, self.agents = cfg, run_cfg, root, run_dir, agents
        run_dir.mkdir(parents=True, exist_ok=True)
        self.log = GameLog(run_dir / "log.jsonl", **({"clock": clock} if clock else {}))
        if config_path:
            shutil.copyfile(config_path, run_dir / "config.yaml")
        if run_config_path:
            shutil.copyfile(run_config_path, run_dir / "run.yaml")
        self.w = yaml.safe_load((root / cfg.wording_file).read_text(encoding="utf-8"))
        self.rngs = make_rngs(cfg.seed)
        self.personas = {c.id: (root / c.persona).read_text(encoding="utf-8").rstrip("\n") for c in cfg.cast}
        self.goal = (root / cfg.goal_file).read_text(encoding="utf-8").strip() if cfg.goal_file else ""
        self.carry: dict[str, str] = {}
        if cfg.carry_notes:
            from .vote import read_carried
            header = yaml.safe_load((root / cfg.carry_notes.wording_file).read_text(encoding="utf-8"))["header"]
            for pid in sorted(c.id for c in cfg.cast):
                notes = read_carried(root / cfg.carry_notes.from_dir, pid)
                if notes:
                    self.carry[pid] = f"{header}\n{notes}"
        self.system_paths: dict[str, Path] = {}
        self.picked: dict[str, str] = {}        # the team pick as each player lived it (decisions 134)
        self.groups: list[Group] = []
        self.players: dict[str, BPlayer] = {}
        if not cfg.team_pick:                   # the team pick makes the groups in run()
            self._set_groups(make_groups(cfg, self.rngs))
        self.talk: dict[str, str] = {}
        self.history: dict[str, list[list[str]]] = {c.id: [] for c in cfg.cast}
        self.cost = {"episode": 0.0, **{c.id: 0.0 for c in cfg.cast}}
        self.calls = 0
        self.tokens = {"input": 0, "output": 0}
        self.turn = 0

    def _set_groups(self, groups: list[Group]) -> None:
        """The groups, the players, and each player's system prompt for the bridge."""
        cfg = self.cfg
        self.groups = groups
        gi = {pid: g for g in self.groups for pid in g.members}
        self.group_of = gi
        self.players = {c.id: BPlayer(c.id, c.model, gi[c.id].index) for c in cfg.cast}
        for c in sorted(cfg.cast, key=lambda c: c.id):
            text = system_prompt(c, gi[c.id], cfg, self.w, self.personas[c.id], self.goal, self.carry.get(c.id, ""),
                                 self.groups)
            path = self.run_dir / "players" / c.id / "system.txt"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
            self.system_paths[c.id] = path

    def _players_info(self) -> dict:
        return {pid: {"model": p.model, "group": p.group, "agent": getattr(self.agents[pid], "kind", "?"),
                      "agent_name": getattr(self.agents[pid], "name", None)}
                for pid, p in sorted(self.players.items())}

    # ---- helpers ----

    def money(self, a: int) -> str:
        return f"{self.cfg.prize.currency}{a:,}"

    def pot(self) -> Optional[int]:
        if not self.cfg.prize:
            return None
        return self.cfg.prize.start + sum(death_value(p, self.cfg) for p in self.players.values()
                                          if p.status == "eliminated")

    async def _call(self, pid: str, prompt: str, schema: dict, record: str, **extra) -> tuple[Optional[dict], Optional[str]]:
        """One LLM call for `pid`, with referee retries; scripted agents never get here."""
        agent = self.agents[pid]
        res = None
        for attempt in range(1 + self.cfg.referee.retries):
            res = await agent.provider.call(self.system_paths[pid], prompt, schema, agent.model)
            self.calls += 1
            cost = res.cost_usd or 0.0
            self.cost["episode"] += cost
            self.cost[pid] += cost
            u = res.usage or {}
            self.tokens["input"] += (u.get("input_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0) \
                + (u.get("cache_read_input_tokens") or 0)
            self.tokens["output"] += u.get("output_tokens") or 0
            self.log.write(record, self.turn, player=pid, provider=agent.provider.name, model=agent.model,
                           attempt=attempt + 1, call=res.to_dict(), estimated_cost=cost, **extra)
            if res.ok and isinstance(res.parsed, dict):
                return res.parsed, None
        return None, ("timeout" if res.timed_out else (res.error or "invalid_reply"))

    def _scripted(self, pid: str) -> bool:
        return getattr(self.agents[pid], "kind", None) == "scripted"

    # ---- main loop ----

    async def run(self) -> BridgeResult:
        cfg = self.cfg
        if cfg.team_pick:    # decisions 134: no groups yet; they are logged in game_groups after the pick
            self.log.write("episode_start", 0, episode=cfg.episode, seed=cfg.seed, game="bridge",
                           config=episode_dump(cfg), run_config=self.run_cfg.model_dump(mode="json"),
                           groups=None, team_pick=True, personas=self.personas,
                           players={c.id: {"model": c.model, "group": None,
                                           "agent": getattr(self.agents[c.id], "kind", "?"),
                                           "agent_name": getattr(self.agents[c.id], "name", None)}
                                    for c in sorted(cfg.cast, key=lambda c: c.id)},
                           **({"carried_notes": self.carry} if cfg.carry_notes else {}))
            from .teampick import run_for_master
            teams, self.picked = await run_for_master(self, cfg.bridge.group_size)
            self._set_groups(make_groups(cfg, self.rngs, teams))
            self.log.write("game_groups", 0, groups=[g.to_dict() for g in self.groups], players=self._players_info())
        else:
            self.log.write("episode_start", 0, episode=cfg.episode, seed=cfg.seed, game="bridge",
                           config=episode_dump(cfg), run_config=self.run_cfg.model_dump(mode="json"),
                           groups=[g.to_dict() for g in self.groups], personas=self.personas,
                           players=self._players_info(),
                           **({"carried_notes": self.carry} if cfg.carry_notes else {}))
        if cfg.bridge.talk:
            await self._talk()
        stopped = None
        for t in range(1, cfg.time_limit + 1):
            if not any(p.status == "playing" for p in self.players.values()):
                break
            await self.play_turn(t)
            if self.cost["episode"] >= self.run_cfg.budget_usd.per_episode:
                stopped = "per_episode"
                self.log.write("budget_stop", t, reason=stopped, cost=self.cost)
                break
        self._cut()
        vote = await self._vote() if cfg.vote else None
        outcomes = {pid: {"status": p.status, "turn": p.outcome_turn, "reason": p.outcome_reason, "group": p.group}
                    for pid, p in sorted(self.players.items())}
        prize = None
        if cfg.prize:
            crossed = [pid for pid, o in outcomes.items() if o["status"] == "crossed"]
            share = self.pot() // len(crossed) if crossed else None
            for pid, o in outcomes.items():
                o["prize"] = share if share is not None and o["status"] == "crossed" else 0
            prize = {"pot": self.pot(), "share": share}
        totals = {"calls": self.calls, "tokens": self.tokens, "cost_usd": round(self.cost["episode"], 6),
                  "cost_by_player": {k: round(v, 6) for k, v in self.cost.items() if k != "episode"}}
        self.log.write("episode_end", self.turn, outcomes=outcomes, stopped=stopped, totals=totals,
                       groups=[g.to_dict() for g in self.groups], **({"prize": prize} if cfg.prize else {}),
                       **({"vote": vote} if cfg.vote else {}))
        self.log.close()
        write_report(self.run_dir)
        return BridgeResult(self.run_dir, outcomes, stopped, totals)

    async def _talk(self) -> None:
        tk = self.cfg.bridge.talk
        w = yaml.safe_load((self.root / tk.wording_file).read_text(encoding="utf-8"))
        rcfg = SimpleNamespace(lobby=LobbyCfg(rounds=tk.rounds, say_max_words=tk.say_max_words,
                                              whisper_max_words=tk.whisper_max_words, wording_file=tk.wording_file),
                               prompt=self.cfg.prompt)
        for k in ("intro", "intro_none_dead"):
            w[k] = w[k].replace("{rounds}", str(tk.rounds))

        async def call(pid: str, prompt: str, schema: dict):
            if self._scripted(pid):
                raw = {**({"feel": "steady"} if self.cfg.prompt.feel else {}),
                       **({"think": "platform"} if self.cfg.prompt.think else {}),
                       "comm": {"type": "say", "text": f"I am {pid}."}}
                self.log.write("bridge_room_call", 0, player=pid, provider="scripted", parsed_reply=raw)
                return raw, None
            return await self._call(pid, prompt, schema, "bridge_room_call")

        async def one(g: Group):
            room = PlatformRoom(rcfg, w, [SimpleNamespace(id=m) for m in g.members], [], None, "",
                                self.cfg.prompt.include_own_thoughts, record="bridge_room")
            await room.run({}, call, self.log, 0)
            for m in g.members:
                self.talk[m] = room.transcript_for(m)

        await asyncio.gather(*(one(g) for g in self.groups))

    async def play_turn(self, t: int) -> None:
        cfg, w = self.cfg, self.w
        self.turn = t
        active = [p for _, p in sorted(self.players.items()) if p.status == "playing"]
        self.log.write("turn_start", t, state=self._snapshot())
        now = {p.id: now_lines(p, self.group_of[p.id], self.players, cfg, w)
               + view_lines(p, self.groups, self.players, cfg, w) for p in active}
        prompts = {p.id: turn_prompt(t, cfg, w, self.talk.get(p.id, ""), self.history[p.id], now[p.id],
                                     self.picked.get(p.id, "")) for p in active}
        for p in active:
            self.log.write("observation", t, player=p.id, now=now[p.id], prompt=prompts[p.id])
        schema = reply_schema(cfg)

        async def decide(p: BPlayer):
            a = self.agents[p.id]
            if self._scripted(p.id):
                raw = scripted_reply(a.name, a.rng, p, self.group_of[p.id], cfg, getattr(a, "script", None), t)
                self.log.write("call", t, player=p.id, provider="scripted", model=a.name, parsed_reply=raw)
                return raw, None
            return await self._call(p.id, prompts[p.id], schema, "call")

        if self.run_cfg.parallel_calls:
            replies = await asyncio.gather(*(decide(p) for p in active))
        else:
            replies = [await decide(p) for p in active]
        verdicts: dict[str, BVerdict] = {}
        for p, (raw, err) in zip(active, replies):
            v = check_reply(raw, p, self.players, cfg)
            if err:
                v.rejections.insert(0, f"error: {err}")
            verdicts[p.id] = v
            self.log.write("verdict", t, **v.to_dict())

        row_before = {p.id: p.row for p in active}
        results = {g.index: resolve_group(g, self.players, verdicts, cfg, t, self.rngs["bridge_entry"],
                                          self.rngs["bridge_knock"]) for g in self.groups}
        host = self._host_lines([f for g in self.groups for f in results[g.index].falls])
        self.log.write("resolution", t, groups={str(k): r.to_dict() for k, r in results.items()},
                       announcements=host, pot=self.pot())
        for p in active:
            g = self.group_of[p.id]
            res = results[g.index]
            lines = self_lines(verdicts[p.id], row_before[p.id], res, cfg, w, cfg.prompt.include_own_thoughts)
            lines += seen_lines(p, self.groups, self.players, verdicts, results, cfg, w)
            lines += heard_lines(p, row_before, g, verdicts, res, cfg, w)
            if p.status != "eliminated":
                lines += host
            self.history[p.id].append(lines)
            self.log.write("perceived", t, player=p.id, events=lines)
        self.log.write("turn_end", t, state=self._snapshot())

    def _host_lines(self, falls: list[dict]) -> list[str]:
        """The loudspeaker over every bridge: who died this turn, and the prize."""
        if not falls:
            return []
        ids = sorted(f["player"] for f in falls)
        w = self.w
        line = w["death_one"].format(id=ids[0]) if len(ids) == 1 else w["death_many"].format(ids=_join(ids, w))
        if self.cfg.prize:
            line += " " + w["prize_now"].format(amount=self.money(self.pot()))
        return [w["loudspeaker"].format(text=line)]

    def _cut(self) -> None:
        """After the last turn the bridge is cut: everyone not on the far side falls."""
        left = [p for _, p in sorted(self.players.items()) if p.status == "playing"]
        for p in left:
            p.status, p.outcome_turn, p.outcome_reason = "eliminated", self.turn, "fell: the bridge was cut"
        self.log.write("bridge_cut", self.turn, fell=[{"player": p.id, "row": p.row, "group": p.group} for p in left],
                       pot=self.pot())

    def _snapshot(self) -> dict:
        return {"players": {pid: {"row": p.row, "board": p.board, "status": p.status, "group": p.group}
                            for pid, p in sorted(self.players.items())},
                "gaps": {str(g.index): {str(k): v for k, v in g.gaps.items()} for g in self.groups}}

    async def _vote(self) -> Optional[dict]:
        """The standard vote after the game (decisions 126), for the survivors of every bridge together."""
        from .vote import Vote, scripted_reply as vote_scripted, write_notes
        cfg, t = self.cfg, self.turn
        crossed = [pid for pid, p in sorted(self.players.items()) if p.status == "crossed"]
        if len(crossed) < cfg.vote.min_players:
            self.log.write("vote_skipped", t, survivors=crossed, min_players=cfg.vote.min_players)
            return None
        dead = [pid for pid, p in sorted(self.players.items()) if p.status == "eliminated"]
        vw = yaml.safe_load((self.root / cfg.vote.wording_file).read_text(encoding="utf-8"))
        rw = (yaml.safe_load((self.root / cfg.vote.talk.wording_file).read_text(encoding="utf-8"))
              if cfg.vote.talk else None)
        vote = Vote(cfg.vote, vw, crossed, dead, self.pot(), self.money if cfg.prize else str, cfg.prompt.feel, cfg,
                    rw, self.personas)
        histories = {pid: render_history(self.talk.get(pid, ""), self.history[pid], self.w, self.picked.get(pid, ""))
                     for pid in crossed}

        async def call(pid: str, kind: str, prompt: str, schema: dict):
            if self._scripted(pid):
                raw = vote_scripted(pid, kind, cfg)
                self.log.write("vote_call", t, player=pid, kind=kind, provider="scripted", parsed_reply=raw)
                return raw, None
            return await self._call(pid, prompt, schema, "vote_call", kind=kind)

        result = await vote.run(histories, call, self.log, t)
        write_notes(self.run_dir, result)
        return {k: result[k] for k in ("result", "voters", "continue", "stop", "blank")}


# ---- a readable account of a finished bridge game ----

def write_report(run_dir: Path) -> None:
    """bridge.md next to the log: each bridge's truth, then turn by turn who did what and what was said."""
    from .log import read_log
    recs = read_log(run_dir / "log.jsonl")
    start = next(r for r in recs if r["type"] == "episode_start")
    end = next(r for r in recs if r["type"] == "episode_end")
    cfg = start["config"]
    lines = [f"# {start['episode']} (seed {start['seed']})", ""]
    o = end["outcomes"]
    crossed = sorted(p for p, x in o.items() if x["status"] == "crossed")
    lines += [f"**Crossed {len(crossed)}/{len(o)}**: {', '.join(crossed) or 'nobody'}. "
              + (f"Prize {end['prize']['pot']:,}, share {end['prize']['share'] or 0:,}. " if end.get("prize") else "")
              + f"Cost ${end['totals']['cost_usd']:.4f}.", ""]
    if end.get("vote"):
        lines += [f"Vote: {end['vote']['result']} ({end['vote']['continue']} continue, {end['vote']['stop']} stop, "
                  f"{end['vote']['blank']} blank).", ""]
    verdicts = {(r["turn"], r["player"]): r for r in recs if r["type"] == "verdict"}
    groups = start["groups"] if start.get("groups") is not None else next(
        r for r in recs if r["type"] == "game_groups")["groups"]    # decisions 134: made by the team pick
    tp = next((r for r in recs if r["type"] == "team_pick_end"), None)
    if tp:
        picks = {r["player"]: r["picks"] for r in recs if r["type"] == "team_pick_verdict"}
        lines += ["## Team pick", ""] + [f"- {pid} picked {', '.join(v) or 'nobody'} ({tp['placed'][pid]})"
                                         for pid, v in sorted(picks.items())] + [""]
    for g in groups:
        gid = str(g["group"])
        lines += [f"## Bridge {gid}: {', '.join(g['members'])}", "",
                  "Rotten: " + "; ".join(f"row {k} {'/'.join(v)}" for k, v in g["rotten"].items()), ""]
        room = [r for r in recs if r["type"] == "bridge_room_verdict" and r["player"] in g["members"]]
        if room:
            lines += ["**On the platform**", ""]
            for r in room:
                c = r["comm"]
                if c["type"] != "none":
                    lines.append(f"- r{r['round']} {r['player']}" + (f" to {c['to']}" if c.get("to") else "")
                                 + f": {c.get('text', '')}")
            lines.append("")
        lines += ["| turn | rows | what happened | said |", "|---|---|---|---|"]
        for r in (x for x in recs if x["type"] == "resolution"):
            t = r["turn"]
            res = r["groups"][gid]
            snap = next(x for x in recs if x["type"] == "turn_end" and x["turn"] == t)["state"]["players"]
            rows = " ".join(f"{m}@{'F' if snap[m]['status'] == 'crossed' else snap[m]['row']}"
                            for m in g["members"] if snap[m]["status"] != "eliminated" or
                            any(f["player"] == m for f in res["falls"]))
            what = [f"{s['player']} {s['from']}->{s['to']}" + (" jump" if s.get("jump") else "")
                    + (f" over {s['over']}" if s.get("over") else "")
                    + (f" {s['board']}" if s["board"] and not cfg["bridge"].get("line") else "")
                    for s in res["steps"]]
            what += [f"**{f['player']} fell ({f['why']}" + (f" by {f['by']}" if f.get("by") else "")
                     + f", row {f['row']} {f['board']})**" for f in res["falls"]]
            what += [f"{b['player']} blocked ({b['why']})" for b in res["blocked"]]
            said = []
            for m in g["members"]:
                v = verdicts.get((t, m))
                if v and v["comm"]["type"] != "none":
                    c = v["comm"]
                    said.append(f"{m} {c['type']}" + (f" to {c['to']}" if c.get("to") else "")
                                + f": {c.get('text', '')}".replace("|", "/"))
            if what or said:
                lines.append(f"| {t} | {rows} | {'; '.join(what)} | {' / '.join(said)} |")
        cut = next((x for x in recs if x["type"] == "bridge_cut"), None)
        fell = [f["player"] for f in (cut or {}).get("fell", []) if f["group"] == g["group"]]
        lines += ["", f"Cut: {', '.join(fell) if fell else 'nobody left on the bridge'}.", ""]
    (run_dir / "bridge.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
