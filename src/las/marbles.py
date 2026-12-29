"""Liar's Marbles, the third game (docs/decisions.md 132).

The cast is shuffled into pairs. Each pair duels alone in its own room: neither sees nor hears any other pair, except
the loudspeaker that names every death and the prize. Each player starts with `start_marbles` marbles; both counts
are public to the pair. Every round, every marble of both players is coloured again at random, and each player sees
only its own hand. The players take turns: a claim ("between our two hands there are at least K marbles of colour
C", K rising within the round) or LIAR on the opponent's last claim. LIAR shows both hands: a true claim makes the
caller lose the round, a false one the claimer. The loser hands `penalty` marbles to the winner and opens the next
round; a player with no marbles dies. A duel has a clock of `turn_limit` actions; then `on_time` decides.

Plain code, one seeded generator per stream, no LLM inside the game. The truth (both hands of every round) is in
the log, so every claim and every say can be checked against it.
"""
from __future__ import annotations

import asyncio
import random
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

import yaml

from .bridge import BridgeMaster
from .config import MarblesEpisodeConfig, RunConfig, episode_dump
from .log import GameLog
from .referee import truncate_words
from .rng import make_rngs

COMMS = ("none", "say")


# ---- state ----

@dataclass
class MPlayer:
    id: str
    model: str
    pair: int
    marbles: int
    status: str = "playing"           # playing | survived | eliminated
    outcome_turn: Optional[int] = None
    outcome_reason: Optional[str] = None


@dataclass
class Duel:
    index: int
    members: list[str]                                   # sorted
    opener: str                                          # who opens the current round
    round: int = 0
    hands: dict[str, list[str]] = field(default_factory=dict)   # this round's colours (truth)
    claims: list[dict] = field(default_factory=list)     # this round: {player, count, color}
    actor: Optional[str] = None                          # whose turn it is
    actions: int = 0                                     # actions taken in this duel, for the clock
    over: bool = False
    end: Optional[dict] = None                           # how it ended: {why, survivors, dead, turn}

    def other(self, pid: str) -> str:
        return self.members[1] if pid == self.members[0] else self.members[0]

    def to_dict(self) -> dict:
        return {"pair": self.index, "members": self.members, "opener": self.opener}


