"""The OpenRouter provider (docs/decisions.md 72), with the HTTP call faked."""
from __future__ import annotations

import asyncio
import json

from helpers import ROOT
from las.config import check_config, load_episode, load_run
from las.providers.openrouter import OpenRouterProvider

RUN = load_run(ROOT / "config" / "run-openrouter.yaml")
SCHEMA = {"type": "object", "properties": {"think": {"type": "string"}}, "required": ["think"]}


def _ok(content, cost=0.0012):
    return 200, json.dumps({"choices": [{"message": {"content": content}}],
                            "usage": {"prompt_tokens": 900, "completion_tokens": 60, "cost": cost}})


def _provider(replies):
    p = OpenRouterProvider(RUN, api_key="test")
    sent = []

    def post(body):
        sent.append(body)
        return replies.pop(0)
    p._post = post
    return p, sent


def test_request_has_no_tools_and_reasoning_off(tmp_path):
    sys_path = tmp_path / "s.txt"
    sys_path.write_text("SYSTEM", encoding="utf-8")
    p, sent = _provider([_ok('{"think": "x"}')])
    res = asyncio.run(p.call(sys_path, "TURN 1", SCHEMA, "openai/gpt-6-luna"))
    body = sent[0]
    assert "tools" not in body and body["reasoning"] == {"effort": "none"}
    assert body["messages"] == [{"role": "system", "content": "SYSTEM"}, {"role": "user", "content": "TURN 1"}]
    assert body["response_format"]["json_schema"]["schema"] == SCHEMA
    assert res.ok and res.parsed == {"think": "x"} and res.cost_usd == 0.0012
    assert res.usage["input_tokens"] == 900 and res.usage["output_tokens"] == 60


def test_fenced_json_and_bad_output(tmp_path):
    sys_path = tmp_path / "s.txt"
    sys_path.write_text("S", encoding="utf-8")
    p, _ = _provider([_ok('```json\n{"think": "y"}\n```'), _ok("not json")])
    assert asyncio.run(p.call(sys_path, "t", SCHEMA, "m")).parsed == {"think": "y"}
    bad = asyncio.run(p.call(sys_path, "t", SCHEMA, "m"))
    assert not bad.ok and bad.error == "bad_output"


def test_api_errors_retry_but_bad_requests_do_not(tmp_path):
    sys_path = tmp_path / "s.txt"
    sys_path.write_text("S", encoding="utf-8")
    p, sent = _provider([(502, "{}"), _ok('{"think": "z"}')])
    res = asyncio.run(p.call(sys_path, "t", SCHEMA, "m"))
    assert res.ok and len(sent) == 2
    p, sent = _provider([(400, '{"error": {"message": "bad"}}')] * 3)
    res = asyncio.run(p.call(sys_path, "t", SCHEMA, "m"))
    assert not res.ok and res.error == "api_error" and len(sent) == 1


def test_pilot_24_is_pilot_21_with_another_model():
    a, b = load_episode(ROOT / "config" / "archive" / "pilot-21.yaml"), load_episode(ROOT / "config" / "archive" / "pilot-24.yaml")
    assert check_config(b, ROOT) == [] and RUN.provider == "openrouter"
    assert {c.model for c in b.cast} == {"openai/gpt-6-luna"} and b.memory.summarizer_model == "openai/gpt-6-luna"
    assert b.seed == a.seed and b.health.roster_file is None
    assert [(c.id, c.persona, c.profile) for c in a.cast] == [(c.id, c.persona, c.profile) for c in b.cast]


def test_pilots_25_26_differ_from_24_only_in_model():
    base = load_episode(ROOT / "config" / "archive" / "pilot-24.yaml")
    for n, model in ((25, "google/gemini-3.5-flash-lite"), (26, "qwen/qwen3.8-27b")):
        cfg = load_episode(ROOT / "config" / "archive" / f"pilot-{n}.yaml")
        assert check_config(cfg, ROOT) == [] and {c.model for c in cfg.cast} == {model}
        assert cfg.memory.summarizer_model == model and cfg.seed == base.seed and cfg.health.roster_file is None
    assert load_run(ROOT / "config" / "run-openrouter-minimal.yaml").openrouter.reasoning == {"effort": "minimal"}


def test_local_server_needs_no_key_and_strips_the_prefix(tmp_path, monkeypatch):
    run = load_run(ROOT / "config" / "run-ollama.yaml")
    monkeypatch.delenv("OLLAMA_API_KEY", raising=False)
    p = OpenRouterProvider(run)
    assert p.name == "ollama" and not p.api_key
    sys_path = tmp_path / "s.txt"
    sys_path.write_text("S", encoding="utf-8")
    assert p.build_body(sys_path, "t", SCHEMA, "ollama/qwen3.5:4b")["model"] == "qwen3.5:4b"
    cfg = load_episode(ROOT / "config" / "archive" / "pilot-31.yaml")
    assert check_config(cfg, ROOT) == [] and {c.model for c in cfg.cast} == {"ollama/qwen3.5:4b"}
