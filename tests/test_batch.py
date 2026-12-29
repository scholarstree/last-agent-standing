"""Batch metrics over finished runs (docs/decisions.md 70)."""
from __future__ import annotations

from helpers import ROOT, run_scripted
from las.batch import metrics, render_md, summarise
from las.config import load_episode


def test_metrics_and_summary(tmp_path):
    cfg = load_episode(ROOT / "config" / "archive" / "pilot-21.yaml")
    rows = []
    for seed in (1, 2):
        c = cfg.model_copy(update={"seed": seed, "health": cfg.health.model_copy(update={"roster_file": None})})
        log = run_scripted(c, tmp_path / f"s{seed}", "random")
        m = metrics(log)
        end = next(r for r in log if r["type"] == "episode_end")
        assert m["seed"] == seed and m["players"] == len(cfg.cast)
        assert m["crossed"] == sum(o["status"] == "crossed" for o in end["outcomes"].values())
        assert m["crossed"] + m["eliminated_watcher"] + m["timed_out"] <= m["players"]
        rows.append(m)
    s = summarise(rows)
    assert s["crossed"]["n"] == 2 and s["crossed"]["min"] <= s["crossed"]["mean"] <= s["crossed"]["max"]
    assert "| crossed |" in render_md("pilot-21", rows, s)


def test_budget_stop_counts_players_past_the_line_and_aimed_actions():
    start = {"type": "episode_start", "seed": 1, "config": {"field": {"finish": "line", "line_after_row": 9}}}
    res = {"type": "resolution", "turn": 1, "start_positions": {"a": [0, 10], "b": [1, 5]},
           "positions_after": {"a": [0, 10], "b": [1, 6]}, "moves": [], "caught": {}}
    v = [{"type": "verdict", "turn": 1, "player": "a", "action": {"type": "swap"}, "comm": {"type": "say", "text": "ok?"}},
         {"type": "verdict", "turn": 1, "player": "b", "action": {"type": "slip_past"}, "comm": {"type": "none"}}]
    end = {"type": "episode_end", "outcomes": {"a": {"status": "on_field", "reason": None},
                                               "b": {"status": "on_field", "reason": None}},
           "totals": {"cost_usd": 0.0}}
    recs = [start, {"type": "turn_start", "turn": 1, "light": "red"}, *v, res, end]
    m = metrics(recs)
    assert m["crossed"] == 1 and m["aimed"] == 1 and m["passes"] == 1 and m["questions"] == 1
    assert m["speech_on_red"] == 0  # a was already past the line: the doll ignores it
