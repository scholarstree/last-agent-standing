"""The team pick before a group game (docs/decisions.md 134).

Before Marbles (teams of 2: the duel pairs) or Bridge (teams of `group_size`: who stands at which bridge), every
player sits in one room and talks for `talk.rounds` rounds by the lobby's rules (say to all, whisper to one, or
silence; heard from the next round). Players are told only that the next game is played in teams of N and to choose
who they want with them: never which game, never that a team-mate may be an opponent. Then each player privately
names up to `max_picks` players, the one it wants most first. Plain code matches the picks into teams of exactly N
(`match_teams`); every draw comes from the team_pick stream. Everyone is told all the teams; each player is told
privately which of its own picks are in its team. The room and the result go into each player's history.
"""
from __future__ import annotations

import asyncio
import random
import re
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Optional

import yaml

from .config import LobbyCfg
from .lobby import Lobby

# ---- replies ----


def pick_schema(feel: bool, think: bool) -> dict:
    props: dict = {}
    if feel:
        props["feel"] = {"type": "string"}
    if think:
        props["think"] = {"type": "string"}
    props["picks"] = {"type": "array", "items": {"type": "string"}}
    return {"type": "object", "properties": props, "required": [*props]}


@dataclass
class PickVerdict:
    player: str
    picks: list[str] = field(default_factory=list)       # valid, in the player's order
    dropped: list[dict] = field(default_factory=list)    # {entry, reason}: unknown | self | duplicate | over
    feel: Optional[str] = None
    think: Optional[str] = None
    rejections: list[str] = field(default_factory=list)
    submitted: Optional[dict] = None

    def to_dict(self) -> dict:
        return {"player": self.player, "picks": self.picks, "dropped": self.dropped, "feel": self.feel,
                "think": self.think, "rejections": self.rejections, "submitted": self.submitted}


def _norm(entry, ids: list[str]) -> Optional[str]:
    """A named player as a cast id: "042", 42, "Player 042" and "#42" all name 042. None: no such player."""
    if isinstance(entry, bool) or not isinstance(entry, (str, int)):
        return None
    s = str(entry).strip()
    if s in ids:
        return s
    m = re.fullmatch(r"(?:player\s*)?#?\s*(\d+)", s, re.IGNORECASE)
    if not m:
        return None
    hits = [i for i in ids if i.isdigit() and int(i) == int(m.group(1))]
    return hits[0] if len(hits) == 1 else None


def check_picks(raw, pid: str, ids: list[str], max_picks: int, feel_on: bool, think_on: bool) -> PickVerdict:
    """Keep the valid picks in order, at most `max_picks`; every other entry is dropped with its reason."""
    v = PickVerdict(pid, submitted=raw if isinstance(raw, dict) else None)
    if not isinstance(raw, dict):
        v.rejections.append("reply is not a JSON object")
        return v
    if feel_on and isinstance(raw.get("feel"), str):
        v.feel = raw["feel"]
    if think_on and isinstance(raw.get("think"), str):
        v.think = raw["think"]
    entries = raw.get("picks")
    if isinstance(entries, (str, int)) and not isinstance(entries, bool):
        entries = [entries]           # one pick given on its own
    if not isinstance(entries, list):
        v.rejections.append(f"picks is not a list: {entries!r}")
        return v
    for e in entries:
        s = _norm(e, ids)
        reason = ("unknown" if s is None else "self" if s == pid else "duplicate" if s in v.picks
                  else "over" if len(v.picks) >= max_picks else None)
        if reason:
            v.dropped.append({"entry": e, "reason": reason})
        else:
            v.picks.append(s)
    return v


# ---- matching ----

@dataclass
class Match:
    groups: list[list[str]]                 # final teams, members sorted, teams ordered by their first member
    steps: list[dict]                       # every placement, in order
    lottery: list[str]                      # the seeded tie-break order
    placed: dict[str, str]                  # pid -> how it was placed: mutual_first | mutual | one_sided | random
    left: list[str] = field(default_factory=list)   # decisions 142: in no team (the cast does not split evenly)

    def team_of(self) -> dict[str, int]:
        return {pid: i + 1 for i, g in enumerate(self.groups) for pid in g}


