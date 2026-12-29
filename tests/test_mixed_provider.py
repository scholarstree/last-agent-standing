"""A mixed field: claude-* models via claude -p, the rest via OpenRouter, per-model reasoning (docs/decisions.md 113)."""
from __future__ import annotations

import asyncio

import yaml

from helpers import ROOT
from las.config import check_config, load_episode, load_run
from las.experiment import arm_config
from las.providers.mixed import MixedProvider
from las.providers.openrouter import OpenRouterProvider

RUN = load_run(ROOT / "config" / "run-mixed.yaml")


class Fake:
    def __init__(self, name):
        self.name, self.models = name, []

    async def call(self, sys_path, turn, schema, model):
        self.models.append(model)
        return self.name


def test_routing_by_model():
    c, o = Fake("claude_cli"), Fake("openrouter")
    m = MixedProvider(c, o)
    got = [asyncio.run(m.call(None, "t", {}, x)) for x in ("claude-haiku-5-5", "x-ai/grok-4.3", "claude-sonnet-5-5")]
    assert got == ["claude_cli", "openrouter", "claude_cli"]
    assert c.models == ["claude-haiku-5-5", "claude-sonnet-5-5"] and o.models == ["x-ai/grok-4.3"]


def test_reasoning_by_model_and_max_tokens(tmp_path):
    assert RUN.provider == "mixed"
    sys_path = tmp_path / "s.txt"
    sys_path.write_text("S", encoding="utf-8")
    p = OpenRouterProvider(RUN, api_key="test")
    assert p.build_body(sys_path, "t", {}, "google/gemini-3.5-flash-lite")["reasoning"] == {"effort": "minimal"}
    body = p.build_body(sys_path, "t", {}, "x-ai/grok-4.3")
    assert body["reasoning"] == {"effort": "none"} and body["max_tokens"] == 2000


def test_mixed_experiment_deals_four_of_each():
    spec = yaml.safe_load((ROOT / "experiments" / "mixed-20.yaml").read_text())
    cfg = arm_config(load_episode(ROOT / "config" / "baseline-v3-20.yaml"), "m", spec["arms"]["mixed"], "x")
    assert check_config(cfg, ROOT) == []
    by = {}
    for c in cfg.cast:
        by.setdefault(c.model, set()).add(c.persona)
    assert len(by) == 5 and all(len(v) == 1 for v in by.values())
    assert sorted(sum(c.model == m for c in cfg.cast) for m in by) == [4] * 5