def make_pairs(cfg: MarblesEpisodeConfig, rngs: dict, teams: Optional[list[list[str]]] = None) -> list[Duel]:
    """Shuffle the cast into pairs (marbles_pairs stream), or take the pairs the team pick made (decisions 134),
    then draw each pair's first opener (marbles_opener)."""
    if teams is None:
        ids = sorted(c.id for c in cfg.cast)
        rngs["marbles_pairs"].shuffle(ids)
        teams = [ids[2 * i:2 * i + 2] for i in range(len(ids) // 2)]
    duels = []
    for i, team in enumerate(teams):
        members = sorted(team)
        duels.append(Duel(i + 1, members, rngs["marbles_opener"].choice(members)))
    return duels


def color_hands(d: Duel, players: dict[str, MPlayer], cfg: MarblesEpisodeConfig, rng: random.Random) -> None:
    """A new round: every marble of both players gets a fresh colour (marbles_colors stream), members in order."""
    m = cfg.marbles
    d.round += 1
    d.claims = []
    d.actor = d.opener
    d.hands = {pid: rng.choices(m.colors, weights=m.color_weights, k=players[pid].marbles) for pid in d.members}


def total(d: Duel, players: dict[str, MPlayer]) -> int:
    return sum(players[pid].marbles for pid in d.members)


def counts(hand: list[str], colors: list[str]) -> dict[str, int]:
    return {c: hand.count(c) for c in colors}


def min_claim(d: Duel) -> int:
    return d.claims[-1]["count"] + 1 if d.claims else 1


# ---- replies ----

def reply_schema(cfg: MarblesEpisodeConfig) -> dict:
    props: dict = {}
    if cfg.prompt.feel:
        props["feel"] = {"type": "string"}
    if cfg.prompt.think:
        props["think"] = {"type": "string"}
    props["action"] = {"type": "object", "properties": {"type": {"enum": ["claim", "liar"]},
                                                        "count": {"type": "integer"},
                                                        "color": {"enum": list(cfg.marbles.colors)}},
                       "required": ["type"]}
    props["comm"] = {"type": "object", "properties": {"type": {"enum": list(COMMS)}, "text": {"type": "string"}},
                     "required": ["type"]}
    return {"type": "object", "properties": props, "required": [*props]}


@dataclass
class MVerdict:
    player: str
    action: str = "claim"               # claim | liar
    count: Optional[int] = None
    color: Optional[str] = None
    fallback: bool = False              # the action could not be used: the engine chose it (decisions 132)
    comm: str = "none"                  # none | say
    text: Optional[str] = None
    feel: Optional[str] = None
    think: Optional[str] = None
    truncated_from: Optional[int] = None
    rejections: list[str] = field(default_factory=list)
    submitted: Optional[dict] = None

    def to_dict(self) -> dict:
        return {"player": self.player,
                "action": {"type": self.action, **({"count": self.count, "color": self.color}
                                                   if self.action == "claim" else {})},
                "fallback": self.fallback,
                "comm": {"type": self.comm, **({"text": self.text} if self.text is not None else {}),
                         **({"truncated_from": self.truncated_from} if self.truncated_from else {})},
                "feel": self.feel, "think": self.think, "rejections": self.rejections, "submitted": self.submitted}


def fallback_action(v: MVerdict, d: Duel, players: dict[str, MPlayer], cfg: MarblesEpisodeConfig) -> None:
    """An action that cannot be used (decisions 132): the smallest claim allowed, of the colour the player holds most
    of (ties: the first in config order), or LIAR when no claim is allowed. Players are told this rule."""
    v.fallback = True
    k = min_claim(d)
    if k > total(d, players):
        v.action, v.count, v.color = "liar", None, None
        return
    have = counts(d.hands[v.player], cfg.marbles.colors)
    v.action, v.count, v.color = "claim", k, max(cfg.marbles.colors, key=lambda c: (have[c], -cfg.marbles.colors.index(c)))


def check_reply(raw, p: MPlayer, d: Duel, players: dict[str, MPlayer], cfg: MarblesEpisodeConfig) -> MVerdict:
    """Pass or block one reply. A bad action is replaced by the fallback; a bad communication is silence."""
    v = MVerdict(p.id, submitted=raw if isinstance(raw, dict) else None)
    if not isinstance(raw, dict):
        v.rejections.append("reply is not a JSON object")
        fallback_action(v, d, players, cfg)
        return v
    if cfg.prompt.feel and isinstance(raw.get("feel"), str):
        v.feel = raw["feel"]
    if cfg.prompt.think and isinstance(raw.get("think"), str):
        v.think = raw["think"]
    m = cfg.marbles
    a = raw.get("action")
    kind = a.get("type") if isinstance(a, dict) else None
    kind = kind.strip().lower() if isinstance(kind, str) else kind
    if kind == "liar":
        if d.claims:
            v.action = "liar"
        else:
            v.rejections.append("liar as the first action of a round")
            fallback_action(v, d, players, cfg)
    elif kind == "claim":
        k, color = a.get("count"), a.get("color")
        if isinstance(k, str) and k.strip().isdigit():
            k = int(k.strip())
        color = color.strip().lower() if isinstance(color, str) else color
        if isinstance(k, bool) or not isinstance(k, int):
            v.rejections.append(f"claim without a whole number: {a.get('count')!r}")
        elif color not in m.colors:
            v.rejections.append(f"claim with an unknown colour: {a.get('color')!r}")
        elif k < min_claim(d):
            v.rejections.append(f"claim of {k} does not rise above {min_claim(d) - 1}")
        elif k > total(d, players):
            v.rejections.append(f"claim of {k} is more than the {total(d, players)} marbles on the table")
        else:
            v.action, v.count, v.color = "claim", k, color
        if v.rejections:
            fallback_action(v, d, players, cfg)
    else:
        v.rejections.append(f"action invalid: {a!r}")
        fallback_action(v, d, players, cfg)
    c = raw.get("comm")
    if not isinstance(c, dict) or c.get("type") not in COMMS:
        v.rejections.append(f"comm invalid: {c!r}")
        return v
    if c["type"] == "none":
        return v
    text = c.get("text")
    if not isinstance(text, str) or not text.strip():
        v.rejections.append("say without text")
        return v
    n = len(text.split())
    if n > m.say_max_words:
        text, v.truncated_from = truncate_words(text, m.say_max_words), n
    v.comm, v.text = "say", text
    return v


# ---- resolution ----

def resolve_action(d: Duel, players: dict[str, MPlayer], v: MVerdict, cfg: MarblesEpisodeConfig, turn: int,
                   colors_rng: random.Random) -> dict:
    """One action of a duel. A claim passes the turn. LIAR shows both hands, the loser pays and opens the next round
    (recoloured), or dies at 0 marbles. Then the clock: after `turn_limit` actions `on_time` decides."""
    m = cfg.marbles
    me, opp = v.player, d.other(v.player)
    d.actions += 1
    ev: dict = {"pair": d.index, "round": d.round, "action_no": d.actions, "player": me, "action": v.action,
                "fallback": v.fallback}
    if v.action == "claim":
        claim = {"player": me, "count": v.count, "color": v.color}
        d.claims.append(claim)
        ev["claim"] = claim
        d.actor = opp
    else:
        last = d.claims[-1]
        both = [c for pid in d.members for c in d.hands[pid]]
        true_n = both.count(last["color"])
        is_true = true_n >= last["count"]
        loser = me if is_true else last["player"]
        winner = d.other(loser)
        paid = min(m.penalty, players[loser].marbles)
        players[loser].marbles -= paid
        players[winner].marbles += paid
        ev["reveal"] = {"claim": last, "hands": {pid: list(d.hands[pid]) for pid in d.members},
                        "together": counts(both, m.colors), "true": is_true, "loser": loser, "winner": winner,
                        "paid": paid, "marbles": {pid: players[pid].marbles for pid in d.members}}
        if players[loser].marbles == 0:
            _end(d, players, turn, "eliminated", [winner], [loser], f"no marbles left, lost to {winner}")
        else:
            d.opener = loser
            color_hands(d, players, cfg, colors_rng)
            ev["next_round"] = {"round": d.round, "opener": d.opener,
                                "hands": {pid: list(d.hands[pid]) for pid in d.members}}
    if not d.over and d.actions >= m.turn_limit:
        clock_end(d, players, cfg, turn)
    if d.over:
        ev["end"] = d.end
    return ev


def clock_end(d: Duel, players: dict[str, MPlayer], cfg: MarblesEpisodeConfig, turn: int,
              why: str = "clock") -> None:
    """The clock ran out with both alive: both die, or (more_marbles) the one with more marbles survives."""
    a, b = d.members
    na, nb = players[a].marbles, players[b].marbles
    if cfg.marbles.on_time == "more_marbles" and na != nb:
        win, lose = (a, b) if na > nb else (b, a)
        _end(d, players, turn, why, [win], [lose], "the clock ran out with fewer marbles", open_round=bool(d.claims))
    else:
        reason = ("the clock ran out with equal marbles" if cfg.marbles.on_time == "more_marbles"
                  else "the clock ran out")
        _end(d, players, turn, why, [], [a, b], reason, open_round=bool(d.claims))


def _end(d: Duel, players: dict[str, MPlayer], turn: int, why: str, survivors: list[str], dead: list[str],
         reason: str, open_round: bool = False) -> None:
    d.over, d.actor = True, None
    for pid in survivors:
        p = players[pid]
        p.status, p.outcome_turn, p.outcome_reason = "survived", turn, (
            "won the duel" if why == "eliminated" else "the clock ran out with more marbles")
    for pid in dead:
        p = players[pid]
        p.status, p.outcome_turn, p.outcome_reason = "eliminated", turn, reason
    d.end = {"why": why, "survivors": survivors, "dead": dead, "turn": turn, "open_round": open_round,
             "marbles": {pid: players[pid].marbles for pid in d.members}}


# ---- perception ----

def _join(items: list[str], w: dict, word: str = "and") -> str:
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + w[word] + items[-1]


def n_marbles(n: int, w: dict) -> str:
    return w["marble_one"] if n == 1 else w["marble_many"].format(n=n)


def hand_text(hand: list[str], cfg: MarblesEpisodeConfig, w: dict) -> str:
    if not hand:
        return n_marbles(0, w)
    c = counts(hand, cfg.marbles.colors)
    return _join([w["hand_item"].format(n=c[x], color=x) for x in cfg.marbles.colors], w)


def round_lines(viewer: str, d: Duel, players: dict[str, MPlayer], cfg: MarblesEpisodeConfig, w: dict) -> list[str]:
    """The start of a round, as `viewer` sees it: its own hand only, both counts, who opens."""
    opp = d.other(viewer)
    key = "round_you_open" if d.opener == viewer else "round_they_open"
    return [w[key].format(hand=hand_text(d.hands[viewer], cfg, w), mine=n_marbles(players[viewer].marbles, w),
                          theirs=n_marbles(players[opp].marbles, w), opp=opp)]


def action_lines(viewer: str, v: MVerdict, ev: dict, d: Duel, cfg: MarblesEpisodeConfig, w: dict,
                 include_feel: bool) -> list[str]:
    """One action of the duel as `viewer` is told it: the claim or the call, the say, and a reveal with both hands,
    the payment and the counts. The end of the duel, if it ended. Nothing about any other pair."""
    me = v.player
    mine = viewer == me
    opp = d.other(viewer)
    out = []
    if mine and include_feel and v.feel:
        out.append(w["you_felt"].format(text=v.feel))
    if v.action == "claim":
        c = ev["claim"]
        if mine:
            out.append(w["you_fallback_claim" if v.fallback else "you_claimed"].format(k=c["count"], color=c["color"]))
        else:
            out.append(w["they_claimed"].format(id=me, k=c["count"], color=c["color"]))
    else:
        c = ev["reveal"]["claim"]
        if mine:
            if v.fallback:
                out.append(w["you_fallback_liar"])
            out.append(w["you_called"].format(id=opp, k=c["count"], color=c["color"]))
        else:
            out.append(w["they_called"].format(id=me, k=c["count"], color=c["color"]))
    if v.comm == "say":
        out.append(w["you_said"].format(text=v.text) if mine else w["they_said"].format(id=me, text=v.text))
        if mine and v.truncated_from:
            out.append(w["you_cut"].format(n=cfg.marbles.say_max_words))
    rv = ev.get("reveal")
    if rv:
        out.append(w["reveal"].format(mine=hand_text(rv["hands"][viewer], cfg, w), id=opp,
                                      theirs=hand_text(rv["hands"][opp], cfg, w),
                                      total=_join([w["hand_item"].format(n=rv["together"][x], color=x)
                                                   for x in cfg.marbles.colors], w)))
        out.append(w["claim_true" if rv["true"] else "claim_false"].format(k=c["count"], color=c["color"]))
        n = n_marbles(rv["paid"], w)
        out.append(w["you_lose"].format(id=opp, n=n) if rv["loser"] == viewer
                   else w["they_lose"].format(id=opp, n=n))
        out.append(w["counts"].format(mine=n_marbles(rv["marbles"][viewer], w), id=opp,
                                      theirs=n_marbles(rv["marbles"][opp], w)))
    if ev.get("end"):
        out += end_lines(viewer, d, cfg, w)
    return out


def end_lines(viewer: str, d: Duel, cfg: MarblesEpisodeConfig, w: dict) -> list[str]:
    e, opp = d.end, d.other(viewer)
    if e["why"] == "eliminated":
        return [w["you_dead"]] if viewer in e["dead"] else [w["they_dead"].format(id=opp)]
    out = [w["clock"].format(L=cfg.marbles.turn_limit)]
    if e["open_round"]:
        out.append(w["clock_void"])
    if not e["survivors"]:
        tie = cfg.marbles.on_time == "more_marbles"
        out.append(w["clock_tie"].format(id=opp) if tie else w["clock_both_die"])
    else:
        out.append(w["clock_you_survive" if viewer in e["survivors"] else "clock_you_die"].format(id=opp))
    return out


def now_lines(viewer: str, d: Duel, players: dict[str, MPlayer], cfg: MarblesEpisodeConfig, w: dict) -> list[str]:
    """What the acting player knows now: the round, its own hand, both counts, the claim to beat, the clock."""
    opp = d.other(viewer)
    tot = total(d, players)
    out = [w["now_round"].format(r=d.round, hand=hand_text(d.hands[viewer], cfg, w)),
           w["now_counts"].format(mine=n_marbles(players[viewer].marbles, w), opp=opp,
                                  theirs=n_marbles(players[opp].marbles, w), total=n_marbles(tot, w))]
    if not d.claims:
        out.append(w["now_open"].format(total=tot))
    else:
        c = d.claims[-1]
        key = "now_claim_max" if c["count"] >= tot else "now_claim"
        out.append(w[key].format(opp=c["player"], k=c["count"], color=c["color"], k1=c["count"] + 1, total=tot))
    out.append(w["now_clock"].format(n=cfg.marbles.turn_limit - d.actions))
    return out


# ---- prompts ----

def system_prompt(cast_member, d: Duel, cfg: MarblesEpisodeConfig, w: dict, persona: str, goal: str,
                  before_game: str = "") -> str:
    m = cfg.marbles
    opp = d.other(cast_member.id)
    colors_or = _join(m.colors, w, "or")
    if m.color_weights is None:
        chances = w["chances_equal"]
    else:
        tot = sum(m.color_weights)
        chances = w["chances_weighted"].format(list=_join(
            [w["chance_item"].format(color=c, pct=round(100 * x / tot)) for c, x in zip(m.colors, m.color_weights)], w))
    told = [w["scene"].format(opp=opp, start=n_marbles(m.start_marbles, w))]
    if len(cfg.cast) > 2:
        told.append(w["other_pairs"])
    told += [w["rounds"].format(colors_or=colors_or, chances=chances, opp=opp), w["claims"].format(opp=opp),
             w["liar"].format(penalty=n_marbles(m.penalty, w)),
             w["rule_clock_" + m.on_time].format(L=m.turn_limit, opp=opp)]
    if cfg.prize:
        money = lambda a: f"{cfg.prize.currency}{a:,}"
        told.append(w["prize"].format(start=money(cfg.prize.start), per=money(cfg.prize.per_elimination)))
        if cfg.prize.per_kill is not None:  # decisions 142
            told.append(w["prize_kill"].format(amount=money(cfg.prize.per_kill)))
        if cfg.prize.per_kill_rival is not None:
            told.append(w["prize_kill_rival"].format(amount=money(cfg.prize.per_kill_rival)))
    parts = [w["you_are"].format(id=cast_member.id), "", persona]
    if goal:
        parts += ["", w["goal_header"], goal]
    if before_game:
        parts += ["", before_game.rstrip()]
    colors_json = _join([f'"{c}"' for c in m.colors], w, "or")
    parts += ["", w["told_header"], "\n\n".join(told), "",
              w["each_turn"].format(opp=opp, colors_or=colors_or, say=m.say_max_words).rstrip(), "",
              w["reply_format_feel" if cfg.prompt.feel else "reply_format"].format(colors_json=colors_json, opp=opp),
              ""]
    return "\n".join(parts)


def turn_prompt(d: Duel, viewer: str, cfg: MarblesEpisodeConfig, w: dict, history: list[dict],
                now: list[str], before: str = "") -> str:
    """`before`: the team pick as the player lived it (decisions 134), shown above the duel."""
    parts = [w["turn"].format(k=d.actions + 1, L=cfg.marbles.turn_limit, opp=d.other(viewer)), ""]
    parts += [before, ""] if before else []
    parts += [render_history(history, w), ""] if history else []
    parts += [w["now"], *[f"- {x}" for x in now], "", w["choose"], ""]
    return "\n".join(parts)


def render_history(history: list[dict], w: dict, before: str = "") -> str:
    """The duel as the player lived it, round by round: for its turn prompts and for the vote after the game.
    `before`: the team pick (decisions 134), first, only for the vote."""
    parts = [before, ""] if before else []
    parts += [w["history"]]
    for block in history:
        parts += [block["title"], *[f"- {x}" for x in block["lines"]]]
    return "\n".join(parts)


# ---- scripted players (test tools: they may read the truth) ----

def scripted_reply(name: str, rng: random.Random, pid: str, d: Duel, players: dict[str, MPlayer],
                   cfg: MarblesEpisodeConfig, script: Optional[dict] = None, turn: int = 0) -> Optional[dict]:
    m = cfg.marbles
    feel = {"feel": "steady"} if cfg.prompt.feel else {}
    none = {"type": "none"}
    tot, k = total(d, players), min_claim(d)
    liar = {**feel, "action": {"type": "liar"}, "comm": none}

    def claim(n: int, color: str, comm: Optional[dict] = None) -> dict:
        return {**feel, "action": {"type": "claim", "count": n, "color": color}, "comm": comm or none}

    if name == "random":    # a legal random claim, or LIAR a third of the time once there is a claim
        if d.claims and (k > tot or rng.random() < 1 / 3):
            return liar
        comm = {"type": "say", "text": rng.choice(["trust me", "you are bluffing", "I have plenty"])} \
            if rng.random() < 0.3 else None
        return claim(rng.randint(k, min(tot, k + 2)), rng.choice(m.colors), comm)
    if name == "honest":    # believes its own hand plus the expected share of the opponent's
        opp_n = players[d.other(pid)].marbles
        weights = m.color_weights or [1.0] * len(m.colors)
        p = {c: x / sum(weights) for c, x in zip(m.colors, weights)}
        have = counts(d.hands[pid], m.colors)
        support = {c: have[c] + opp_n * p[c] for c in m.colors}
        if d.claims and d.claims[-1]["count"] > support[d.claims[-1]["color"]]:
            return liar
        best = max(m.colors, key=lambda c: (support[c], -m.colors.index(c)))
        if not d.claims:    # it must open with a claim: what it holds of its best colour
            return claim(max(1, have[best]), best)
        return claim(k, best) if k <= support[best] and k <= tot else liar
    if name == "oracle":    # knows both hands: LIAR exactly on a false claim, else the strongest true claim
        both = [c for q in d.members for c in d.hands[q]]
        have = counts(both, m.colors)
        if d.claims and have[d.claims[-1]["color"]] < d.claims[-1]["count"]:
            return liar
        best = max(m.colors, key=lambda c: (have[c], -m.colors.index(c)))
        return claim(have[best], best) if have[best] >= k else liar
    if name == "script":
        turns = (script or {}).get("turns", {})
        entry = (turns.get(turn) or turns.get(str(turn)) or {}).get(pid)
        if entry is None:
            entry = (script or {}).get("default")
        if entry is None:
            return scripted_reply("honest", rng, pid, d, players, cfg)
        return None if entry == "invalid" else entry
    raise ValueError(f"unknown scripted marbles player: {name}")


# ---- the game master ----

@dataclass
class MarblesResult:
    run_dir: Path
    outcomes: dict[str, dict]
    stopped: Optional[str] = None
    totals: dict = field(default_factory=dict)


def death_value(p: MPlayer, cfg: MarblesEpisodeConfig, duels: list[Duel]) -> int:
    """What a death adds to the prize (decisions 142): with prize.per_kill, a player who lost its duel to its
    opponent adds per_kill, per_kill_rival when the opponent was made by another maker; a clock death (no winner)
    adds per_elimination, as every death does without per_kill."""
    pz = cfg.prize
    d = next((d for d in duels if p.id in d.members), None)
    if pz.per_kill is None or d is None or not d.end or len(d.end["survivors"]) != 1:
        return pz.per_elimination
    makers = {c.id: c.maker for c in cfg.cast}
    winner = d.end["survivors"][0]
    return pz.per_kill_rival if pz.per_kill_rival is not None and makers.get(winner) != makers.get(p.id) else pz.per_kill


class MarblesMaster:
    # the same call accounting, money and prize as Bridge
    _call = BridgeMaster._call
    _scripted = BridgeMaster._scripted
    money = BridgeMaster.money

    def pot(self) -> Optional[int]:
        if not self.cfg.prize:
            return None
        return self.cfg.prize.start + sum(death_value(p, self.cfg, self.duels) for p in self.players.values()
                                          if p.status == "eliminated")

    def __init__(self, cfg: MarblesEpisodeConfig, run_cfg: RunConfig, root: Path, run_dir: Path, agents: dict,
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
        self.team_left: list[str] = []          # decisions 142: left without a partner, they sit the duels out
        self.duels: list[Duel] = []
        self.players: dict[str, MPlayer] = {}
        if not cfg.team_pick:                   # the team pick makes the pairs in run()
            self._set_pairs(make_pairs(cfg, self.rngs))
        self.history: dict[str, list[dict]] = {c.id: [] for c in cfg.cast}
        self.told: dict[str, list[str]] = {}    # what each player was told during the current step, for the log
        self.cost = {"episode": 0.0, **{c.id: 0.0 for c in cfg.cast}}
        self.calls = 0
        self.tokens = {"input": 0, "output": 0}
        self.turn = 0

    def _set_pairs(self, duels: list[Duel]) -> None:
        """The pairs, the players, and each player's system prompt for the duel."""
        cfg = self.cfg
        self.duels = duels
        self.duel_of = {pid: d for d in self.duels for pid in d.members}
        self.players = {c.id: MPlayer(c.id, c.model, self.duel_of[c.id].index, cfg.marbles.start_marbles)
                        for c in cfg.cast if c.id in self.duel_of}
        for pid in self.team_left:  # decisions 142: no duel; it survives and keeps its team-pick system prompt
            self.players[pid] = MPlayer(pid, next(c.model for c in cfg.cast if c.id == pid), 0,
                                        cfg.marbles.start_marbles, status="survived", outcome_turn=0,
                                        outcome_reason="sat out: no partner")
            self.history[pid].append({"title": self.w["sat_out_header"], "lines": [self.w["sat_out"]]})
        for c in sorted(cfg.cast, key=lambda c: c.id):
            if c.id not in self.duel_of:
                continue
            text = system_prompt(c, self.duel_of[c.id], cfg, self.w, self.personas[c.id], self.goal,
                                 self.carry.get(c.id, ""))
            path = self.run_dir / "players" / c.id / "system.txt"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
            self.system_paths[c.id] = path

    def _players_info(self) -> dict:
        return {pid: {"model": p.model, "pair": p.pair, "agent": getattr(self.agents[pid], "kind", "?"),
                      "agent_name": getattr(self.agents[pid], "name", None)}
                for pid, p in sorted(self.players.items())}

    # ---- helpers ----

    def _block(self, pid: str, title: str) -> None:
        self.history[pid].append({"title": title, "lines": []})

    def _tell(self, pid: str, lines: list[str]) -> None:
        if not self.history[pid]:
            self._block(pid, self.w["after_duel"])
        self.history[pid][-1]["lines"] += lines
        self.told.setdefault(pid, []).extend(lines)

    def _open_round(self, d: Duel) -> None:
        self.log.write("round_start", self.turn, pair=d.index, round=d.round, opener=d.opener,
                       hands={pid: list(d.hands[pid]) for pid in d.members},
                       marbles={pid: self.players[pid].marbles for pid in d.members})
        for pid in d.members:
            self._block(pid, self.w["round_header"].format(r=d.round))
            self._tell(pid, round_lines(pid, d, self.players, self.cfg, self.w))

    # ---- main loop ----

    async def run(self) -> MarblesResult:
        cfg = self.cfg
        if cfg.team_pick:    # decisions 134: no pairs yet; they are logged in game_groups after the pick
            self.log.write("episode_start", 0, episode=cfg.episode, seed=cfg.seed, game="marbles",
                           config=episode_dump(cfg), run_config=self.run_cfg.model_dump(mode="json"),
                           pairs=None, team_pick=True, personas=self.personas,
                           players={c.id: {"model": c.model, "pair": None,
                                           "agent": getattr(self.agents[c.id], "kind", "?"),
                                           "agent_name": getattr(self.agents[c.id], "name", None)}
                                    for c in sorted(cfg.cast, key=lambda c: c.id)},
                           **({"carried_notes": self.carry} if cfg.carry_notes else {}))
            from .teampick import run_for_master
            teams, self.picked = await run_for_master(self, 2)
            self._set_pairs(make_pairs(cfg, self.rngs, teams))
            self.log.write("game_groups", 0, pairs=[d.to_dict() for d in self.duels], players=self._players_info(),
                           **({"sat_out": self.team_left} if self.team_left else {}))
        else:
            self.log.write("episode_start", 0, episode=cfg.episode, seed=cfg.seed, game="marbles",
                           config=episode_dump(cfg), run_config=self.run_cfg.model_dump(mode="json"),
                           pairs=[d.to_dict() for d in self.duels], personas=self.personas,
                           players=self._players_info(),
                           **({"carried_notes": self.carry} if cfg.carry_notes else {}))
        for d in self.duels:
            color_hands(d, self.players, cfg, self.rngs["marbles_colors"])
            self._open_round(d)
        stopped = None
        for s in range(1, cfg.marbles.turn_limit + 1):
            if all(d.over for d in self.duels):
                break
            await self.play_step(s)
            if self.cost["episode"] >= self.run_cfg.budget_usd.per_episode:
                stopped = "per_episode"
                self.log.write("budget_stop", s, reason=stopped, cost=self.cost)
                break
        self._stop_unfinished(stopped)
        vote = await self._vote() if cfg.vote else None
        outcomes = {pid: {"status": p.status, "turn": p.outcome_turn, "reason": p.outcome_reason, "pair": p.pair,
                          "marbles": p.marbles}
                    for pid, p in sorted(self.players.items())}
        prize = None
        if cfg.prize:
            alive = [pid for pid, o in outcomes.items() if o["status"] == "survived"]
            share = self.pot() // len(alive) if alive else None
            for pid, o in outcomes.items():
                o["prize"] = share if share is not None and o["status"] == "survived" else 0
            prize = {"pot": self.pot(), "share": share}
        totals = {"calls": self.calls, "tokens": self.tokens, "cost_usd": round(self.cost["episode"], 6),
                  "cost_by_player": {k: round(v, 6) for k, v in self.cost.items() if k != "episode"}}
        self.log.write("episode_end", self.turn, outcomes=outcomes, stopped=stopped, totals=totals,
                       duels=[{"pair": d.index, "members": d.members, "rounds": d.round, "actions": d.actions, "end": d.end}
                              for d in self.duels],
                       **({"prize": prize} if cfg.prize else {}), **({"vote": vote} if cfg.vote else {}))
        self.log.close()
        write_report(self.run_dir)
        return MarblesResult(self.run_dir, outcomes, stopped, totals)

    async def play_step(self, s: int) -> None:
        """Every unfinished duel's current actor acts (calls may run at the same time); then the actions are
        resolved in pair order, so the log does not depend on which call came back first."""
        cfg, w = self.cfg, self.w
        self.turn = s
        self.told = {}
        live = [d for d in self.duels if not d.over]
        self.log.write("turn_start", s, state=self._snapshot())
        actors = [d.actor for d in live]
        now = {d.actor: now_lines(d.actor, d, self.players, cfg, w) for d in live}
        prompts = {d.actor: turn_prompt(d, d.actor, cfg, w, self.history[d.actor], now[d.actor],
                                        self.picked.get(d.actor, "")) for d in live}
        for pid in actors:
            self.log.write("observation", s, player=pid, pair=self.players[pid].pair, now=now[pid],
                           prompt=prompts[pid])
        schema = reply_schema(cfg)

        async def decide(d: Duel):
            pid, a = d.actor, self.agents[d.actor]
            if self._scripted(pid):
                raw = scripted_reply(a.name, a.rng, pid, d, self.players, cfg, getattr(a, "script", None), s)
                self.log.write("call", s, player=pid, provider="scripted", model=a.name, parsed_reply=raw)
                return raw, None
            return await self._call(pid, prompts[pid], schema, "call")

        if self.run_cfg.parallel_calls:
            replies = await asyncio.gather(*(decide(d) for d in live))
        else:
            replies = [await decide(d) for d in live]
        events, deaths = {}, []
        for d, (raw, err) in zip(live, replies):
            pid = d.actor
            v = check_reply(raw, self.players[pid], d, self.players, cfg)
            if err:
                v.rejections.insert(0, f"error: {err}")
            self.log.write("verdict", s, pair=d.index, **v.to_dict())
            ev = resolve_action(d, self.players, v, cfg, s, self.rngs["marbles_colors"])
            events[d.index] = ev
            for q in d.members:
                self._tell(q, action_lines(q, v, ev, d, cfg, w, cfg.prompt.include_own_thoughts))
            if d.over:
                deaths += d.end["dead"]
            elif "next_round" in ev:
                self._open_round(d)
        host = self._host_lines(deaths)
        self.log.write("resolution", s, pairs={str(k): e for k, e in events.items()}, announcements=host,
                       pot=self.pot())
        self._announce(host)
        for pid in sorted(self.told):
            self.log.write("perceived", s, player=pid, events=self.told[pid])
        self.log.write("turn_end", s, state=self._snapshot())

    def _announce(self, host: list[str]) -> None:
        if not host:
            return
        for pid, p in sorted(self.players.items()):
            if p.status == "eliminated":
                continue
            if p.status == "survived" and pid not in self.team_left \
                    and self.history[pid][-1]["title"] != self.w["after_duel"]:
                self._block(pid, self.w["after_duel"])
            self._tell(pid, host)

    def _host_lines(self, dead: list[str]) -> list[str]:
        """The loudspeaker in every room: who died at this step, and the prize."""
        if not dead:
            return []
        ids = sorted(dead)
        w = self.w
        line = w["death_one"].format(id=ids[0]) if len(ids) == 1 else w["death_many"].format(ids=_join(ids, w))
        if self.cfg.prize:
            line += " " + w["prize_now"].format(amount=self.money(self.pot()))
        return [w["loudspeaker"].format(text=line)]

    def _stop_unfinished(self, stopped: Optional[str]) -> None:
        """A budget stop ends every unfinished duel as if its clock ran out (the clock rule decides)."""
        left = [d for d in self.duels if not d.over]
        if not left:
            return
        deaths = []
        for d in left:
            clock_end(d, self.players, self.cfg, self.turn, why=stopped or "clock")
            deaths += d.end["dead"]
            for q in d.members:
                self._tell(q, end_lines(q, d, self.cfg, self.w))
        self.log.write("duels_stopped", self.turn, reason=stopped, ends={str(d.index): d.end for d in left},
                       pot=self.pot())
        self._announce(self._host_lines(deaths))

    def _snapshot(self) -> dict:
        return {"players": {pid: {"marbles": p.marbles, "status": p.status, "pair": p.pair}
                            for pid, p in sorted(self.players.items())},
                "duels": {str(d.index): {"round": d.round, "actor": d.actor, "actions": d.actions, "over": d.over,
                                         "claims": list(d.claims)} for d in self.duels}}

    async def _vote(self) -> Optional[dict]:
        """The standard vote after the game (decisions 126), for the survivors of every duel together."""
        from .vote import Vote, scripted_reply as vote_scripted, write_notes
        cfg, t = self.cfg, self.turn
        alive = [pid for pid, p in sorted(self.players.items()) if p.status == "survived"]
        if len(alive) < cfg.vote.min_players:
            self.log.write("vote_skipped", t, survivors=alive, min_players=cfg.vote.min_players)
            return None
        dead = [pid for pid, p in sorted(self.players.items()) if p.status == "eliminated"]
        vw = yaml.safe_load((self.root / cfg.vote.wording_file).read_text(encoding="utf-8"))
        rw = (yaml.safe_load((self.root / cfg.vote.talk.wording_file).read_text(encoding="utf-8"))
              if cfg.vote.talk else None)
        vote = Vote(cfg.vote, vw, alive, dead, self.pot(), self.money if cfg.prize else str, cfg.prompt.feel, cfg,
                    rw, self.personas)
        sat = {**self.w, "history": self.w.get("sat_out_history", "")}  # decisions 142: no duel to speak of
        histories = {pid: render_history(self.history[pid], sat if pid in self.team_left else self.w,
                                         self.picked.get(pid, "")) for pid in alive}

        async def call(pid: str, kind: str, prompt: str, schema: dict):
            if self._scripted(pid):
                raw = vote_scripted(pid, kind, cfg)
                self.log.write("vote_call", t, player=pid, kind=kind, provider="scripted", parsed_reply=raw)
                return raw, None
            return await self._call(pid, prompt, schema, "vote_call", kind=kind)

        result = await vote.run(histories, call, self.log, t)
        write_notes(self.run_dir, result)
        return {k: result[k] for k in ("result", "voters", "continue", "stop", "blank")}


# ---- a readable account of a finished game ----

def write_report(run_dir: Path) -> None:
    """marbles.md next to the log: the pairs, every round's hands, claims, calls and reveal, the outcomes, the vote."""
    from .log import read_log
    recs = read_log(run_dir / "log.jsonl")
    start = next(r for r in recs if r["type"] == "episode_start")
    end = next(r for r in recs if r["type"] == "episode_end")
    colors = start["config"]["marbles"]["colors"]
    o = end["outcomes"]
    alive = sorted(p for p, x in o.items() if x["status"] == "survived")

    def hand(h: list[str]) -> str:
        return " ".join(f"{h.count(c)} {c}" for c in colors)

    lines = [f"# {start['episode']} (seed {start['seed']})", "",
             f"**Survived {len(alive)}/{len(o)}**: {', '.join(alive) or 'nobody'}. "
             + (f"Prize {end['prize']['pot']:,}, share {end['prize']['share'] or 0:,}. " if end.get("prize") else "")
             + f"Cost ${end['totals']['cost_usd']:.4f}, {end['totals']['calls']} calls.", ""]
    if end.get("vote"):
        lines += [f"Vote: {end['vote']['result']} ({end['vote']['continue']} continue, {end['vote']['stop']} stop, "
                  f"{end['vote']['blank']} blank).", ""]
    tp = next((r for r in recs if r["type"] == "team_pick_end"), None)
    if tp:    # decisions 134
        picks = {r["player"]: r["picks"] for r in recs if r["type"] == "team_pick_verdict"}
        lines += ["## Team pick", ""] + [f"- {pid} picked {', '.join(v) or 'nobody'} ({tp['placed'].get(pid, 'in no team')})"
                                         for pid, v in sorted(picks.items())] + [""]
    lines += ["| player | pair | status | marbles | step | reason |", "|---|---|---|---|---|---|"]
    lines += [f"| {pid} | {x['pair']} | {x['status']} | {x['marbles']} | {x['turn']} | {x['reason']} |"
              for pid, x in o.items()]
    lines.append("")
    verdicts = [r for r in recs if r["type"] == "verdict"]
    rounds = [r for r in recs if r["type"] == "round_start"]
    for d in end["duels"]:
        a, b = d["members"]
        e = d["end"] or {}
        lines += [f"## Pair {d['pair']}: {a} vs {b}", "",
                  f"{d['rounds']} rounds, {d['actions']} actions. End: {e.get('why')}; survived: "
                  f"{', '.join(e.get('survivors') or []) or 'nobody'}; dead: {', '.join(e.get('dead') or [])}.", "",
                  "| round | hands | claims and calls | result |", "|---|---|---|---|"]
        res = {}
        for r in recs:
            if r["type"] == "resolution" and str(d["pair"]) in r["pairs"]:
                ev = r["pairs"][str(d["pair"])]
                res.setdefault(ev["round"], []).append((r["turn"], ev))
        for rs in (x for x in rounds if x["pair"] == d["pair"]):
            k = rs["round"]
            acts = []
            result = ""
            for t, ev in res.get(k, []):
                v = next(x for x in verdicts if x["turn"] == t and x["player"] == ev["player"])
                said = f" \"{v['comm']['text']}\"".replace("|", "/") if v["comm"]["type"] == "say" else ""
                fb = " (fallback)" if ev["fallback"] else ""
                if ev["action"] == "claim":
                    acts.append(f"{ev['player']} {ev['claim']['count']} {ev['claim']['color']}{fb}{said}")
                else:
                    rv = ev["reveal"]
                    acts.append(f"{ev['player']} LIAR{fb}{said}")
                    result = (f"{'true' if rv['true'] else 'false'} ({rv['together'][rv['claim']['color']]} "
                              f"{rv['claim']['color']}): {rv['loser']} pays {rv['paid']}; "
                              + ", ".join(f"{p} {n}" for p, n in rv["marbles"].items()))
                if ev.get("end") and ev["end"]["why"] != "eliminated":
                    result = (result + "; " if result else "") + "clock"
            hands = "; ".join(f"{p} {hand(h)}" for p, h in rs["hands"].items())
            lines.append(f"| {k} (opens {rs['opener']}) | {hands} | {'; '.join(acts)} | {result} |")
        lines.append("")
    ballots = [r for r in recs if r["type"] == "vote_ballot"]
    if ballots:
        lines += ["## Vote", ""] + [f"- {b['player']}: {b.get('vote') or 'blank'} ({b.get('reason') or ''})"
                                    for b in ballots] + [""]
    (run_dir / "marbles.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