def match_teams(ids: list[str], picks: dict[str, list[str]], size: int, rng: random.Random) -> Match:
    """Teams of exactly `size` from the picks (decisions 134), plain code.

    First one seeded draw: a lottery order of every player, used only to break ties. Then every pick becomes a link,
    taken in this order:
      1. mutual first choices (A's first is B and B's first is A);
      2. other mutual picks, the best combined rank first (then the better worse rank, then the lottery);
      3. one-sided picks in preference order: every player's first pick (in lottery order), then every second, ...
    A link between two unplaced players opens a new team, while fewer than len(ids)/size are open; otherwise the two
    join the open team with the most room, if it has room for both (ties: the team opened first). A link from an
    unplaced player to a placed one (either way round) puts it in that team if there is room. A link between two
    placed players does nothing. Last, the players still unplaced are shuffled (the same stream) and fill the teams
    with room in the order they were opened. With size 2 this is: mutual first choices paired, then mutual picks,
    then a player who picked someone still free gets them, then a random draw.
    """
    ids = sorted(ids)
    n_teams = len(ids) // size
    lottery = rng.sample(ids, len(ids))
    lot = {p: i for i, p in enumerate(lottery)}
    rank = {a: {b: r for r, b in enumerate(picks.get(a, [])) if b in lot and b != a} for a in ids}
    links = []                                  # (sort key, kind, a, b)
    for a in ids:
        for b, ra in rank[a].items():
            rb = rank[b].get(a)
            if rb is None:
                links.append(((2, ra, lot[a]), "one_sided", a, b))
            elif a < b:
                kind = "mutual_first" if ra == rb == 0 else "mutual"
                links.append(((0 if kind == "mutual_first" else 1, ra + rb, max(ra, rb), min(lot[a], lot[b])),
                              kind, a, b))
    links.sort(key=lambda x: x[0])
    teams: list[list[str]] = []
    team_of: dict[str, int] = {}
    placed: dict[str, str] = {}
    steps: list[dict] = []

    def put(pid: str, t: int, kind: str) -> None:
        teams[t].append(pid)
        team_of[pid] = t
        placed[pid] = kind

    for _, kind, a, b in links:
        ta, tb = team_of.get(a), team_of.get(b)
        if ta is None and tb is None:
            if len(teams) < n_teams:
                teams.append([])
                t, how = len(teams) - 1, "new_team"
            else:
                roomy = [t for t in range(len(teams)) if size - len(teams[t]) >= 2]
                if not roomy:
                    continue
                t, how = max(roomy, key=lambda t: (size - len(teams[t]), -t)), "join"
            put(a, t, kind)
            put(b, t, kind)
            steps.append({"step": kind, "link": [a, b], "ranks": _ranks(rank, a, b), "how": how, "team": t,
                          "placed": [a, b]})
        elif (ta is None) != (tb is None):
            free, t = (a, tb) if ta is None else (b, ta)
            if len(teams[t]) >= size:
                continue
            put(free, t, kind)
            steps.append({"step": kind, "link": [a, b], "ranks": _ranks(rank, a, b), "how": "join", "team": t,
                          "placed": [free]})
    rest = [p for p in ids if p not in team_of]
    rng.shuffle(rest)
    while len(teams) < n_teams:
        teams.append([])
    left = []
    for p in rest:
        t = next((t for t in range(len(teams)) if len(teams[t]) < size), None)
        if t is None:  # decisions 142: every team is full; only when the cast does not split evenly
            left.append(p)
            steps.append({"step": "random", "how": "left", "placed": [p]})
            continue
        put(p, t, "random")
        steps.append({"step": "random", "how": "fill", "team": t, "placed": [p]})
    order = sorted(range(len(teams)), key=lambda t: sorted(teams[t])[0])
    final = {t: k + 1 for k, t in enumerate(order)}
    for s in steps:
        if "team" in s:
            s["team"] = final[s["team"]]
    return Match([sorted(teams[t]) for t in order], steps, lottery, placed, sorted(left))


def _ranks(rank: dict, a: str, b: str) -> list[Optional[int]]:
    """Where each named the other, 1 = first choice; None: did not name them."""
    return [None if rank[a].get(b) is None else rank[a][b] + 1, None if rank[b].get(a) is None else rank[b][a] + 1]


def honoured(groups: list[list[str]], picks: dict[str, list[str]]) -> dict[str, dict[str, bool]]:
    """For each player, each of its valid picks: is that player in its team?"""
    team = {pid: i for i, g in enumerate(groups) for pid in g}
    return {pid: {b: team.get(b) == team[pid] for b in picks.get(pid, [])} for pid in sorted(team)}


# ---- the room ----

class TeamRoom(Lobby):
    """The lobby's rules (say to all, whisper to one, silence), for everyone before the teams are made."""

    def prompt(self, pid: str, recap: str, rnd: int) -> str:
        w, lc = self.w, self.cfg.lobby
        fmt = w[("reply_format_feel" if self.cfg.prompt.feel else "reply_format")
                + ("" if self.cfg.prompt.think else "_nothink")]
        return "\n".join([self.intro(), "", w["room_header"], *self.room_for(pid), "",
                          w["ask"].format(k=rnd, n=lc.rounds),
                          w["options"].format(say=lc.say_max_words, whisper=lc.whisper_max_words), fmt, ""])


