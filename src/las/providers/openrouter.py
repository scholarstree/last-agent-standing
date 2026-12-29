"""OpenRouter provider: one chat-completions request per call, no tools (docs/decisions.md 72).

Standard library only (urllib in a worker thread). The reply is asked for as JSON with the same schema the
claude_cli provider passes to --json-schema; fenced or plain JSON text is accepted too.
"""
from __future__ import annotations

import asyncio
import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path

from las.config import RunConfig
from las.providers.base import Attempt, CallResult
from las.providers.claude_cli import _FENCE, _as_dict


def _parse_text(text: str) -> dict | None:
    text = text.strip()
    m = _FENCE.match(text)
    if m:
        text = m.group(1).strip()
    try:
        return _as_dict(json.loads(text))
    except ValueError:
        return None


def _usage(raw: dict | None) -> dict | None:
    """OpenRouter usage, with the token counts also under the claude_cli names the game adds up."""
    if not isinstance(raw, dict):
        return None
    out = dict(raw)
    out["input_tokens"] = raw.get("prompt_tokens") or 0
    out["output_tokens"] = raw.get("completion_tokens") or 0
    return out


def _from_env_file(path: Path, key: str) -> str | None:
    """KEY=value from a .env file (quotes and an `export ` prefix allowed). The value is never logged."""
    if not path.is_file():
        return None
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip().removeprefix("export ").strip()
        if line.startswith(key + "="):
            return line.split("=", 1)[1].strip().strip("'\"") or None
    return None


class OpenRouterProvider:
    name = "openrouter"
    prompt_form = "messages"

    def __init__(self, run_cfg: RunConfig, api_key: str | None = None):
        self.run_cfg = run_cfg
        cfg = run_cfg.openrouter
        self.name = cfg.name
        self.api_key = api_key or os.environ.get(cfg.api_key_env) or _from_env_file(Path(".env"), cfg.api_key_env)
        if not self.api_key and cfg.key_required:
            raise SystemExit(f"OpenRouter needs an API key in ${cfg.api_key_env} or in ./.env")

    def build_body(self, system_prompt_path: Path, turn_prompt: str, schema: dict, model: str) -> dict:
        cfg = self.run_cfg.openrouter
        reasoning = cfg.reasoning_by_model.get(model, cfg.reasoning)
        if cfg.strip_prefix and model.startswith(cfg.strip_prefix):
            model = model[len(cfg.strip_prefix):]
        body = {
            "model": model,
            "messages": [{"role": "system", "content": Path(system_prompt_path).read_text(encoding="utf-8")},
                         {"role": "user", "content": turn_prompt}],
            "response_format": {"type": "json_schema",
                                "json_schema": {"name": "reply", "strict": False, "schema": schema}},
            "usage": {"include": True},
        }
        if reasoning is not None:
            body["reasoning"] = dict(reasoning)
        if cfg.temperature is not None:
            body["temperature"] = cfg.temperature
        if cfg.max_tokens is not None:
            body["max_tokens"] = cfg.max_tokens
        return body

    def _post(self, body: dict) -> tuple[int | None, str]:
        req = urllib.request.Request(
            self.run_cfg.openrouter.base_url.rstrip("/") + "/chat/completions",
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json",
                     **({"Authorization": f"Bearer {self.api_key}"} if self.api_key else {})},
            method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.run_cfg.call_timeout_seconds) as r:
                return r.status, r.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode("utf-8", errors="replace")

    async def _run_once(self, body: dict, n: int) -> tuple[Attempt, dict | None]:
        t0 = time.monotonic()

        def ms() -> int:
            return int((time.monotonic() - t0) * 1000)

        try:
            status, text = await asyncio.to_thread(self._post, body)
        except (TimeoutError, OSError) as e:
            timed_out = isinstance(e, TimeoutError) or "timed out" in str(e)
            return Attempt(n, ms(), timed_out, None, "", str(e), "timeout" if timed_out else "api_error"), None
        try:
            obj = _as_dict(json.loads(text))
        except ValueError:
            obj = None
        failed = status != 200 or obj is None or "error" in obj or not obj.get("choices")
        return Attempt(n, ms(), False, status, text, "", "api_error" if failed else None), obj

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
        body = self.build_body(system_prompt_path, turn_prompt, schema, model)
        attempts: list[Attempt] = []
        output: dict | None = None
        cost = 0.0
        for n in range(1, 2 + max(0, self.run_cfg.api_retries)):
            attempt, output = await self._run_once(body, n)
            attempts.append(attempt)
            u = (output or {}).get("usage") or {}
            cost += float(u.get("cost") or 0.0)
            if attempt.error != "api_error" or attempt.exit_code in (400, 401, 402, 403):
                break  # success, timeout (never retried) or a request that will never succeed
        last = attempts[-1]
        usage = _usage((output or {}).get("usage"))
        error, parsed = last.error, None
        if error is None:
            content = ((output["choices"][0].get("message") or {}).get("content")) or ""
            parsed = _parse_text(content) if isinstance(content, str) else None
            if parsed is None:
                error = last.error = "bad_output"
        return CallResult(
            ok=parsed is not None, parsed=parsed, timed_out=last.timed_out, error=error, usage=usage,
            cost_usd=cost, duration_ms=last.duration_ms, exit_code=last.exit_code, raw_output=last.stdout,
            attempts=attempts, argv=["POST", "/chat/completions", model], prompt_form=self.prompt_form)
