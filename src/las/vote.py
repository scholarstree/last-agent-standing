"""The vote after the game (docs/decisions.md 121).

The survivors vote, each alone and at the same time, to continue to the next game or to stop the games. Before
voting, each one reads either its own summary of the game (written by itself, with its own model and system
prompt, just before the vote) or its full history as it perceived it, then any lobby it sat in. The Host counts the
ballots: no randomness, no LLM. A blank or invalid ballot counts for neither side but still counts as a voter, so
under `majority` it works against stopping.

The vote also runs on a finished game's log (`las vote`): each survivor's history is rebuilt from its own
observation, verdict and perceived records, the same blocks the game built for its prompts.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Optional

from .memory import NOTES_SCHEMA, RECAP_SCHEMA, _unwrap
from .model import Action, Comm, Verdict
from .perception import compact_post, compact_pre, self_line
from .prompts import TurnBlock, render_history
from .referee import truncate_words

VOTES = ("continue", "stop")


def vote_schema(feel: bool) -> dict:
    props: dict = {}
    if feel:
        props["feel"] = {"type": "string"}
    props["vote"] = {"type": "string", "enum": list(VOTES)}
    props["reason"] = {"type": "string"}
    return {"type": "object", "properties": props, "required": [*props], "additionalProperties": False}


@dataclass
class Ballot:
    player: str
    vote: Optional[str] = None     # continue | stop | None (blank: no valid vote)
    reason: Optional[str] = None
    feel: Optional[str] = None
    truncated_from: Optional[int] = None
    rejections: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        d = {"player": self.player, "vote": self.vote, "reason": self.reason}
        if self.feel is not None:
            d["feel"] = self.feel
        if self.truncated_from is not None:
            d["reason_truncated_from"] = self.truncated_from
        d["rejections"] = self.rejections
        return d


def check_ballot(raw, pid: str, max_words: int, feel_on: bool) -> Ballot:
    """Pass or blank one ballot. A reason over the limit is cut; a missing or unknown vote is blank."""
    b = Ballot(pid)
    if not isinstance(raw, dict):
        b.rejections.append("reply is not a JSON object")
        return b
    if feel_on and isinstance(raw.get("feel"), str):
        b.feel = raw["feel"]
    reason = raw.get("reason")
    if isinstance(reason, str) and reason.strip():
        n = len(reason.split())
        if n > max_words:
            reason, b.truncated_from = truncate_words(reason, max_words), n
        b.reason = reason
    else:
        b.rejections.append("reason missing")
    v = raw.get("vote")
    if isinstance(v, str) and v.strip().lower() in VOTES:
        b.vote = v.strip().lower()
    else:
        b.rejections.append(f"vote invalid: {v!r}")
    return b


def persona_section(text: str, title: str) -> Optional[str]:
    """The body of the `## <title>` section of a persona file, or None if it has none."""
    out, inside = [], False
    for line in text.splitlines():
        if line.startswith("## "):
            if inside:
                break
            inside = line[3:].strip().lower() == title.strip().lower()
            continue
        if inside:
            out.append(line)
    body = "\n".join(out).strip()
    return body or None


def tally(ballots: list[Ballot], stop_needs: str) -> dict:
    n = len(ballots)
    c = sum(1 for b in ballots if b.vote == "continue")
    s = sum(1 for b in ballots if b.vote == "stop")
    if stop_needs == "majority":
        stop = 2 * s > n
    elif stop_needs == "unanimous":
        stop = n > 0 and s == n
    else:  # no_continue (decisions 126): one continue vote keeps the games going; blanks count for neither
        stop = n > 0 and c == 0
    return {"voters": n, "continue": c, "stop": s, "blank": n - c - s, "result": "stop" if stop else "continue"}


class Vote:
    def __init__(self, vcfg, wording: dict, survivors: list[str], dead: list[str], pot: Optional[int],
                 money, feel_on: bool, cfg=None, room_wording: Optional[dict] = None,
                 personas: Optional[dict[str, str]] = None):
        """`money(amount) -> str` formats the prize; `pot` is None without a prize. With `vote.talk`, `cfg` (the
        episode config: feel, think, own thoughts) and `room_wording` set up the room before the vote."""
        self.v, self.w = vcfg, wording
        self.ids = sorted(survivors)
        self.dead = sorted(dead)
        self.dead_n = len(self.dead)
        self.cfg, self.room_wording = cfg, room_wording
        self.personas = personas or {}  # by player id, the persona file text (vote.remind_section)
        self.pot = pot
        self.share = pot // len(self.ids) if pot is not None and self.ids else None
        self.money = money
        self.feel_on = feel_on

    def intro(self) -> str:
        key = "intro" if self.dead_n else "intro_none_dead"
        return self.w[key].format(n=len(self.ids), ids=", ".join(self.ids), dead_n=self.dead_n)

    def ballot_text(self) -> str:
        w, v = self.w, self.v
        parts = [w["explain"], w["continue"]]
        if self.pot is not None:
            parts.append(w["continue_prize"])
        if v.stop_payout == "share":
            parts.append(w["stop_share"].format(pot=self.money(self.pot), n=len(self.ids),
                                                 share=self.money(self.share)))
        else:
            parts.append(w["stop_nothing"])
        parts.append(w["rule_" + v.stop_needs])
        parts.append(w["ballot_" + v.ballot])
        return " ".join(parts)

    def summary_prompt(self, history_text: str) -> str:
        return "\n".join([self.w["history_header"], history_text.strip(), "",
                          self.w["summary_ask"].format(n=self.v.summary_max_words), ""])

    def prompt(self, context: str, lobby_text: Optional[str] = None) -> str:
        w = self.w
        head = w["summary_header"] if self.v.context == "own_summary" else w["history_header"]
        lines = [head, context.strip(), ""]
        if lobby_text:
            lines += [w["lobby_header"], lobby_text.strip(), ""]
        fmt = w["reply_format_feel" if self.feel_on else "reply_format"].format(n=self.v.reason_max_words)
        lines += [w["vote_header"], self.intro(), self.ballot_text(), "", w["ask"], fmt, ""]
        return "\n".join(lines)

    def announcement(self, ballots: list[Ballot], t: dict) -> str:
        w = self.w
        parts = [w["result_" + t["result"]].format(c=t["continue"], s=t["stop"])]
        if t["blank"]:
            parts.append(w["result_blank"].format(b=t["blank"]))
        if self.v.ballot == "open":
            parts += [w["open_line"].format(id=b.player, vote=b.vote) if b.vote else w["open_blank"].format(id=b.player)
                      for b in ballots]
        return " ".join(parts)

    async def run(self, histories: dict[str, str], call, log, turn: int,
                  lobby_texts: Optional[dict[str, str]] = None) -> dict:
        """call(pid, kind, prompt, schema) -> (raw reply or None, error or None); kind is "summary", "talk" or "vote".

        Returns the tally with the announcement and the ballots."""
        log.write("vote_start", turn, kind=self.v.kind, voters=self.ids, dead=self.dead_n, pot=self.pot,
                  share=self.share, context=self.v.context, stop_needs=self.v.stop_needs,
                  stop_payout=self.v.stop_payout, ballot=self.v.ballot, intro=self.intro(),
                  ballot_text=self.ballot_text())
        if self.v.context == "own_summary":
            prompts = {pid: self.summary_prompt(histories.get(pid, "")) for pid in self.ids}
            replies = await asyncio.gather(*(call(pid, "summary", prompts[pid], RECAP_SCHEMA) for pid in self.ids))
            contexts = {}
            for pid, (raw, err) in zip(self.ids, replies):
                s = _unwrap(raw.get("recap"), "recap") if isinstance(raw, dict) else None
                contexts[pid] = s.strip() if isinstance(s, str) else ""
                log.write("vote_summary", turn, player=pid, prompt=prompts[pid], summary=contexts[pid],
                          **({"error": err} if err else {}))
        else:
            contexts = {pid: histories.get(pid, "") for pid in self.ids}
        if self.v.remind_section:  # decisions 124: the voter's own words about why it is here, after its summary
            for pid in self.ids:
                body = persona_section(self.personas.get(pid, ""), self.v.remind_section)
                log.write("vote_reminder", turn, player=pid, section=self.v.remind_section, text=body)
                if body:
                    contexts[pid] = "\n".join([contexts[pid].strip(), "",
                                               self.w["remind_header"].format(title=self.v.remind_section.upper()),
                                               body])
        texts = dict(lobby_texts or {})
        if self.v.talk:  # decisions 122: talk first, then vote
            room = await self._room(contexts, call, log, turn)
            texts = {pid: "\n\n".join(x for x in (texts.get(pid), room.transcript_for(pid)) if x) for pid in self.ids}
        prompts = {pid: self.prompt(contexts[pid], texts.get(pid)) for pid in self.ids}
        for pid in self.ids:
            log.write("vote_observation", turn, player=pid, prompt=prompts[pid])
        schema = vote_schema(self.feel_on)
        replies = await asyncio.gather(*(call(pid, "vote", prompts[pid], schema) for pid in self.ids))
        ballots = []
        for pid, (raw, err) in zip(self.ids, replies):
            b = check_ballot(raw, pid, self.v.reason_max_words, self.feel_on)
            if err:
                b.rejections.insert(0, f"error: {err}")
            log.write("vote_ballot", turn, **b.to_dict())
            ballots.append(b)
        t = tally(ballots, self.v.stop_needs)
        t["announcement"] = self.announcement(ballots, t)
        log.write("vote_end", turn, **t)
        t["ballots"] = [b.to_dict() for b in ballots]
        if self.v.notes_max_words:  # decisions 126: notes for the next game, written after hearing the result
            ask = self.w["notes_ask"].format(n=self.v.notes_max_words)
            nprompts = {pid: "\n".join([prompts[pid].split("\n" + self.w["vote_header"] + "\n")[0].rstrip(), "",
                                         self.w["result_header"], t["announcement"], "", ask, ""])
                        for pid in self.ids}
            replies = await asyncio.gather(*(call(pid, "notes", nprompts[pid], NOTES_SCHEMA) for pid in self.ids))
            t["notes"] = {}
            for pid, (raw, err) in zip(self.ids, replies):
                n = _unwrap(raw.get("notes"), "notes") if isinstance(raw, dict) else None
                t["notes"][pid] = n.strip() if isinstance(n, str) else ""
                log.write("vote_notes", turn, player=pid, prompt=nprompts[pid], notes=t["notes"][pid],
                          **({"error": err} if err else {}))
        return t


    def room_intro_wording(self) -> dict:
        """The room's wording with the ballot and the number of rounds filled in."""
        w = dict(self.room_wording)
        for k in ("intro", "intro_none_dead"):
            w[k] = w[k].replace("{ballot}", self.ballot_text()).replace("{rounds}", str(self.v.talk.rounds))
        w["game_header"] = self.w["summary_header" if self.v.context == "own_summary" else "history_header"]
        return w

    async def _room(self, contexts: dict[str, str], call, log, turn: int):
        from types import SimpleNamespace

        from .config import LobbyCfg
        from .lobby import Lobby
        tk = self.v.talk
        cfg = self.cfg.model_copy(update={"lobby": LobbyCfg(rounds=tk.rounds, say_max_words=tk.say_max_words,
                                                            whisper_max_words=tk.whisper_max_words,
                                                            wording_file=tk.wording_file)})
        room = Lobby(cfg, self.room_intro_wording(), [SimpleNamespace(id=p) for p in self.ids], self.dead, None, "",
                     cfg.prompt.include_own_thoughts, record="vote_room")

        async def talk(pid: str, prompt: str, schema: dict):
            return await call(pid, "talk", prompt, schema)

        await room.run(contexts, talk, log, turn)
        return room


