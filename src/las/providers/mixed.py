"""Several providers in one game (decisions 113): claude-* models go through claude -p, every other model through
the OpenRouter-style adapter. Each sub-provider keeps its own call cap (run_cfg.max_parallel)."""
from __future__ import annotations

from pathlib import Path

from las.providers.base import CallResult

CLAUDE_PREFIX = "claude-"


class MixedProvider:
    name = "mixed"

    def __init__(self, claude, openrouter):
        self.claude = claude
        self.openrouter = openrouter

    def for_model(self, model: str):
        return self.claude if model.startswith(CLAUDE_PREFIX) else self.openrouter

    async def call(self, system_prompt_path: Path, turn_prompt: str, schema: dict, model: str) -> CallResult:
        return await self.for_model(model).call(system_prompt_path, turn_prompt, schema, model)