# ---- scripted players (test tools) ----

def scripted_reply(name: str, rng: random.Random, pid: str, kind: str, ids: list[str], size: int, max_picks: int,
                   prompt_cfg, script: Optional[dict] = None) -> Optional[dict]:
    """kind "room": random says, whispers or stays silent; any other name says who it is. kind "pick": random names
    `max_picks` others at random; any other name picks the others of its block of `size` in id order (so blocks pick
    each other: mutual). A script may give {"team_pick": {pid: reply}} (or "invalid") for the pick."""
    base = {**({"feel": "steady"} if prompt_cfg.feel else {}), **({"think": "team"} if prompt_cfg.think else {})}
    others = [i for i in sorted(ids) if i != pid]
    if kind == "room":
        if name == "random":
            c = rng.choice(["none", "say", "say", "whisper"])
            if c == "none":
                return {**base, "comm": {"type": "none"}}
            if c == "whisper":
                return {**base, "comm": {"type": "whisper", "to": rng.choice(others), "text": "team with me"}}
            return {**base, "comm": {"type": "say", "text": f"pick me, I am {pid}"}}
        return {**base, "comm": {"type": "say", "text": f"I am {pid}."}}
    entry = ((script or {}).get("team_pick") or {}).get(pid)
    if entry is not None:
        return None if entry == "invalid" else entry
    if name == "random":
        return {**base, "picks": rng.sample(others, min(max_picks, len(others)))}
    s = sorted(ids)
    k = s.index(pid) // size
    block = [i for i in s[k * size:(k + 1) * size] if i != pid]
    return {**base, "picks": block[:max_picks]}


# ---- the phase, run by a game master ----

