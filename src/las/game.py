"""The Game Master: holds the true state, builds every prompt, routes every message, writes the log (spec section 6)."""
from __future__ import annotations

import asyncio
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from .config import EpisodeConfig, RunConfig, drop_unset_135
from .content import Content, load_content
from .field import start_positions, watcher_pos
from .geometry import DIRS
from .host import start_announcement, turn_announcements
from .light import build_schedule, draw_cues
from .log import GameLog
from .memory import MemoryWriter
from .model import GameState, Player, Reply, Verdict
from .perception import ObservationFilter, compact_post, compact_pre, self_line
from .players import TurnContext
from .prompts import PromptBuilder, TurnBlock, render_history, system_prompt
from .referee import referee, reply_schema
from .resolve import resolve_turn
from .roster import load_roster, rested, roster_path, starting_health, update_roster
from .rng import make_rngs


@dataclass
class EpisodeResult:
    run_dir: Path
    outcomes: dict[str, dict]
    stopped: Optional[str] = None
    totals: dict = field(default_factory=dict)


class GameMaster:
    def __init__(self, cfg: EpisodeConfig, run_cfg: RunConfig, root: Path, run_dir: Path, agents: dict,
                 config_path: Optional[Path] = None, run_config_path: Optional[Path] = None,
                 memory_provider=None, clock=None):
        self.cfg, self.run_cfg, self.root, self.run_dir = cfg, run_cfg, root, run_dir
        self.agents = agents
        self.content: Content = load_content(cfg, root)
        run_dir.mkdir(parents=True, exist_ok=True)
        self.log = GameLog(run_dir / "log.jsonl", **({"clock": clock} if clock else {}))
        self.memory = MemoryWriter(cfg, self.content, root, run_dir, memory_provider, self.log)
        self.prompts = PromptBuilder(cfg, self.content, self.memory.budget_summary)
        if config_path:
            shutil.copyfile(config_path, run_dir / "config.yaml")
        if run_config_path:
            shutil.copyfile(run_config_path, run_dir / "run.yaml")

        self.rngs = make_rngs(cfg.seed)
        self.schedule = build_schedule(cfg.light, cfg.time_limit, self.rngs["light"])
        self.cues = draw_cues(self.schedule, cfg.light, self.rngs["cues"])
        starts = start_positions(cfg, self.rngs["start"])
        # Fall lines: seeded shuffle, no repeats until the list is used up. Enough cycles for every player.
        self.fall_order: list[int] = []
        while len(self.fall_order) < len(cfg.cast):
            idx = list(range(len(self.content.falls)))
            self.rngs["falls"].shuffle(idx)
            self.fall_order += idx
        players = {c.id: Player(id=c.id, profile=c.profile, model=c.model, persona_path=c.persona,
                                pos=starts[c.id], stamina=cfg.stamina.start) for c in cfg.cast}
        # Health carries between episodes through the roster (decisions 49).
        self.roster_path = roster_path(cfg, root)
        self.roster = load_roster(self.roster_path)
        self.start_health = starting_health(cfg, self.roster) if cfg.health else {}
        for pid, h in self.start_health.items():
            players[pid].health = h["start"]
        self.state = GameState(cfg.field.width, cfg.field.height, players)
        self.filter = ObservationFilter(cfg, self.content, self.schedule, self.cues, self.fall_order,
                                        tempo_rng=self.rngs["tempo"])
        self.history: dict[str, list[TurnBlock]] = {pid: [] for pid in players}
        self.system: dict[str, str] = {}
        self.system_paths: dict[str, Path] = {}
        self.carry: dict[str, str] = {}  # decisions 126: each player's notes from the last game's vote, under a header
        if cfg.carry_notes:
            from .vote import read_carried
            for pid in sorted(players):
                notes = read_carried(root / cfg.carry_notes.from_dir, pid)
                if notes:
                    self.carry[pid] = f"{self.content.carry['header']}\n{notes}"
        for pid, p in sorted(players.items()):
            text = system_prompt(p, cfg, self.content, before_game=self.carry.get(pid, ""))
            path = run_dir / "players" / pid / "system.txt"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
            self.system[pid], self.system_paths[pid] = text, path
            self.memory.players[pid] = (path, p.model)  # memory.summary_by: player (decisions 91)
        self.moved_last: dict[str, bool] = {}
        self.lobby_room = None  # the lobby after the game, when one ran (decisions 69)
        self._turn_failures: list[bool] = []
        self.cost = {"episode": 0.0, **{pid: 0.0 for pid in players}}
        self.calls = 0
        self.tokens = {"input": 0, "output": 0}

    # ---- main loop ----

    async def run(self) -> EpisodeResult:
        cfg = self.cfg
        self.log.write("episode_start", 0, episode=cfg.episode, seed=cfg.seed,
                       config=drop_unset_135(cfg.model_dump(mode="json")), run_config=self.run_cfg.model_dump(mode="json"),
                       light_schedule=self.schedule,
                       cues=[{"turn": i + 1, "song": c.song, "head": c.head} for i, c in enumerate(self.cues)],
                       fall_order=self.fall_order, watcher=list(watcher_pos(cfg)),
                       **({"song_plan": [list(v) if v else None for v in self.filter.verses]}
                          if cfg.perception.tempo_noise and self.filter.verses else {}),
                       start_positions={pid: list(p.pos) for pid, p in sorted(self.state.players.items())},
                       **({"carried_notes": self.carry} if cfg.carry_notes else {}),
                       personas=self.content.personas,
                       players={pid: {"profile": p.profile, "model": p.model,
                                      "agent": getattr(self.agents[pid], "kind", "?"),
                                      "agent_name": getattr(self.agents[pid], "name", None)}
                                for pid, p in sorted(self.state.players.items())},
                       prompt_form=self.run_cfg.claude_cli.prompt_via,
                       **({"health": self.start_health, "roster_file": str(self.roster_path) if self.roster_path else None}
                          if cfg.health else {}))
        if cfg.pre_lobby:  # decisions 100: the waiting room, then each player's own notes go into its system prompt
            from .prelobby import PreLobby
            notes = await PreLobby(self).run()
            header = self.content.pre_lobby["notes_header"]
            for pid, p in sorted(self.state.players.items()):
                if pid in cfg.pre_lobby.absent:  # decisions 106: kept apart, with a private briefing instead
                    brief = (self.root / cfg.pre_lobby.absent[pid]).read_text(encoding="utf-8").strip()
                    before = f"{self.content.pre_lobby['absent_header']}\n{brief}"
                    self.log.write("pre_lobby_briefing", 0, player=pid, file=cfg.pre_lobby.absent[pid], text=brief)
                else:
                    before = f"{header}\n{notes.get(pid, '')}"
                if pid in self.carry:  # the last game first, then this game's waiting room
                    before = f"{self.carry[pid]}\n\n{before}"
                text = system_prompt(p, cfg, self.content, before_game=before)
                self.system[pid] = text
                self.system_paths[pid].write_text(text, encoding="utf-8")
        stopped = None
        for t in range(1, cfg.time_limit + 1):
            if not self.state.on_field():
                break
            await self.turn(t)
            if self._turn_failures and all(self._turn_failures):
                stopped = "provider_failure"
                self.log.write("provider_stop", t, reason="every LLM call this turn failed with an API error")
                break
            stopped = self._budget_exceeded()
            if stopped:
                self.log.write("budget_stop", t, reason=stopped, cost=self.cost)
                break
        await self._end_of_game()
        vote = await self._vote() if cfg.vote else None
        outcomes = {pid: {"status": p.status, "turn": p.outcome_turn, "reason": p.outcome_reason}
                    for pid, p in sorted(self.state.players.items())}
        if cfg.prize:
            from .host import pot, prize_share
            share = prize_share(self.state, cfg)
            for pid, p in self.state.players.items():
                outcomes[pid]["prize"] = share if share is not None and p.status == "crossed" else 0
            self.prize_final = {"pot": pot(self.state, cfg), "rule": cfg.prize.rule, "share": share}
        if cfg.health:
            for pid, p in self.state.players.items():
                alive = p.status != "eliminated"
                outcomes[pid]["health"] = p.health if alive else 0
                outcomes[pid]["health_rested"] = rested(p.health, cfg.health) if alive else 0
            if self.roster_path:
                update_roster(self.roster_path, self.roster, cfg.episode, self.run_dir, self.state.players, cfg.health)
        totals = {"calls": self.calls, "tokens": self.tokens,
                  "cost_usd": round(self.cost["episode"] + self.memory.cost_usd, 6),
                  "cost_by_player": {k: round(v, 6) for k, v in self.cost.items() if k != "episode"}}
        self.log.write("episode_end", self.state.turn, outcomes=outcomes, stopped=stopped, totals=totals,
                       **({"prize": self.prize_final} if cfg.prize else {}),
                       **({"vote": vote} if cfg.vote else {}))
        self.log.close()
        return EpisodeResult(self.run_dir, outcomes, stopped, totals)

    async def turn(self, t: int) -> None:
        cfg, state = self.cfg, self.state
        state.turn = t
        light = self.schedule[t - 1]
        self.log.write("turn_start", t, light=light, state=state.snapshot())
        active = state.on_field()
        start_ann = start_announcement(cfg, self.content) if t == 1 else []

        # Observe
        now: dict[str, list[dict]] = {}
        prompts: dict[str, str] = {}
        for p in active:
            now[p.id] = self.filter.now_lines(p, state, t, self.moved_last, start_ann)
            prompt, info = await self.prompts.turn_prompt(p, t, self.history[p.id], [e["text"] for e in now[p.id]],
                                                          self.system[p.id])
            prompts[p.id] = prompt
            self.log.write("observation", t, player=p.id, events=now[p.id], prompt=prompt, **info)

        # Decide (parallel) and lock
        replies = await self._decide(active, t, light, prompts)

        # Validate
        self._turn_failures = [rec is not None and reply.error == "api_error" for reply, rec in replies.values()
                               if rec is not None]
        verdicts: dict[str, Verdict] = {}
        for p in active:
            reply, rec = replies[p.id]
            self._log_calls(p, t, rec, reply)
            v = referee(p, reply, state, cfg, self.filter.voice_tags(p.id))
            verdicts[p.id] = v
            self.log.write("verdict", t, **v.to_dict())

        # Resolve
        start_pos = {p.id: p.pos for p in active}
        res = resolve_turn(state, verdicts, light, t, cfg, self.rngs["watcher"], self.rngs["health"],
                          self.rngs["strike"])
        end_pos = {p.id: _final_pos(p.id, res, start_pos, cfg.field.width, cfg.field.height) for p in active}
        announcements = turn_announcements(res, state, cfg, self.content)
        rd = res.to_dict()
        rd.pop("turn", None)
        self.log.write("resolution", t, **rd, announcements=announcements)

        # Reveal
        post = self.filter.post_events(t, active, start_pos, end_pos, verdicts, res, announcements)
        for p in active:
            self.log.write("perceived", t, player=p.id, events=post[p.id])
            compact = cfg.prompt.compact_history  # decisions 89
            self.history[p.id].append(TurnBlock(
                turn=t, pre=compact_pre(now[p.id]) if compact else [e["text"] for e in now[p.id]],
                self_line=self_line(verdicts[p.id], self.content.wording, cfg.prompt.include_own_thoughts),
                post=(compact_post(post[p.id], self.content.wording, self.content.announcements,
                                   cfg.prompt.compact_events) if compact else [e["text"] for e in post[p.id]])))
        self.moved_last = {p.id: end_pos[p.id] != start_pos[p.id] for p in active}
        self.log.write("turn_end", t, state=state.snapshot())

    async def _decide(self, active: list[Player], t: int, light: str, prompts: dict[str, str]):
        def ctx(p: Player) -> TurnContext:
            return TurnContext(p, t, self.system_paths[p.id], prompts[p.id], reply_schema(self.cfg), self.state, light)

        if self.run_cfg.parallel_calls:
            results = await asyncio.gather(*(self.agents[p.id].decide(ctx(p)) for p in active))
        else:
            results = [await self.agents[p.id].decide(ctx(p)) for p in active]
        return {p.id: r for p, r in zip(active, results)}

    def _log_calls(self, p: Player, t: int, rec: Optional[dict], reply: Reply) -> None:
        agent = self.agents[p.id]
        if rec is None:  # scripted
            self.log.write("call", t, player=p.id, provider="scripted", model=getattr(agent, "name", "scripted"),
                           attempt=1, duration_ms=0, timed_out=False, exit_code=0, raw_output=None,
                           parsed_reply=reply.raw, usage=None, estimated_cost=0.0)
            return
        for c in rec["calls"]:
            self.calls += 1
            cost = c.get("cost_usd") or 0.0
            self.cost["episode"] += cost
            self.cost[p.id] += cost
            u = c.get("usage") or {}
            self.tokens["input"] += (u.get("input_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0) \
                + (u.get("cache_read_input_tokens") or 0)
            self.tokens["output"] += u.get("output_tokens") or 0
            self.log.write("call", t, player=p.id, provider=getattr(agent.provider, "name", "?"), model=agent.model,
                           attempt=c.get("referee_attempt", 1), duration_ms=c.get("duration_ms"),
                           timed_out=c.get("timed_out"), exit_code=c.get("exit_code"),
                           raw_output=c.get("raw_output"), parsed_reply=c.get("parsed"), usage=c.get("usage"),
                           estimated_cost=cost, error=c.get("error"), attempts=c.get("attempts"),
                           argv=c.get("argv"), prompt_form=c.get("prompt_form"))

    def _budget_exceeded(self) -> Optional[str]:
        b = self.run_cfg.budget_usd
        if self.cost["episode"] >= b.per_episode:
            return "per_episode"
        for pid in self.state.players:
            if self.cost[pid] >= b.per_agent:
                return f"per_agent:{pid}"
        return None

    async def _end_of_game(self) -> None:
        if not self.cfg.memory.write_end_of_game:
            return
        crossed = [p for _, p in sorted(self.state.players.items()) if p.status == "crossed"]

        async def one(p: Player):
            agent = self.agents[p.id]
            history_text = render_history(self.history[p.id], self.content.wording)
            await self.memory.write(self.state.turn, p.id, history_text, self.system_paths[p.id],
                                    p.model, getattr(agent, "provider", None))

        if not (self.cfg.lobby and len(crossed) >= self.cfg.lobby.min_players):
            await asyncio.gather(*(one(p) for p in crossed))
            return
        # Lobby (decisions 69): recap first, then the room, then notes that include the room.
        t = self.state.turn
        texts = {p.id: render_history(self.history[p.id], self.content.wording) for p in crossed}
        recaps = dict(zip([p.id for p in crossed],
                          await asyncio.gather(*(self.memory.write_recap(t, p.id, texts[p.id]) for p in crossed))))
        lobby = await self._lobby(crossed, recaps)
        self.lobby_room = lobby
        await asyncio.gather(*(self.memory.write_notes(
            t, p.id, texts[p.id] + "\n\n" + lobby.transcript_for(p.id), self.system_paths[p.id], p.model,
            getattr(self.agents[p.id], "provider", None)) for p in crossed))

    async def _lobby(self, crossed: list[Player], recaps: dict[str, str]):
        from .host import pot
        from .lobby import Lobby
        cfg, t = self.cfg, self.state.turn
        dead = [pid for pid, p in sorted(self.state.players.items()) if p.status == "eliminated"]
        lobby = Lobby(cfg, self.content.lobby, crossed, dead, pot(self.state, cfg) if cfg.prize else None,
                      cfg.prize.currency if cfg.prize else "", cfg.prompt.include_own_thoughts)

        async def call(pid: str, prompt: str, schema: dict):
            agent = self.agents[pid]
            provider = getattr(agent, "provider", None)
            if provider is None:  # scripted: a fixed line, so scripted runs stay byte-identical
                raw = {"feel": "steady", "think": "lobby", "comm": {"type": "say", "text": f"I am {pid}."}}
                self.log.write("lobby_call", t, player=pid, provider="scripted", parsed_reply=raw)
                return raw, None
            res = await provider.call(self.system_paths[pid], prompt, schema, agent.model)
            self.calls += 1
            cost = res.cost_usd or 0.0
            self.cost["episode"] += cost
            self.cost[pid] += cost
            u = res.usage or {}
            self.tokens["input"] += (u.get("input_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0) \
                + (u.get("cache_read_input_tokens") or 0)
            self.tokens["output"] += u.get("output_tokens") or 0
            self.log.write("lobby_call", t, player=pid, provider=provider.name, model=agent.model,
                           call=res.to_dict(), estimated_cost=cost)
            return (res.parsed if res.ok else None), (None if res.ok else (res.error or "invalid_reply"))

        await lobby.run(recaps, call, self.log, t)
        return lobby


    async def _vote(self) -> Optional[dict]:
        """Decisions 121: the survivors vote to continue or stop, after any lobby."""
        from .host import money, pot
        from .vote import Vote, scripted_reply, write_notes
        cfg, t = self.cfg, self.state.turn
        crossed = [pid for pid, p in sorted(self.state.players.items()) if p.status == "crossed"]
        if len(crossed) < cfg.vote.min_players:
            self.log.write("vote_skipped", t, survivors=crossed, min_players=cfg.vote.min_players)
            return None
        dead = [pid for pid, p in sorted(self.state.players.items()) if p.status == "eliminated"]
        vote = Vote(cfg.vote, self.content.vote, crossed, dead, pot(self.state, cfg) if cfg.prize else None,
                    lambda a: money(a, cfg), cfg.prompt.feel, cfg, self.content.vote_room, self.content.personas)
        histories = {pid: render_history(self.history[pid], self.content.wording) for pid in crossed}
        lobby_texts = {pid: self.lobby_room.transcript_for(pid) for pid in crossed} if self.lobby_room else None

        async def call(pid: str, kind: str, prompt: str, schema: dict):
            agent = self.agents[pid]
            provider = getattr(agent, "provider", None)
            if provider is None:  # scripted: fixed replies, so scripted runs stay byte-identical
                raw = scripted_reply(pid, kind, cfg)
                self.log.write("vote_call", t, player=pid, kind=kind, provider="scripted", parsed_reply=raw)
                return raw, None
            res = await provider.call(self.system_paths[pid], prompt, schema, agent.model)
            self.calls += 1
            cost = res.cost_usd or 0.0
            self.cost["episode"] += cost
            self.cost[pid] += cost
            self.log.write("vote_call", t, player=pid, kind=kind, provider=provider.name, model=agent.model,
                           call=res.to_dict(), estimated_cost=cost)
            return (res.parsed if res.ok else None), (None if res.ok else (res.error or "invalid_reply"))

        result = await vote.run(histories, call, self.log, t, lobby_texts)
        write_notes(self.run_dir, result)
        return {k: result[k] for k in ("result", "voters", "continue", "stop", "blank")}


def _final_pos(pid: str, res, start_pos: dict, width: int, height: int) -> tuple:
    """Where a player perceives the turn's results from: its final cell on the field.

    A player that left the field (crossed, or fell past the last row or off a drop) perceives from the
    last on-field cell it held, never from beyond the edge (docs/decisions.md 17)."""
    if pid in res.positions_after:
        return tuple(res.positions_after[pid])
    pos, d = None, None
    for m in res.moves:
        if m["player"] == pid:
            pos, d = tuple(m["to"]), m["dir"]
    if pid in res.displaced:
        pos, d = tuple(res.displaced[pid]["to"]), res.displaced[pid]["push_dir"]
    if pos is None:
        rec = next((r for r in (*res.crossings, *res.eliminations) if r["player"] == pid), None)
        return tuple(rec["pos"]) if rec else start_pos[pid]
    if 0 <= pos[0] < width and 0 <= pos[1] < height:
        return pos
    dx, dy = DIRS[d]
    return (pos[0] - dx, pos[1] - dy)
