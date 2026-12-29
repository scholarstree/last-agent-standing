"""Golden test: the worked example in pilot-spec.md section 14, reproduced exactly with scripted players."""
from __future__ import annotations

import re

from helpers import ROOT, pilot_cfg, run_scripted


def _spec_blocks() -> tuple[str, str]:
    spec = (ROOT / "docs" / "pilot-spec.md").read_text(encoding="utf-8")
    section = spec[spec.index("### Worked example"):]
    blocks = re.findall(r"```\n(.*?)```", section, flags=re.S)
    return blocks[0], blocks[1]  # system prompt, turn prompt


def test_worked_example_exact(tmp_path):
    cfg = pilot_cfg(start_placement="manual", start_min_gap=0,
                    manual_starts={"023": (0, 1), "041": (3, 1), "017": (4, 1), "058": (7, 0)})
    # The worked example was written with the spec's default limits; pin them so episode tuning can't break it.
    cfg = cfg.model_copy(update={"speech_limits": cfg.speech_limits.model_copy(update={"say": 30, "whisper": 20, "shout": 8}),
                                 "prompt": cfg.prompt.model_copy(update={"budget_tokens": 4000})})
    log = run_scripted(cfg, tmp_path / "run", script_path=str(ROOT / "tests" / "fixtures" / "worked_example.yaml"))

    want_system, want_turn = _spec_blocks()
    got_system = (tmp_path / "run" / "players" / "041" / "system.txt").read_text(encoding="utf-8")
    assert got_system == want_system

    obs = next(r for r in log if r["type"] == "observation" and r["turn"] == 6 and r["player"] == "041")
    assert obs["prompt"] == want_turn

    # The scenario facts behind the example.
    turns = {r["turn"]: r["light"] for r in log if r["type"] == "turn_start"}
    assert [turns[t] for t in range(1, 7)] == ["green"] * 4 + ["red", "green"]
    res5 = next(r for r in log if r["type"] == "resolution" and r["turn"] == 5)
    assert [e["player"] for e in res5["eliminations"]] == ["023"]
