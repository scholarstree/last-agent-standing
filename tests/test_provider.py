"""Tests for the claude_cli provider (spec section 17), run against a fake binary."""
from __future__ import annotations

import asyncio
import stat
import sys
import time
from pathlib import Path

import pytest

from las.config import RunConfig, load_run
from las.providers import ClaudeCliProvider, call_many

ROOT = Path(__file__).resolve().parents[1]
FAKE = ROOT / "tests" / "fake_claude.py"
SCHEMA = {"type": "object", "properties": {"think": {"type": "string"}}}
SYS_PROMPT = ROOT / "config" / "run.yaml"  # any existing file; the fake ignores it


def _write_wrapper(path: Path, script: Path) -> None:
    path.write_text(f'#!/bin/sh\nexec {sys.executable} {script} "$@"\n')
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def make_cfg(tmp_path: Path, script: Path = FAKE, cli_update: dict | None = None,
             **overrides) -> RunConfig:
    base = load_run(ROOT / "config" / "run.yaml")
    wrapper = tmp_path / "claude"
    _write_wrapper(wrapper, script)
    cli = base.claude_cli.model_copy(update={"binary": str(wrapper), **(cli_update or {})})
    return base.model_copy(update={"claude_cli": cli, **overrides})


def set_env(monkeypatch, tmp_path, mode, **extra):
    monkeypatch.setenv("FAKE_MODE", mode)
    monkeypatch.setenv("FAKE_COUNTER", str(tmp_path / "counter"))
    for k, v in extra.items():
        monkeypatch.setenv(k, v)


def call(provider, prompt="hello turn", model="claude-haiku-5-5"):
    return asyncio.run(provider.call(SYS_PROMPT, prompt, SCHEMA, model))


def test_argv_flags(tmp_path):
    cfg = make_cfg(tmp_path)
    argv = ClaudeCliProvider(cfg).build_argv(Path("/x/system.txt"), "PROMPT TEXT", SCHEMA,
                                             "claude-haiku-5-5")
    assert argv[0] == cfg.claude_cli.binary and argv[1] == "-p"
    assert "PROMPT TEXT" not in argv  # stdin mode: prompt never in argv
    for flag in ["--tools", "--disallowedTools", "--safe-mode", "--no-session-persistence",
                 "--output-format", "--model", "--system-prompt-file", "--json-schema"]:
        assert flag in argv
    assert argv[argv.index("--tools") + 1] == ""
    assert argv[argv.index("--disallowedTools") + 1] == "mcp__*"
    assert argv[argv.index("--output-format") + 1] == "json"
    assert argv[argv.index("--model") + 1] == "claude-haiku-5-5"
    assert argv[argv.index("--system-prompt-file") + 1] == "/x/system.txt"
    assert argv[argv.index("--json-schema") + 1] == '{"type": "object", "properties": {"think": {"type": "string"}}}'


def test_argv_arg_mode_includes_prompt(tmp_path):
    cfg = make_cfg(tmp_path, cli_update={"prompt_via": "arg"})
    argv = ClaudeCliProvider(cfg).build_argv(Path("/x/s.txt"), "PROMPT TEXT", SCHEMA, "m")
    assert argv[1:3] == ["-p", "PROMPT TEXT"]


def test_stdin_mode_passes_prompt_via_stdin(tmp_path, monkeypatch):
    set_env(monkeypatch, tmp_path, "ok", FAKE_ECHO="1")
    res = call(ClaudeCliProvider(make_cfg(tmp_path)), prompt="STDIN-PAYLOAD 123")
    assert res.ok and res.error is None
    assert res.parsed["think"] == "STDIN-PAYLOAD 123"
    assert res.prompt_form == "stdin"
    assert "STDIN-PAYLOAD" not in " ".join(res.argv)


def test_ok_parse(tmp_path, monkeypatch):
    set_env(monkeypatch, tmp_path, "ok")
    res = call(ClaudeCliProvider(make_cfg(tmp_path)))
    assert res.ok and not res.timed_out and res.error is None
    assert res.parsed == {"think": "t", "action": {"type": "stand"}, "comm": {"type": "none"}}
    assert res.usage == {"input_tokens": 5, "output_tokens": 3}
    assert res.cost_usd == pytest.approx(0.001)
    assert res.exit_code == 0 and len(res.attempts) == 1
    assert res.to_dict()["parsed"]["think"] == "t"


