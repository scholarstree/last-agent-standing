"""Claude Code CLI provider: one fresh `claude -p` process per call (spec section 17)."""
from __future__ import annotations

import asyncio
import json
import os
import re
import signal
import time
from pathlib import Path

from las.config import RunConfig
from las.providers.base import Attempt, CallResult

# Kept from the parent environment: how Claude Code logs in and where it keeps its settings.
_KEEP_CLAUDE_VARS = {"CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK",
                     "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"}


def player_env() -> dict[str, str]:
    """The parent environment without Claude Code session variables (CLAUDECODE, CLAUDE_CODE_*, CLAUDE_EFFORT, ...).

    When `las run` is launched from inside a Claude Code session those variables mark the player process as a
    child session and add session context to its prompt, so a run would differ by where it was started."""
    return {k: v for k, v in os.environ.items()
            if k in _KEEP_CLAUDE_VARS or not (k.startswith("CLAUDE") or k.startswith("ANTHROPIC_SESSION"))}

_FENCE = re.compile(r"^\s*```(?:json)?\s*\n?(.*?)\n?```\s*$", re.DOTALL)


def _as_dict(value: object) -> dict | None:
    return value if isinstance(value, dict) else None


def _parse_reply(output: dict) -> dict | None:
    """structured_output if it is a dict; else json.loads(result), fences stripped."""
    so = _as_dict(output.get("structured_output"))
    if so is not None:
        return so
    result = output.get("result")
    if isinstance(result, str):
        text = result.strip()
        m = _FENCE.match(text)
        if m:
            text = m.group(1).strip()
        try:
            return _as_dict(json.loads(text))
        except ValueError:
            return None
    return None


def _cost(output: dict) -> float:
    try:
        return float(output.get("total_cost_usd") or 0.0)
    except (TypeError, ValueError):
        return 0.0


async def _kill(proc: asyncio.subprocess.Process) -> None:
    """Kill the process group and reap the process."""
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        try:
            proc.kill()
        except ProcessLookupError:
            pass
    await proc.wait()


class ClaudeCliProvider:
    name = "claude_cli"

    def __init__(self, run_cfg: RunConfig, cwd: Path | None = None):
        self.run_cfg = run_cfg
        self.cwd = cwd

    @property
    def prompt_form(self) -> str:
        return self.run_cfg.claude_cli.prompt_via

    def build_argv(
        self, system_prompt_path: Path, turn_prompt: str, schema: dict, model: str
    ) -> list[str]:
        cfg = self.run_cfg.claude_cli
        argv = [cfg.binary, "-p"]
        if cfg.prompt_via == "arg":
            argv.append(turn_prompt)
        argv += ["--model", model, "--system-prompt-file", str(Path(system_prompt_path).resolve())]
        argv += list(cfg.flags) + list(cfg.extra_flags)
        argv += ["--json-schema", json.dumps(schema)]
        return argv

    async def _run_once(
        self, argv: list[str], turn_prompt: str, attempt_no: int
    ) -> tuple[Attempt, dict | None]:
        """Run one process. Returns (attempt record, JSON output object or None).

        The output object is returned whenever stdout was a JSON object, even if the attempt
        counts as an api_error (an is_error output still carries cost and usage).
        """
        t0 = time.monotonic()

        def elapsed_ms() -> int:
            return int((time.monotonic() - t0) * 1000)

        stdin_data = turn_prompt.encode("utf-8") if self.prompt_form == "stdin" else None
        try:
            proc = await asyncio.create_subprocess_exec(
                *argv,
                stdin=asyncio.subprocess.PIPE if stdin_data is not None else asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                cwd=self.cwd,
                env=player_env(),
                start_new_session=True,  # own process group, so a kill reaches any children
            )
        except OSError as e:  # binary missing, not executable, ...
            return Attempt(attempt_no, elapsed_ms(), False, None, "", str(e), "api_error"), None

        try:
            out_b, err_b = await asyncio.wait_for(
                proc.communicate(stdin_data), self.run_cfg.call_timeout_seconds)
        except asyncio.TimeoutError:
            await _kill(proc)
            return (Attempt(attempt_no, elapsed_ms(), True, proc.returncode, "", "", "timeout"),
                    None)
        except BaseException:  # cancelled or interrupted: never leak the process
            await _kill(proc)
            raise

        stdout = out_b.decode("utf-8", errors="replace")
        stderr = err_b.decode("utf-8", errors="replace")
        try:
            obj = json.loads(stdout)
        except ValueError:
            obj = None
        output = obj if isinstance(obj, dict) else None
        failed = proc.returncode != 0 or output is None or bool(output.get("is_error"))
        return (Attempt(attempt_no, elapsed_ms(), False, proc.returncode, stdout, stderr,
                        "api_error" if failed else None),
                output)

    async def call(self, system_prompt_path: Path, turn_prompt: str, schema: dict, model: str) -> CallResult:
        """run_cfg.max_parallel caps the calls in flight (decisions 87); results don't depend on it."""
        n = self.run_cfg.max_parallel
        if not n:
            return await self._call(system_prompt_path, turn_prompt, schema, model)
        if getattr(self, "_sem", None) is None:
            self._sem = asyncio.Semaphore(n)
        async with self._sem:
            return await self._call(system_prompt_path, turn_prompt, schema, model)

    async def _call(self, system_prompt_path: Path, turn_prompt: str, schema: dict, model: str) -> CallResult:
        argv = self.build_argv(system_prompt_path, turn_prompt, schema, model)
        attempts: list[Attempt] = []
        output: dict | None = None
        cost = 0.0
        for n in range(1, 2 + max(0, self.run_cfg.api_retries)):
            attempt, output = await self._run_once(argv, turn_prompt, n)
            attempts.append(attempt)
            if output is not None:
                cost += _cost(output)  # every attempt that reported a cost was billed
            if attempt.error != "api_error" or attempt.exit_code is None:
                break  # success, timeout (never retried) or a process that could not start

        last = attempts[-1]
        usage = _as_dict(output.get("usage")) if output is not None else None
        error = last.error
        parsed = None
        if error is None:
            parsed = _parse_reply(output)
            if parsed is None:
                error = last.error = "bad_output"  # not retried
        return CallResult(
            ok=parsed is not None, parsed=parsed, timed_out=last.timed_out, error=error,
            usage=usage, cost_usd=cost, duration_ms=last.duration_ms, exit_code=last.exit_code,
            raw_output=last.stdout, attempts=attempts, argv=argv, prompt_form=self.prompt_form,
        )