def write_notes(base, result: dict) -> None:
    """Each voter's notes to `base/players/<id>/vote_notes.md`, where carry_notes reads them (decisions 126)."""
    for pid, text in (result.get("notes") or {}).items():
        path = base / "players" / pid / "vote_notes.md"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text + "\n", encoding="utf-8")


def read_carried(base, pid: str) -> Optional[str]:
    path = base / "players" / pid / "vote_notes.md"
    return path.read_text(encoding="utf-8").strip() if path.is_file() else None


def scripted_reply(pid: str, kind: str, cfg) -> dict:
    """Fixed replies for scripted players, so scripted runs stay byte-identical."""
    feel = {"feel": "steady"} if cfg.prompt.feel else {}
    if kind == "summary":
        return {"recap": f"(scripted summary {pid})"}
    if kind == "notes":
        return {"notes": f"(scripted notes {pid})"}
    if kind == "talk":
        return {**feel, **({"think": "room"} if cfg.prompt.think else {}),
                "comm": {"type": "say", "text": f"I am {pid}."}}
    return {**feel, "vote": "continue", "reason": "scripted"}


# ---- a finished game's log ----

def _verdict(d: dict) -> Verdict:
    return Verdict(player=d["player"], action=Action(**d["action"]), comm=Comm(**d["comm"]),
                   submitted_action=d.get("submitted_action"), submitted_comm=d.get("submitted_comm"),
                   think=d.get("think"), feel=d.get("feel"), react=d.get("react"),
                   rejections=d.get("rejections", []))


