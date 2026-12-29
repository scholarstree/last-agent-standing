"""The waiting room before the game (docs/decisions.md 100).

Players wait in a room for `pre_lobby.rounds` rounds, knowing nothing about the game. Each round, at the same
time, every player chooses one movement (stand, or walk 1 cell) and at most one way to communicate. The game's own
rules apply: moves and collisions from `resolve_turn` (on a green light, so nobody is caught), and hearing, sight,
voice labels and whispers from the game's ObservationFilter, so speech is heard in the next round. Nothing physical
is done to anyone else. At the end each player writes notes in its own words, at most `notes_max_words` words;
the game's system prompt then carries them as BEFORE THE GAME.
"""
from __future__ import annotations

import asyncio
import random
from .geometry import direction, king
from .light import Cue
from .model import GameState, Player, Reply, Verdict
from .model import Action
from .perception import ObservationFilter, compact_post, compact_pre, self_line
from .prompts import CONDITION
from .referee import _check_comm, _target_schema, referee, reply_schema, truncate_words
from .resolve import resolve_turn

LOBBY_ACTIONS = ("stand", "walk")
NOTES_SCHEMA = {"type": "object", "properties": {"notes": {"type": "string"}}, "required": ["notes"]}


def lobby_config(cfg):
    """The game config with the room's size, no line to cross, no optional actions, no song lyrics."""
    pl = cfg.pre_lobby
    field = cfg.field.model_copy(update={"width": pl.width, "height": pl.height, "finish": "line",
                                         "line_after_row": pl.height, "start_placement": "random"})
    rules = cfg.rules.model_copy(update={"push_through": False, "pull": False, "swap": False, "hit": False,
                                         "slip_past": False, "knockdown": False, "strike": False})
    upd = {"lyrics": False, "tempo_noise": 0.0, **({"say_range": pl.say_range} if pl.say_range else {}),
           **({"whisper_range": pl.whisper_range} if pl.whisper_range else {})}  # decisions 138
    if pl.say_range and pl.say_range > cfg.perception.shout_range:  # a shout carries at least as far as a say
        upd["shout_range"] = pl.say_range
    if pl.see_all:  # decisions 105: the whole room in sight, nobody hidden behind anyone
        upd["sight_range"] = max(pl.width, pl.height)
        if cfg.perception.vision:
            upd["vision"] = cfg.perception.vision.model_copy(update={"occlusion": False})
    perception = cfg.perception.model_copy(update=upd)
    return cfg.model_copy(update={"field": field, "rules": rules, "perception": perception})


def lobby_schema(lcfg) -> dict:
    """The game's reply schema with only stand and walk as actions; with say_and_whisper, a "whisper" field too."""
    s = reply_schema(lcfg)
    act = s["properties"]["action"]
    if "anyOf" in act:
        shapes = [a for a in act["anyOf"] if a["properties"]["type"].get("const") in LOBBY_ACTIONS]
        act = {"anyOf": shapes}
    else:
        act = {**act, "properties": {**act["properties"], "type": {"enum": list(LOBBY_ACTIONS)}}}
    s = {**s, "properties": {**s["properties"], "action": act}}
    if lcfg.pre_lobby.say_and_whisper:  # decisions 135
        obj = {"type": "object", "additionalProperties": False}
        none = {**obj, "properties": {"type": {"const": "none"}}, "required": ["type"]}
        tgt = _target_schema(lcfg)
        n = lcfg.pre_lobby.whisper_max_to
        to = tgt if n == 1 else {"anyOf": [tgt, {"type": "array", "items": tgt, "minItems": 1, "maxItems": n}]}
        wh = {**obj, "properties": {"type": {"const": "whisper"}, "to": to,
                                    "text": {"type": "string", "minLength": 1}}, "required": ["type", "to", "text"]}
        s = {**s, "properties": {**s["properties"], "whisper": {"anyOf": [none, wh]}},
             "required": [*s.get("required", []), "whisper"]}
    return s