def test_result_text_fallback(tmp_path, monkeypatch):
    set_env(monkeypatch, tmp_path, "result_text")
    res = call(ClaudeCliProvider(make_cfg(tmp_path)))
    assert res.ok and res.error is None
    assert res.parsed["action"] == {"type": "stand"}
    assert res.cost_usd == pytest.approx(0.002)


def test_timeout_not_retried(tmp_path, monkeypatch):
    set_env(monkeypatch, tmp_path, "sleep")
    cfg = make_cfg(tmp_path, call_timeout_seconds=1.0, api_retries=2)
    t0 = time.monotonic()
    res = call(ClaudeCliProvider(cfg))
    assert time.monotonic() - t0 < 5
    assert res.ok is False and res.timed_out is True and res.error == "timeout"
    assert len(res.attempts) == 1 and res.attempts[0].error == "timeout"


def test_fail_then_ok_retries(tmp_path, monkeypatch):
    set_env(monkeypatch, tmp_path, "fail_then_ok")
    res = call(ClaudeCliProvider(make_cfg(tmp_path, api_retries=2)))
    assert res.ok and res.error is None
    assert len(res.attempts) == 2
    assert res.attempts[0].error == "api_error" and res.attempts[0].exit_code == 1
    assert res.attempts[1].error is None


def test_error_flag_exhausts_retries(tmp_path, monkeypatch):
    set_env(monkeypatch, tmp_path, "error_flag")
    res = call(ClaudeCliProvider(make_cfg(tmp_path, api_retries=2)))
    assert res.ok is False and res.error == "api_error" and res.parsed is None
    assert len(res.attempts) == 3
    assert all(a.error == "api_error" for a in res.attempts)


def test_garbage_is_api_error(tmp_path, monkeypatch):
    set_env(monkeypatch, tmp_path, "garbage")
    res = call(ClaudeCliProvider(make_cfg(tmp_path, api_retries=0)))
    assert res.ok is False and res.error == "api_error"
    assert res.raw_output.strip() == "not json"


def test_bad_output_not_retried(tmp_path, monkeypatch):
    # Valid envelope but no structured_output and a non-JSON result -> bad_output, no retry.
    prose = tmp_path / "prose.py"
    prose.write_text(
        "import json,sys\nsys.stdin.read()\n"
        "print(json.dumps({'is_error': False, 'result': 'just prose'}))\n"
    )
    res = call(ClaudeCliProvider(make_cfg(tmp_path, script=prose, api_retries=2)))
    assert res.ok is False and res.error == "bad_output"
    assert len(res.attempts) == 1


def test_call_many_runs_in_parallel(tmp_path, monkeypatch):
    set_env(monkeypatch, tmp_path, "short_sleep")
    provider = ClaudeCliProvider(make_cfg(tmp_path))
    jobs = [(SYS_PROMPT, f"turn {i}", SCHEMA, "claude-haiku-5-5") for i in range(3)]
    t0 = time.monotonic()
    results = asyncio.run(call_many(provider, jobs))
    elapsed = time.monotonic() - t0
    assert elapsed < 1.4, f"took {elapsed:.2f}s, expected parallel (~0.5s)"
    assert len(results) == 3 and all(r.ok for r in results)


# ---- robustness ---------------------------------------------------------

def _pid_alive(pid: int) -> bool:
    import os
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    # A zombie still answers kill(0); treat it as dead.
    try:
        return Path(f"/proc/{pid}/stat").read_text().split()[2] != "Z"
    except OSError:
        return False


def test_timeout_kills_process_and_children(tmp_path):
    pidfile = tmp_path / "pids"
    script = tmp_path / "hang.py"
    script.write_text(
        "import os, subprocess, sys, time\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])\n"
        f"open({str(pidfile)!r}, 'w').write(f'{{os.getpid()}} {{child.pid}}')\n"
        "time.sleep(30)\n"
    )
    cfg = make_cfg(tmp_path, script=script, call_timeout_seconds=1.0, api_retries=2)
    res = call(ClaudeCliProvider(cfg))
    assert res.timed_out and res.error == "timeout" and len(res.attempts) == 1
    pids = [int(x) for x in pidfile.read_text().split()]
    time.sleep(0.2)
    assert not any(_pid_alive(p) for p in pids)


def test_missing_binary_is_api_error_not_exception(tmp_path):
    cfg = make_cfg(tmp_path, cli_update={"binary": str(tmp_path / "nope")})
    res = call(ClaudeCliProvider(cfg))
    assert res.ok is False and res.error == "api_error" and res.exit_code is None
    assert len(res.attempts) == 1