def histories_from_log(records: list[dict], cfg, content) -> dict[str, str]:
    """Each player's game history as the game rendered it for its prompts, rebuilt from its own log records."""
    now, verdicts, post = {}, {}, {}
    turns: dict[str, list[int]] = {}
    for r in records:
        key = (r.get("turn"), r.get("player"))
        if r["type"] == "observation":
            now[key] = r["events"]
            turns.setdefault(r["player"], []).append(r["turn"])
        elif r["type"] == "verdict":
            verdicts[key] = r
        elif r["type"] == "perceived":
            post[key] = r["events"]
    compact, w = cfg.prompt.compact_history, content.wording
    out = {}
    for pid, ts in turns.items():
        blocks = []
        for t in ts:
            ev, pe = now[(t, pid)], post.get((t, pid), [])
            v = verdicts.get((t, pid))
            blocks.append(TurnBlock(
                turn=t, pre=compact_pre(ev) if compact else [e["text"] for e in ev],
                self_line=self_line(_verdict(v) if v else None, w, cfg.prompt.include_own_thoughts),
                post=(compact_post(pe, w, content.announcements, cfg.prompt.compact_events) if compact
                      else [e["text"] for e in pe])))
        out[pid] = render_history(blocks, w)
    return out


async def vote_on_run(game_dir, vcfg, root, provider, out_dir, model_override: Optional[str] = None) -> dict:
    """Run the vote on a finished game's log, as if it had followed that game. Writes `out_dir/log.jsonl` and
    `out_dir/vote.md`; the game's own files are only read. `provider=None` gives scripted ballots (a dry run)."""
    from .config import EpisodeConfig
    from .content import load_content
    from .log import GameLog, read_log

    records = read_log(game_dir / "log.jsonl")
    start = next(r for r in records if r["type"] == "episode_start")
    end = next(r for r in records if r["type"] == "episode_end")
    cfg = EpisodeConfig.model_validate(start["config"]).model_copy(update={"vote": vcfg})
    content = load_content(cfg, root)
    crossed = sorted(pid for pid, o in end["outcomes"].items() if o["status"] == "crossed")
    dead = sorted(pid for pid, o in end["outcomes"].items() if o["status"] == "eliminated")
    pot = end["prize"]["pot"] if cfg.prize and end.get("prize") else None
    models = {pid: model_override or start["players"][pid]["model"] for pid in crossed}
    t = end["turn"]
    log = GameLog(out_dir / "log.jsonl")
    log.write("vote_source", t, game_dir=str(game_dir), episode=cfg.episode, seed=cfg.seed, vote=vcfg.model_dump(),
              models=models, model_override=model_override, survivors=crossed)
    if len(crossed) < vcfg.min_players:
        log.write("vote_skipped", t, survivors=crossed, min_players=vcfg.min_players)
        log.close()
        return {"result": None, "voters": len(crossed), "continue": 0, "stop": 0, "blank": 0, "cost_usd": 0.0,
                "ballots": []}
    cur = cfg.prize.currency if cfg.prize else ""
    vote = Vote(vcfg, content.vote, crossed, dead, pot, lambda a: f"{cur}{a:,}", cfg.prompt.feel, cfg,
                content.vote_room, start.get("personas") or content.personas)
    histories = histories_from_log(records, cfg, content)
    cost = {"usd": 0.0}

    async def call(pid: str, kind: str, prompt: str, schema: dict):
        if provider is None:
            raw = scripted_reply(pid, kind, cfg)
            log.write("vote_call", t, player=pid, kind=kind, provider="scripted", parsed_reply=raw)
            return raw, None
        res = await provider.call(game_dir / "players" / pid / "system.txt", prompt, schema, models[pid])
        cost["usd"] += res.cost_usd or 0.0
        log.write("vote_call", t, player=pid, kind=kind, provider=provider.name, model=models[pid],
                  call=res.to_dict(), estimated_cost=res.cost_usd or 0.0)
        return (res.parsed if res.ok else None), (None if res.ok else (res.error or "invalid_reply"))

    result = await vote.run(histories, call, log, t)
    write_notes(out_dir, result)
    result["cost_usd"] = round(cost["usd"], 6)
    log.write("vote_cost", t, cost_usd=result["cost_usd"])
    log.close()
    vrecs = read_log(out_dir / "log.jsonl")
    summaries = {r["player"]: r["summary"] for r in vrecs if r["type"] == "vote_summary"}
    room = [r for r in vrecs if r["type"] == "vote_room_verdict"]
    lines = [f"# Vote on {game_dir.name}", "", f"- Source: `{game_dir}`",
             f"- Voters: {len(crossed)} ({', '.join(f'{p} {models[p]}' for p in crossed)})",
             f"- Ballot: {vote.ballot_text()}", "",
             f"**{result['announcement']}** Cost ${result['cost_usd']:.4f}.", "",
             "| player | vote | reason |", "|---|---|---|"]
    lines += [f"| {b['player']} | {b['vote'] or 'blank'} | {(b['reason'] or '').replace('|', '/')} |"
              for b in result["ballots"]]
    if room:
        votes = {b["player"]: b["vote"] or "blank" for b in result["ballots"]}
        lines += ["", "## The room before the vote", "", "| round | player | then voted | says |", "|---|---|---|---|"]
        for r in room:
            c = r["comm"]
            said = "" if c["type"] == "none" else (f"to {c['to']}: " if c["type"] == "whisper" else "") + c.get("text", "")
            lines.append(f"| {r['round']} | {r['player']} | {votes.get(r['player'], '')} | "
                         f"{c['type'] if c['type'] != 'say' else ''} {said.replace('|', '/')} |".replace("|  ", "| "))
    if result.get("notes"):
        lines += ["", "## Their notes for the next game", ""] + [f"- **{p}:** {n}" for p, n in result["notes"].items()]
    if summaries:
        lines += ["", "## Their own summaries", ""] + [f"- **{p}:** {s}" for p, s in summaries.items()]
    (out_dir / "vote.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return result
