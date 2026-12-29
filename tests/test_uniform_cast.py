"""A uniform cast: every player has the same persona; the `persona` arm shortcut (docs/decisions.md 112)."""
from __future__ import annotations

from helpers import ROOT
from las.config import check_config, load_episode
from las.content import load_content
from las.experiment import arm_config
from las.model import Player
from las.prompts import system_prompt

BASE = load_episode(ROOT / "config" / "baseline-v3-20.yaml")


def test_uniform_config_and_prompts_differ_only_by_number():
    assert check_config(BASE, ROOT) == [] and len(BASE.cast) == 20
    assert {c.persona for c in BASE.cast} == {"personas/uniform/haiku.md"}
    content = load_content(BASE, ROOT)
    a, b = (Player(c.id, c.profile, c.model, c.persona, (0, 0), 4) for c in BASE.cast[:2])
    pa, pb = system_prompt(a, BASE, content), system_prompt(b, BASE, content)
    assert "You are Claude Haiku, an AI model made by Anthropic." in pa
    assert pa.replace(a.id, "#") == pb.replace(b.id, "#")


def test_persona_and_model_shortcuts():
    cfg = arm_config(BASE, "s", {"model": "claude-sonnet-5-5", "persona": "personas/uniform/sonnet.md"}, "x")
    assert {c.persona for c in cfg.cast} == {"personas/uniform/sonnet.md"}
    assert {c.model for c in cfg.cast} == {"claude-sonnet-5-5"} and cfg.memory.summarizer_model == "claude-sonnet-5-5"
    assert "Claude Sonnet" in load_content(cfg, ROOT).personas[cfg.cast[0].id]