def test_cost_summed_over_billed_attempts_and_usage_kept(tmp_path):
    script = tmp_path / "err.py"
    script.write_text(
        "import json,sys\nsys.stdin.read()\n"
        "print(json.dumps({'is_error': True, 'result': 'overloaded', "
        "'usage': {'input_tokens': 7}, 'total_cost_usd': 0.01}))\n"
    )
    res = call(ClaudeCliProvider(make_cfg(tmp_path, script=script, api_retries=1)))
    assert res.error == "api_error" and len(res.attempts) == 2
    assert res.cost_usd == pytest.approx(0.02)
    assert res.usage == {"input_tokens": 7}


def test_bad_cost_value_is_zero(tmp_path):
    script = tmp_path / "badcost.py"
    script.write_text(
        "import json,sys\nsys.stdin.read()\n"
        "print(json.dumps({'is_error': False, 'structured_output': {'think': 'x'}, "
        "'total_cost_usd': 'free'}))\n"
    )
    res = call(ClaudeCliProvider(make_cfg(tmp_path, script=script)))
    assert res.ok and res.cost_usd == 0.0 and res.usage is None


def test_result_fence_without_newlines_and_non_object_result(tmp_path):
    script = tmp_path / "fence.py"
    script.write_text(
        "import json,sys\nsys.stdin.read()\n"
        "print(json.dumps({'is_error': False, 'result': '```json{\"think\": \"x\"}```'}))\n"
    )
    res = call(ClaudeCliProvider(make_cfg(tmp_path, script=script)))
    assert res.ok and res.parsed == {"think": "x"}
    script.write_text(
        "import json,sys\nsys.stdin.read()\n"
        "print(json.dumps({'is_error': False, 'result': '[1, 2]', 'structured_output': None}))\n"
    )
    res = call(ClaudeCliProvider(make_cfg(tmp_path, script=script)))
    assert not res.ok and res.error == "bad_output"


def test_to_dict_is_json_serialisable(tmp_path, monkeypatch):
    import json
    set_env(monkeypatch, tmp_path, "ok")
    res = call(ClaudeCliProvider(make_cfg(tmp_path)))
    d = json.loads(json.dumps(res.to_dict()))
    assert d["ok"] is True and d["attempts"][0]["exit_code"] == 0


def test_arg_mode_runs_with_prompt_in_argv(tmp_path, monkeypatch):
    set_env(monkeypatch, tmp_path, "ok")
    res = call(ClaudeCliProvider(make_cfg(tmp_path, cli_update={"prompt_via": "arg"})),
               prompt="ARG PROMPT")
    assert res.ok and res.prompt_form == "arg"


def test_extra_flags_follow_flags_before_schema(tmp_path):
    cfg = make_cfg(tmp_path, cli_update={"flags": ["--a"], "extra_flags": ["--effort", "low"]})
    argv = ClaudeCliProvider(cfg).build_argv(Path("/s"), "p", SCHEMA, "m")
    assert argv[argv.index("--a"):argv.index("--a") + 4] == ["--a", "--effort", "low", "--json-schema"]
    assert argv[-2] == "--json-schema"


def test_call_many_sequential_and_order(tmp_path, monkeypatch):
    set_env(monkeypatch, tmp_path, "ok", FAKE_ECHO="1")
    provider = ClaudeCliProvider(make_cfg(tmp_path))
    jobs = [(SYS_PROMPT, f"turn {i}", SCHEMA, "m") for i in range(3)]
    results = asyncio.run(call_many(provider, jobs, parallel=False))
    assert [r.parsed["think"] for r in results] == ["turn 0", "turn 1", "turn 2"]


def test_player_env_drops_claude_session_vars(monkeypatch):
    from las.providers.claude_cli import player_env
    monkeypatch.setenv("CLAUDECODE", "1")
    monkeypatch.setenv("CLAUDE_EFFORT", "max")
    monkeypatch.setenv("CLAUDE_CODE_SESSION_ID", "x")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", "/tmp/cfg")
    monkeypatch.setenv("HOME_TEST_VAR", "kept")
    env = player_env()
    assert "CLAUDECODE" not in env and "CLAUDE_EFFORT" not in env and "CLAUDE_CODE_SESSION_ID" not in env
    assert env["CLAUDE_CONFIG_DIR"] == "/tmp/cfg" and env["HOME_TEST_VAR"] == "kept"
