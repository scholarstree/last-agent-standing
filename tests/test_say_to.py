"""A say addressed to someone, and whispers within whisper_range (docs/decisions.md 102)."""
from __future__ import annotations

import yaml

from helpers import ROOT, run_scripted
from las.config import load_episode
from las.experiment import arm_config

SPEC = yaml.safe_load((ROOT / "experiments" / "lobby-direct.yaml").read_text())
CFG = arm_config(load_episode(ROOT / "config" / "baseline-v2.yaml"), "d", SPEC["arms"]["lobby_direct"], "d")


def test_addressed_say_and_two_cell_whisper(tmp_path):
    cast = CFG.cast[:3]
    a, b, c = (m.id for m in cast)
    field = CFG.field.model_copy(update={"start_placement": "manual",
                                         "manual_starts": {a: (3, 0), b: (5, 0), c: (3, 1)}})
    cfg = CFG.model_copy(update={"cast": cast, "field": field, "pre_lobby": None})
    stand = {"feel": "f", "think": "t", "action": {"type": "stand"}, "comm": {"type": "none"}}
    script = {"default": stand, "turns": {1: {
        a: {**stand, "comm": {"type": "say", "to": b, "text": "hello there"}},
        c: {**stand, "comm": {"type": "whisper", "to": b, "text": "psst"}}}}}  # b is 2 cells from c
    path = tmp_path / "s.yaml"
    path.write_text(yaml.safe_dump(script), encoding="utf-8")
    log = run_scripted(cfg, tmp_path / "run", "script", str(path))
    obs = {(r["turn"], r["player"]): r["prompt"] for r in log if r["type"] == "observation"}
    assert f'{a} (near, W) to you: "hello there"' in obs[(2, b)]
    assert f'to {b}: "hello there"' in obs[(2, c)]
    assert f'You said to {b}: "hello there"' in obs[(2, a)]
    assert 'whispers to you: "psst"' in obs[(2, b)]


def test_baseline_v3_never_uses_voice_labels(tmp_path):
    from las.config import check_config
    cfg = load_episode(ROOT / "config" / "baseline-v3.yaml")
    assert check_config(cfg, ROOT) == [] and cfg.perception.name_speakers
    cfg = cfg.model_copy(update={"health": cfg.health.model_copy(update={"roster_file": None})})
    log = run_scripted(cfg, tmp_path / "run", "random")
    prompts = [r["prompt"] for r in log if r["type"] == "observation"]
    assert prompts and not any("Voice " in p for p in prompts)
    assert any(" shouts" in p for p in prompts)  # random players do shout, and every shout is named