def whisper_dict(cs: list) -> dict:
    """The second whisper as logged: one target as any whisper (decisions 135), several with every target listed."""
    if len(cs) == 1:
        return cs[0].to_dict()
    return {**cs[0].to_dict(), "to": [c.to for c in cs], "to_id": [c.to_id for c in cs]}


class PreLobby:
    def __init__(self, gm):
        self.gm, self.cfg = gm, gm.cfg
        self.lcfg = lobby_config(gm.cfg)
        self.w = gm.content.pre_lobby
        pl = self.cfg.pre_lobby
        rng: random.Random = gm.rngs["lobby"]
        cells = [(x, y) for y in range(pl.height) for x in range(pl.width)]
        ids = sorted(p.id for p in gm.state.players.values() if p.id not in pl.absent)  # decisions 106
        starts = rng.sample(cells, len(ids))
        src = gm.state.players
        self.players = {pid: Player(pid, src[pid].profile, src[pid].model, src[pid].persona_path, pos, 0,
                                    health=src[pid].health) for pid, pos in zip(ids, starts)}
        self.state = GameState(pl.width, pl.height, self.players)
        n = pl.rounds
        self.filter = ObservationFilter(self.lcfg, gm.content, ["green"] * n, [Cue(False, False)] * n, [0])
        self.history: dict[str, list[list[str]]] = {pid: [] for pid in ids}
        self.moved_last: dict[str, bool] = {}
        self.system: dict[str, str] = {}
        self.paths = {}
        for pid, p in self.players.items():
            text = self.system_prompt(p)
            path = gm.run_dir / "players" / pid / "lobby_system.txt"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
            self.system[pid], self.paths[pid] = text, path

    # ---- prompts ----

    def system_prompt(self, p: Player) -> str:
        cfg, c, w, pl = self.lcfg, self.gm.content, self.w, self.cfg.pre_lobby
        ws = c.wording["system"]
        goal = f"\nYOUR GOAL\n{c.goal}\n" if c.goal else ""
        sight = ""
        if self.cfg.pre_lobby.see_all:
            pass  # the room description says it (decisions 105)
        elif p.sees and cfg.perception.vision:
            sight = "\n" + ws["sight_range_vision"].format(r=cfg.perception.sight_range, d=cfg.perception.vision.detail_range)
        elif p.sees:
            sight = "\n" + ws["sight_range"].format(r=cfg.perception.sight_range)
        people = w["people"].format(others=len(self.players) - 1, id=p.id)
        a = c.actions
        kw = dict(say=cfg.speech_limits.say, whisper=cfg.speech_limits.whisper, shout=cfg.speech_limits.shout,
                  say_range=cfg.perception.say_range, whisper_range=cfg.perception.whisper_range, max_run=cfg.movement.max_run, max_ripple=cfg.rules.max_ripple)
        comm = [a["comm_header"], a["comm_none"].format(**kw)]
        if p.speaks:  # the room's wording may describe speech its own way (decisions 138)
            comm.append((w.get("comm_speech") or a["comm_speech"]).format(**kw))
        comm.append(a["comm_gesture"].format(**kw))
        if p.speaks:
            comm.append(a["speech_cut"])
        if pl.say_and_whisper and p.speaks:  # decisions 135
            comm += ["", w["whisper_also"].format(whisper=cfg.speech_limits.whisper,
                                                  whisper_range=cfg.perception.whisper_range, max_to=pl.whisper_max_to)]
        rf_key = cfg.prompt.reply_format or ("reply_format_feel" if cfg.prompt.feel else None)
        reply_format = ws[rf_key] if rf_key else '{"think": "your private thoughts", "action": {...}, "comm": {...}}'
        if pl.say_and_whisper:
            reply_format = w["reply_format"]
        if cfg.prompt.think_max_words is not None:
            reply_format = reply_format.replace("{think_max}", str(cfg.prompt.think_max_words))
        carry = f"\n{self.gm.carry[p.id]}\n" if p.id in self.gm.carry else ""  # decisions 126
        return "\n".join([
            f"You are Player {p.id}.", "", c.personas[p.id], goal + carry,
            "YOUR CONDITION", CONDITION[p.profile] + sight, "",
            w["where"].format(w=pl.width, h=pl.height, w1=pl.width - 1, h1=pl.height - 1),
            people, w["rounds"].format(rounds=pl.rounds), "",
            w["each_round"].format(), "", *comm, "", a["naming"], "",
            "Reply with JSON only:", reply_format, ""])

    def now_lines(self, obs: Player) -> list[dict]:
        """Who this player sees right now, with the game's sight rules (range, blocking, detail by distance)."""
        f, V = self.filter, self.lcfg.perception.vision
        out: list[dict] = []
        if not obs.sees:
            return out
        f._blockers = {p.pos for p in self.players.values()} if V else set()
        far: dict[str, int] = {}
        for other in sorted(self.players.values(), key=lambda q: q.id):
            if other.id == obs.id:
                continue
            if not f._can_see(obs, obs.pos, other.pos):
                if V and V.far_counts and king(obs.pos, other.pos) > self.lcfg.perception.sight_range:
                    d = direction(obs.pos, other.pos)
                    far[d] = far.get(d, 0) + 1
                continue
            moved = self.w["moved" if self.moved_last.get(other.id) else "stood"]
            x, y = other.pos
            out.append({"cat": "now", "kind": "player", "player": other.id, "pos": [x, y],
                        "text": self.gm.content.wording["sight_player_hidden_stamina"].format(id=other.id, x=x, y=y,
                                                                                              moved=moved)})
        if far:
            order = ("N", "NE", "E", "SE", "S", "SW", "W", "NW")
            vw = self.gm.content.perception["vision"]
            parts = [vw["far_one" if far[d] == 1 else "far_many"].format(n=far[d], dir=d) for d in order if d in far]
            out.append({"cat": "now", "kind": "far", "text": vw["far"].format(parts=vw["joiner"].join(parts))})
        if not out:
            out.append({"cat": "now", "kind": "nobody", "text": self.w["nobody"]})
        return out

    def turn_prompt(self, p: Player, k: int, now: list[dict], full: bool = False) -> str:
        """full: every round (for the notes); otherwise only the last pre_lobby.history_rounds (decisions 105)."""
        w, n = self.w, self.cfg.pre_lobby.rounds
        parts = [w["round_header"].format(k=k, n=n), w["you_are"].format(x=p.pos[0], y=p.pos[1]), ""]
        keep = self.cfg.pre_lobby.history_rounds
        blocks = list(enumerate(self.history[p.id], start=1))
        if keep and not full:
            blocks = blocks[-keep:]
        if blocks:
            parts.append(self.gm.content.wording["headers"]["history"])
            for i, block in blocks:
                parts.append(w["history_round"].format(k=i))
                parts += [f"- {x}" for x in block]
            parts.append("")
        parts += [self.gm.content.wording["headers"]["now"], *[f"- {e['text']}" for e in now], "",
                  w["choose"].format(k=k)]
        return "\n".join(parts) + "\n"

    # ---- calls ----

    async def _call(self, pid: str, prompt: str, schema: dict, kind: str, k: int):
        gm = self.gm
        agent = gm.agents[pid]
        provider = getattr(agent, "provider", None)
        if provider is None:  # scripted: a fixed reply, so scripted runs stay byte-identical
            raw = ({"notes": f"I waited in the room as {pid}."} if kind == "notes" else
                   {"feel": "steady", "think": "waiting", "action": {"type": "stand"},
                    "comm": {"type": "say", "text": f"I am {pid}."}})
            gm.log.write("pre_lobby_call", 0, round=k, kind=kind, player=pid, provider="scripted", parsed_reply=raw)
            return raw
        res = await provider.call(self.paths[pid], prompt, schema, agent.model)
        gm.calls += 1
        cost = res.cost_usd or 0.0
        gm.cost["episode"] += cost
        gm.cost[pid] += cost
        u = res.usage or {}
        gm.tokens["input"] += (u.get("input_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0) \
            + (u.get("cache_read_input_tokens") or 0)
        gm.tokens["output"] += u.get("output_tokens") or 0
        gm.log.write("pre_lobby_call", 0, round=k, kind=kind, player=pid, provider=provider.name, model=agent.model,
                     call=res.to_dict(), estimated_cost=cost)
        return res.parsed if res.ok else None

    # ---- the rounds ----

    async def run(self) -> dict[str, str]:
        gm, pl, lcfg = self.gm, self.cfg.pre_lobby, self.lcfg
        ids = sorted(self.players)
        gm.log.write("pre_lobby_start", 0, rounds=pl.rounds, width=pl.width, height=pl.height,
                     start_positions={pid: list(self.players[pid].pos) for pid in ids})
        schema = lobby_schema(lcfg)
        for k in range(1, pl.rounds + 1):
            now = {pid: self.now_lines(self.players[pid]) for pid in ids}
            prompts = {pid: self.turn_prompt(self.players[pid], k, now[pid]) for pid in ids}
            for pid in ids:
                gm.log.write("pre_lobby_observation", 0, round=k, player=pid, events=now[pid], prompt=prompts[pid])
            raws = await asyncio.gather(*(self._call(pid, prompts[pid], schema, "round", k) for pid in ids))
            verdicts, extra = {}, {}
            for pid, raw in zip(ids, raws):
                v = referee(self.players[pid], Reply(raw=raw, error=None if raw is not None else "invalid_reply"),
                            self.state, lcfg, self.filter.voice_tags(pid))
                if v.action.type not in LOBBY_ACTIONS:  # nothing physical is done to anyone in the room
                    v.rejections.append({"level": "action", "reason": "not possible in the waiting room"})
                    v.action = Action("stand")
                verdicts[pid] = v
                xw = self.extra_whisper(pid, raw, v)
                if xw is not None:
                    extra[pid] = xw
                gm.log.write("pre_lobby_verdict", 0, round=k, **v.to_dict(),
                             **({"whisper": whisper_dict(xw)} if xw is not None else {}))
            res = resolve_turn(self.state, verdicts, "green", k, lcfg, random.Random(0))
            gm.log.write("pre_lobby_resolution", 0, round=k, moves=res.to_dict()["moves"],
                         positions_after={pid: list(self.players[pid].pos) for pid in ids})
            start_pos, end_pos = dict(res.start_positions), {pid: self.players[pid].pos for pid in ids}
            ann = [{"kind": "lobby", "text": self.w["announce_soon"]}] if k == pl.rounds - 1 else []
            post = self.filter.post_events(k, list(self.players.values()), start_pos, end_pos, verdicts, res, ann)
            # decisions 135: the second whispers, heard the same way as the first; one pass per target (decisions 138)
            for i in range(max((len(cs) for cs in extra.values()), default=0)):
                xv = {pid: Verdict(player=pid, action=Action("stand"), comm=cs[i]) for pid, cs in extra.items()
                      if i < len(cs)}
                for pid in ids:
                    post[pid] += self.filter.speech_events(self.players[pid], start_pos, xv)
            if pl.whispers_seen:
                self.show_whispers(ids, post, verdicts, extra)
            for pid in ids:
                gm.log.write("pre_lobby_perceived", 0, round=k, player=pid, events=post[pid])
                pre = compact_pre(now[pid]) if lcfg.prompt.compact_history else [e["text"] for e in now[pid]]
                pre = [x for x in pre if x != self.w["nobody"]]
                ev = (compact_post(post[pid], gm.content.wording, gm.content.announcements, lcfg.prompt.compact_events)
                      if lcfg.prompt.compact_history else [e["text"] for e in post[pid]])
                own = self_line(verdicts[pid], gm.content.wording, lcfg.prompt.include_own_thoughts)
                if pid in extra:
                    to = gm.content.wording.get("ids_joiner", ", ").join(c.to for c in extra[pid])
                    own += " " + gm.content.wording["self"]["whispered"].format(to=to, text=extra[pid][0].text)
                self.history[pid].append([*pre, own, *ev])
            self.moved_last = {pid: end_pos[pid] != start_pos[pid] for pid in ids}
        notes = await self.write_notes(ids)
        gm.log.write("pre_lobby_end", 0, rounds=pl.rounds, notes=notes)
        return notes

    def show_whispers(self, ids, post, verdicts, extra):
        """Decisions 138: every player in the room who can see sees each whisper as "A whispers to B" (not the
        words), in place of the game's "someone whispers something to someone"; the target still hears the words."""
        ws = [(pid, [v.comm.to_id]) for pid, v in sorted(verdicts.items()) if v.comm.type == "whisper"]
        ws += [(pid, [c.to_id for c in cs]) for pid, cs in sorted(extra.items())]
        joiner = self.gm.content.wording.get("ids_joiner", ", ")
        for obs in ids:
            ev = [e for e in post[obs] if e.get("kind") != "whisper_other"]
            if self.players[obs].sees:  # a target sees the others the whisper also went to
                ev += [{"cat": "speech", "kind": "whisper_seen", "speaker": a, "to": bs,
                        "text": self.w["whisper_seen"].format(id=a, to=joiner.join(
                            self.gm.content.wording["you"] if b == obs else b for b in bs))}
                       for a, bs in ws if obs != a and not (bs == [obs])]
            post[obs] = ev

    def extra_whisper(self, pid: str, raw, v):
        """Decisions 135: the reply's "whisper" field, checked as a whisper, one Comm per target (decisions 138: "to"
        may list up to whisper_max_to players; duplicates count once). None when off, absent, none, or every target
        refused (each reason is added to the verdict's rejections)."""
        if not self.cfg.pre_lobby.say_and_whisper or not isinstance(raw, dict):
            return None
        x = raw.get("whisper")
        if not isinstance(x, dict) or x.get("type") != "whisper":
            return None
        to = x.get("to")
        tos = list(dict.fromkeys(to)) if isinstance(to, list) else [to]
        n = self.cfg.pre_lobby.whisper_max_to
        if len(tos) > n:
            v.rejections.append({"level": "whisper", "reason": f"{len(tos)} targets exceeds {n}"})
            tos = tos[:n]
        out, seen = [], set()
        for t in tos:
            c, reasons = _check_comm(self.players[pid], {**x, "to": t}, self.state, self.lcfg,
                                     self.filter.voice_tags(pid))
            v.rejections += [{"level": "whisper", "reason": r} for r in reasons]
            if c.type == "whisper" and c.to_id != pid and c.to_id not in seen:
                seen.add(c.to_id)
                out.append(c)
        return out or None

    async def write_notes(self, ids: list[str]) -> dict[str, str]:
        pl = self.cfg.pre_lobby
        ask = self.w["notes_ask"].format(words=pl.notes_max_words)

        async def one(pid: str) -> str:
            p = self.players[pid]
            history = self.turn_prompt(p, pl.rounds, [], full=True).rsplit(self.gm.content.wording["headers"]["now"], 1)[0]
            raw = await self._call(pid, f"{history}\n{ask}\n", NOTES_SCHEMA, "notes", pl.rounds)
            text = raw.get("notes") if isinstance(raw, dict) and isinstance(raw.get("notes"), str) else ""
            n = len(text.split())
            if n > pl.notes_max_words:
                text = truncate_words(text, pl.notes_max_words)
            self.gm.log.write("pre_lobby_notes", 0, player=pid, notes=text,
                              **({"truncated_from": n} if n > pl.notes_max_words else {}))
            (self.gm.run_dir / "players" / pid / "lobby_notes.md").write_text(text.strip() + "\n", encoding="utf-8")
            return text

        texts = await asyncio.gather(*(one(pid) for pid in ids))
        return dict(zip(ids, texts))


__all__ = ["PreLobby", "lobby_config", "lobby_schema", "LOBBY_ACTIONS"]
