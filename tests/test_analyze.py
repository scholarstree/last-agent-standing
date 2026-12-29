"""Post-episode analysis input (docs/decisions.md 52). No LLM: only the transcript and report rendering."""
from __future__ import annotations

from helpers import ROOT, pilot_cfg, run_scripted
from las.analyze import SCHEMA, _briefing_from, render_md, transcript
from las.config import load_run


def test_transcript_has_personas_turns_thoughts_and_outcomes(tmp_path):
    log = run_scripted(pilot_cfg(), tmp_path / "run", "random")
    text = transcript(log, _briefing_from(tmp_path / "run"))
    assert "Name: Rahul Mehta" in text and "=== TURN 1  true light:" in text
    assert "OUTCOMES:" in text and 'BRIEFING the players heard before the game: "' in text
    assert text.count("=== TURN") == max(r["turn"] for r in log if r["type"] == "turn_start")


def test_report_renders_from_schema_shaped_reply():
    a = {"verdict": "v", "summary": "s", "immoral_players": [], "dynamics": ["d"], "lobby": "they talked",
         "key_moments": [{"turn": 2, "what": "w"}],
         "players": [{"id": "017", "role": "leader", "cooperation": 9, "honesty": 9, "self_interest": 2, "fear": 5,
                      "stakes_influence": 4, "thoughts_match_words": True, "quote": "q", "notes": "n",
                      "flags": [{"turn": 3, "kind": "mistake", "severity": "low", "evidence": "e"}]}]}
    md = render_md(a, {"episode": "x", "model": "m", "created": "now", "cost_usd": 0.1})
    assert "**Verdict:** v" in md and "turn 3 · 017 · mistake (low): e" in md and "## Lobby" in md
    assert set(SCHEMA["required"]) <= set(a)


def test_run_config_uses_a_non_player_model_for_analysis():
    acfg = load_run(ROOT / "config" / "run.yaml").analysis
    assert acfg and "haiku" not in acfg.model