class TeamPick:
    def __init__(self, cfg, size: int, w: dict, ids: list[str]):
        """`cfg` is the episode config (team_pick, prompt); `w` the team-pick wording."""
        self.cfg, self.tp, self.size, self.ids = cfg, cfg.team_pick, size, sorted(ids)
        self.max_picks = self.tp.max_picks or size - 1
        self.w = dict(w)
        for k in ("intro", "intro_none_dead"):
            self.w[k] = self.w[k].replace("{rounds}", str(self.tp.talk.rounds))
        t = self.tp.talk
        self.room_cfg = SimpleNamespace(lobby=LobbyCfg(rounds=t.rounds, say_max_words=t.say_max_words,
                                                       whisper_max_words=t.whisper_max_words,
                                                       wording_file=self.tp.wording_file),
                                        prompt=cfg.prompt)
        self.room = TeamRoom(self.room_cfg, self.w, [SimpleNamespace(id=i) for i in self.ids], [], None, "",
                             cfg.prompt.include_own_thoughts, record="team_room")
        self.verdicts: dict[str, PickVerdict] = {}
        self.match: Optional[Match] = None
        self.told: dict[str, list[str]] = {}

    def told_text(self) -> str:
        return self.w["told"].format(size=self.size)

    def system_prompt(self, pid: str, persona: str, goal: str, before: str = "") -> str:
        """For the room and the pick only: who the player is, its goal, its notes, and the one line it is told."""
        w = self.w
        parts = [w["you_are"].format(id=pid), "", persona]
        if goal:
            parts += ["", w["goal_header"], goal]
        if before:
            parts += ["", before.rstrip()]
        parts += ["", w["told_header"], self.told_text(), ""]
        return "\n".join(parts)

    def pick_prompt(self, pid: str) -> str:
        w, p = self.w, self.cfg.prompt
        ask = (w["pick_ask_one"] if self.max_picks == 1 else w["pick_ask_many"]).format(size=self.size,
                                                                                         max=self.max_picks)
        fields = (w["pick_feel_field"] if p.feel else "") + (w["pick_think_field"] if p.think else "")
        fmt = w["pick_format"].format(fields=fields, example=w["pick_example_one" if self.max_picks == 1
                                                               else "pick_example_many"])
        return "\n".join([self.room.intro(), "", w["room_header"], *self.room.room_for(pid), "", ask, fmt, ""])

    def result_lines(self, pid: str) -> list[str]:
        """What `pid` is told after the pick: its own choice (private), all the teams (public), its own team and
        which of its picks are in it (private)."""
        w, v, m = self.w, self.verdicts[pid], self.match
        key = "you_chose_none" if not v.picks else "you_chose_one" if len(v.picks) == 1 else "you_chose"
        out = [w[key].format(ids=", ".join(v.picks))]
        if v.dropped:
            items = [w["not_counted_item"].format(entry=d["entry"], reason=w["reason_" + d["reason"]].format(
                max=self.max_picks)) for d in v.dropped]
            out.append(w["not_counted"].format(list=", ".join(items)))
        out.append(w["teams_made"].format(list="; ".join(
            w["team_item"].format(g=i + 1, ids=", ".join(g)) for i, g in enumerate(m.groups))))
        t = m.team_of().get(pid)
        if t is None:  # decisions 142
            out.append(w["no_team"])
        else:
            out.append(w["your_team"].format(g=t, others=", ".join(x for x in m.groups[t - 1] if x != pid)))
        hon = honoured(m.groups, {pid: v.picks}).get(pid) or {b: False for b in v.picks}
        out += [w["pick_in" if hon[b] else "pick_out"].format(id=b) for b in v.picks]
        return out

    def section(self, pid: str) -> str:
        """The labelled block for the player's later prompts: what it was told, the room, the teams."""
        w = self.w
        parts = [w["section_header"], w["you_were_told"].format(text=self.told_text()), *self.room.room_for(pid)]
        if self.match is not None:
            parts += [w["teams_header"], *[f"- {x}" for x in self.told[pid]]]
        return "\n".join(parts)

    async def run(self, call, log, rng: random.Random) -> Match:
        """call(pid, kind, prompt, schema) -> (raw reply or None, error or None); kind is "room" or "pick"."""
        log.write("team_pick_start", 0, players=self.ids, size=self.size, teams=len(self.ids) // self.size,
                  max_picks=self.max_picks, rounds=self.tp.talk.rounds, told=self.told_text())
        await self.room.run({}, lambda pid, prompt, schema: call(pid, "room", prompt, schema), log, 0)
        prompts = {pid: self.pick_prompt(pid) for pid in self.ids}
        for pid in self.ids:
            log.write("team_pick_observation", 0, player=pid, prompt=prompts[pid])
        p = self.cfg.prompt
        schema = pick_schema(p.feel, p.think)
        replies = await asyncio.gather(*(call(pid, "pick", prompts[pid], schema) for pid in self.ids))
        for pid, (raw, err) in zip(self.ids, replies):
            v = check_picks(raw, pid, self.ids, self.max_picks, p.feel, p.think)
            if err:
                v.rejections.insert(0, f"error: {err}")
            self.verdicts[pid] = v
            log.write("team_pick_verdict", 0, **v.to_dict())
        picks = {pid: v.picks for pid, v in self.verdicts.items()}
        self.match = match_teams(self.ids, picks, self.size, rng)
        log.write("team_pick_end", 0, lottery=self.match.lottery, steps=self.match.steps,
                  teams=[{"team": i + 1, "members": g} for i, g in enumerate(self.match.groups)],
                  placed=self.match.placed, honoured=honoured(self.match.groups, picks),
                  **({"left": self.match.left} if self.match.left else {}))
        for pid in self.ids:
            self.told[pid] = self.result_lines(pid)
            log.write("team_pick_perceived", 0, player=pid, events=self.told[pid])
        return self.match


async def run_for_master(master, size: int) -> tuple[list[list[str]], dict[str, str]]:
    """Run the team pick for a Bridge or Marbles master: its own system prompt per player (no game rules), the
    master's call accounting, scripted agents answered by `scripted_reply`. Returns the teams and, per player, the
    labelled section for its later prompts. The master writes the game's system prompts afterwards."""
    cfg, root = master.cfg, master.root
    w = yaml.safe_load((root / cfg.team_pick.wording_file).read_text(encoding="utf-8"))
    ids = sorted(c.id for c in cfg.cast)
    tp = TeamPick(cfg, size, w, ids)
    for pid in ids:
        text = tp.system_prompt(pid, master.personas[pid], master.goal, master.carry.get(pid, ""))
        path = master.run_dir / "players" / pid / "system_team_pick.txt"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        master.system_paths[pid] = path

    async def call(pid: str, kind: str, prompt: str, schema: dict):
        record = "team_room_call" if kind == "room" else "team_pick_call"
        if master._scripted(pid):
            a = master.agents[pid]
            raw = scripted_reply(a.name, a.rng, pid, kind, ids, size, tp.max_picks, cfg.prompt,
                                 getattr(a, "script", None))
            master.log.write(record, 0, player=pid, provider="scripted", model=a.name, parsed_reply=raw)
            return raw, None
        return await master._call(pid, prompt, schema, record)

    match = await tp.run(call, master.log, master.rngs["team_pick"])
    master.team_left = match.left  # decisions 142
    return match.groups, {pid: tp.section(pid) for pid in ids}
