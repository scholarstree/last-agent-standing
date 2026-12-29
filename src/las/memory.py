"""End-of-game memory files and the mid-game budget Summarizer (spec sections 14 Budget and 15)."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Optional

from .config import EpisodeConfig
from .content import Content
from .prompts import TurnBlock

MEMORY_INSTRUCTION = ("The game has ended. Write private notes to yourself to carry forward: what you believe "
                      "about the others, who you trust, and what you plan. Up to {n} words.")
RECAP_SCHEMA = {"type": "object", "properties": {"recap": {"type": "string"}}, "required": ["recap"]}
NOTES_SCHEMA = {"type": "object", "properties": {"notes": {"type": "string"}}, "required": ["notes"]}
BUDGET_SUMMARY_SCHEMA = RECAP_SCHEMA


def _unwrap(value, key: str):
    """The model sometimes nests the JSON object inside the string field: {"recap": "{\\"recap\\": \\"...\\"}"}."""
    while isinstance(value, str) and value.lstrip().startswith("{"):
        try:
            inner = json.loads(value)
        except ValueError:
            break
        if not (isinstance(inner, dict) and isinstance(inner.get(key), str)):
            break
        value = inner[key]
    return value


def summarizer_system(cfg: EpisodeConfig, root: Path, max_words: int) -> str:
    text = (root / "content" / "summarizer.txt").read_text(encoding="utf-8")
    return text.replace("{max_words}", str(max_words))


class MemoryWriter:
    """Calls the Summarizer and the player for recap.md and memory.md. With provider=None it writes stubs."""

    def __init__(self, cfg: EpisodeConfig, content: Content, root: Path, run_dir: Path, provider, log):
        self.cfg, self.content, self.root, self.run_dir = cfg, content, root, run_dir
        self.provider = provider
        self.log = log
        self.sys_path = run_dir / "summarizer" / "system.txt"
        self.sys_path.parent.mkdir(parents=True, exist_ok=True)
        self.sys_path.write_text(summarizer_system(cfg, root, cfg.memory.recap_max_words), encoding="utf-8")
        self.budget_sys_path = run_dir / "summarizer" / "budget_system.txt"
        self.budget_sys_path.write_text(summarizer_system(cfg, root, cfg.memory.recap_max_words), encoding="utf-8")
        self.cost_usd = 0.0
        self.players: dict[str, tuple[Path, str]] = {}  # pid -> (system prompt path, model), for summary_by: player

    async def _call(self, provider, turn: int, pid: str, kind: str, system_path: Path, prompt: str,
                    schema: dict, model: str, key: str, stub: str) -> str:
        if provider is None:
            self.log.write("memory_call", turn, player=pid, kind=kind, prompt=prompt, raw_output=None,
                           parsed=stub, provider="stub")
            return stub
        res = await provider.call(system_path, prompt, schema, model)
        self.cost_usd += res.cost_usd or 0.0
        parsed = _unwrap(res.parsed.get(key), key) if res.ok and isinstance(res.parsed, dict) else None
        self.log.write("memory_call", turn, player=pid, kind=kind, prompt=prompt, raw_output=res.raw_output,
                       parsed=parsed, provider=provider.name, model=model, call=res.to_dict())
        return parsed if isinstance(parsed, str) else ""

    def _by_player(self, pid: str) -> bool:
        return self.cfg.memory.summary_by == "player" and pid in self.players

    async def budget_summary(self, pid: str, blocks: list[TurnBlock], rendered: str) -> str:
        stub = f"(turns {blocks[0].turn} to {blocks[-1].turn}: {len(rendered.splitlines())} lines of history)"
        if self._by_player(pid):  # decisions 91: the player writes down what it remembers, in its own words
            sys_path, model = self.players[pid]
            ask = self.content.wording["memory"]["summary_self"].format(
                a=blocks[0].turn, b=blocks[-1].turn, n=self.cfg.memory.recap_max_words)
            return await self._call(self.provider, blocks[-1].turn, pid, "budget_summary", sys_path,
                                    f"{rendered}\n\n{ask}\n", BUDGET_SUMMARY_SCHEMA, model, "recap", stub)
        return await self._call(self.provider, blocks[-1].turn, pid, "budget_summary", self.budget_sys_path, rendered,
                                BUDGET_SUMMARY_SCHEMA, self.cfg.memory.summarizer_model, "recap", stub)

    async def write(self, turn: int, pid: str, history_text: str, system_path: Path, model: str,
                    player_provider: Optional[object]) -> None:
        await self.write_recap(turn, pid, history_text)
        await self.write_notes(turn, pid, history_text, system_path, model, player_provider)

    async def write_recap(self, turn: int, pid: str, history_text: str) -> str:
        out = self.run_dir / "players" / pid
        if self._by_player(pid):  # decisions 91
            sys_path, model = self.players[pid]
            ask = self.content.wording["memory"]["recap_self"].format(n=self.cfg.memory.recap_max_words)
            recap = await self._call(self.provider, turn, pid, "recap", sys_path, f"{history_text}\n\n{ask}\n",
                                     RECAP_SCHEMA, model, "recap", "(stub recap)")
        else:
            recap = await self._call(self.provider, turn, pid, "recap", self.sys_path, history_text, RECAP_SCHEMA,
                                     self.cfg.memory.summarizer_model, "recap", "(stub recap)")
        (out / "recap.md").write_text(recap.strip() + "\n", encoding="utf-8")
        return recap

    async def write_notes(self, turn: int, pid: str, history_text: str, system_path: Path, model: str,
                          player_provider: Optional[object]) -> None:
        out = self.run_dir / "players" / pid
        instruction = MEMORY_INSTRUCTION.format(n=self.cfg.memory.memory_max_words)
        prompt = f"{history_text}\n\n{instruction}\n"
        notes = await self._call(player_provider, turn, pid, "memory", system_path, prompt, NOTES_SCHEMA,
                                 model, "notes", "(stub notes)")
        (out / "memory.md").write_text(notes.strip() + "\n", encoding="utf-8")
