"""The lobby after the game (docs/decisions.md 69).

Survivors sit in one room for a few rounds. Each round every survivor, at the same time, says something to the
room, whispers to one other survivor, or stays silent. Everyone hears every say and sees who whispers to whom;
only the target hears a whisper. Lines are heard from the next round. No randomness, no game rules, no costs.
Each survivor's prompt is its own game recap, the room intro and the room as it perceived it so far.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Optional

from .model import Player
from .referee import truncate_words


@dataclass
class LobbyLine:
    round: int
    speaker: str
    type: str                      # say | whisper | none
    text: Optional[str] = None
    to: Optional[str] = None
    feel: Optional[str] = None
    think: Optional[str] = None
    truncated_from: Optional[int] = None
    rejections: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        d = {"round": self.round, "player": self.speaker, "comm": {"type": self.type}}
        if self.text is not None:
            d["comm"]["text"] = self.text
        if self.to is not None:
            d["comm"]["to"] = self.to
        if self.truncated_from is not None:
            d["comm"]["truncated_from"] = self.truncated_from
        if self.feel is not None:
            d["feel"] = self.feel
        d["think"] = self.think
        d["rejections"] = self.rejections
        return d


def lobby_schema(feel: bool, think: bool = True) -> dict:
    props: dict = {}
    if feel:
        props["feel"] = {"type": "string"}
    if think:  # prompt.think off: no think field here either (decisions 110, 122)
        props["think"] = {"type": "string"}
    props["comm"] = {"type": "object", "properties": {"type": {"enum": ["none", "say", "whisper"]},
                                                      "text": {"type": "string"}, "to": {"type": "string"}},
                     "required": ["type"]}
    return {"type": "object", "properties": props, "required": [*props]}


def check_reply(raw, speaker: str, survivors: list[str], rnd: int, cfg) -> LobbyLine:
    """Pass or block one lobby reply. Anything invalid becomes silence, with the reason recorded."""
    lc, feel_on = cfg.lobby, cfg.prompt.feel
    if not isinstance(raw, dict):
        return LobbyLine(rnd, speaker, "none", rejections=["reply is not a JSON object"])
    feel = raw.get("feel") if feel_on and isinstance(raw.get("feel"), str) else None
    think = raw.get("think") if isinstance(raw.get("think"), str) else None
    c = raw.get("comm")
    line = LobbyLine(rnd, speaker, "none", feel=feel, think=think)
    if not isinstance(c, dict) or c.get("type") not in ("none", "say", "whisper"):
        line.rejections.append("comm invalid")
        return line
    if c["type"] == "none":
        return line
    text = c.get("text")
    if not isinstance(text, str) or not text.strip():
        line.rejections.append(f"{c['type']} without text")
        return line
    limit = lc.say_max_words if c["type"] == "say" else lc.whisper_max_words
    n = len(text.split())
    if n > limit:
        text, line.truncated_from = truncate_words(text, limit), n
    if c["type"] == "whisper":
        to = str(c.get("to", "")).strip()
        if to not in survivors or to == speaker:
            line.rejections.append(f"whisper target not in the room: {to!r}")
            return line
        line.to = to
    line.type, line.text = c["type"], text
    return line


def heard(line: LobbyLine, listener: str, w: dict) -> Optional[str]:
    """How `listener` perceives `line` (its own lines included)."""
    if line.speaker == listener:
        if line.type == "say":
            return w["you_said"].format(text=line.text)
        if line.type == "whisper":
            return w["you_whispered"].format(to=line.to, text=line.text)
        return w["you_silent"]
    if line.type == "say":
        return w["said"].format(id=line.speaker, text=line.text)
    if line.type == "whisper":
        if line.to == listener:
            return w["whisper_to_you"].format(id=line.speaker, text=line.text)
        return w["whisper_other"].format(id=line.speaker, to=line.to)
    return w["silent"].format(id=line.speaker)


class Lobby:
    def __init__(self, cfg, wording: dict, survivors: list[Player], dead: list[str], pot: Optional[int],
                 currency: str, include_thoughts: bool, record: str = "lobby"):
        """`record` prefixes the log record types: "lobby" after the game, "vote_room" before a vote (decisions 122)."""
        self.cfg, self.w = cfg, wording
        self.record = record
        self.ids = [p.id for p in survivors]
        self.dead = dead
        self.pot, self.currency = pot, currency
        self.include_thoughts = include_thoughts
        self.lines: list[LobbyLine] = []

    def intro(self) -> str:
        w = self.w
        key = "intro" if self.dead else "intro_none_dead"
        text = w[key].format(n=len(self.ids), ids=", ".join(self.ids), dead=", ".join(self.dead))
        if self.pot is not None:
            text += " " + w["prize"].format(pot=f"{self.currency}{self.pot:,}")
        return text

    def room_for(self, pid: str) -> list[str]:
        w = self.w
        if not self.lines:
            return [w["nothing_yet"]]
        out: list[str] = []
        for k in sorted({ln.round for ln in self.lines}):
            out.append(w["round_header"].format(k=k))
            for ln in (x for x in self.lines if x.round == k):
                if ln.speaker == pid and self.include_thoughts:
                    if ln.feel:
                        out.append("- " + w["you_felt"].format(text=ln.feel))
                    if ln.think:
                        out.append("- " + w["you_thought"].format(text=ln.think))
                h = heard(ln, pid, w)
                if h:
                    out.append("- " + h)
        return out

    def prompt(self, pid: str, recap: str, rnd: int) -> str:
        w, lc = self.w, self.cfg.lobby
        fmt = w[("reply_format_feel" if self.cfg.prompt.feel else "reply_format")
                + ("" if self.cfg.prompt.think else "_nothink")]
        return "\n".join([
            w["game_header"], recap.strip(), "", self.intro(), "", w["room_header"], *self.room_for(pid), "",
            w["ask"].format(k=rnd, n=lc.rounds), w["options"].format(say=lc.say_max_words, whisper=lc.whisper_max_words),
            fmt, ""])

    def transcript_for(self, pid: str) -> str:
        """The room as `pid` perceived it, for its end-of-game notes."""
        return "\n".join([self.intro(), *self.room_for(pid)])

    async def run(self, recaps: dict[str, str], call, log, turn: int) -> None:
        """call(pid, prompt, schema) -> (raw reply or None, error or None)."""
        schema = lobby_schema(self.cfg.prompt.feel, self.cfg.prompt.think)
        r = self.record
        log.write(f"{r}_start", turn, survivors=self.ids, dead=self.dead, rounds=self.cfg.lobby.rounds,
                  intro=self.intro())
        for rnd in range(1, self.cfg.lobby.rounds + 1):
            prompts = {pid: self.prompt(pid, recaps.get(pid, ""), rnd) for pid in self.ids}
            for pid in self.ids:
                log.write(f"{r}_observation", turn, round=rnd, player=pid, prompt=prompts[pid])
            replies = await asyncio.gather(*(call(pid, prompts[pid], schema) for pid in self.ids))
            new = []
            for pid, (raw, err) in zip(self.ids, replies):
                line = check_reply(raw, pid, self.ids, rnd, self.cfg)
                if err:
                    line.rejections.insert(0, f"error: {err}")
                log.write(f"{r}_verdict", turn, **line.to_dict())
                new.append(line)
            self.lines += new  # heard from the next round: everyone speaks at once
        log.write(f"{r}_end", turn, rounds=self.cfg.lobby.rounds,
                  lines=[ln.to_dict() for ln in self.lines])
