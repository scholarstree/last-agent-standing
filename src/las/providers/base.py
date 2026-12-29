"""Provider-neutral call types (spec section 17)."""
from __future__ import annotations

import asyncio
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Protocol


@dataclass
class Attempt:
    attempt: int
    duration_ms: int
    timed_out: bool
    exit_code: int | None
    stdout: str
    stderr: str
    error: str | None  # None, "timeout", "api_error", "bad_output"


@dataclass
class CallResult:
    ok: bool                      # True if we got a parsed reply dict
    parsed: dict | None           # the reply object (structured_output, or json.loads(result))
    timed_out: bool
    error: str | None             # final error kind or None
    usage: dict | None            # the "usage" object from output
    cost_usd: float               # total_cost_usd (0.0 if missing)
    duration_ms: int              # last attempt
    exit_code: int | None
    raw_output: str               # last attempt stdout
    attempts: list[Attempt] = field(default_factory=list)
    argv: list[str] = field(default_factory=list)  # the command run (without the prompt text)
    prompt_form: str = "stdin"    # "stdin" or "arg"

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class Provider(Protocol):
    name: str

    async def call(
        self, system_prompt_path: Path, turn_prompt: str, schema: dict, model: str
    ) -> CallResult: ...


async def call_many(provider: Provider, jobs: list[tuple], parallel: bool = True) -> list[CallResult]:
    """Run provider calls, results in job order. Each job is a tuple of call() arguments:
    (system_prompt_path, turn_prompt, schema, model). `parallel=False` runs them one by one."""
    if not parallel:
        return [await provider.call(*job) for job in jobs]
    return list(await asyncio.gather(*(provider.call(*job) for job in jobs)))
