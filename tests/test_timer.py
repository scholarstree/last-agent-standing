"""Screen-only timer (announcements.timer: screen) and the pilot-02 config (docs/decisions.md 46)."""
from __future__ import annotations

import re

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode

CFG2 = load_episode(ROOT / "config" / "archive" / "pilot-02.yaml")


def _obs(log):
    return [r for r in log if r["type"] == "observation"]


def test_pilot02_passes_config_check():
    assert check_config(CFG2, ROOT) == []
    assert CFG2.announcements.timer == "screen" and CFG2.announcements.time_remaining_at == []


def test_sighted_read_turns_left_each_turn_blind_never(tmp_path):
    log = run_scripted(CFG2, tmp_path / "run", "stand")
    profiles = {c.id: c.profile for c in CFG2.cast}
    for r in _obs(log):
        timers = [e for e in r["events"] if e["kind"] == "timer"]
        if profiles[r["player"]] == "blind":
            assert timers == [] and "A screen shows" not in r["prompt"]
        else:
            n = CFG2.time_limit - r["turn"] + 1
            want = "A screen shows 1 turn remaining." if n == 1 else f"A screen shows {n} turns remaining."
            assert [e["text"] for e in timers] == [want]
            assert f"- {want}" in r["prompt"].split("NOW\n", 1)[1]


def test_no_loudspeaker_countdown(tmp_path):
    log = run_scripted(CFG2, tmp_path / "run", "stand")
    assert not any("remain." in r["prompt"] for r in _obs(log))


def test_timer_off_by_default(tmp_path):
    cfg = load_episode(ROOT / "config" / "archive" / "pilot-01.yaml")
    log = run_scripted(cfg, tmp_path / "run", "stand")
    assert not any(e["kind"] == "timer" for r in _obs(log) for e in r["events"])


def test_briefing_names_the_goal_only(tmp_path):
    run_scripted(CFG2, tmp_path / "run", "stand")
    system = (tmp_path / "run" / "players" / "041" / "system.txt").read_text()
    assert "cross the finish line" in system
    for leak in ("red", "green", "Watcher", "song", "freeze"):
        assert not re.search(rf"\b{leak}\b", system, re.I), leak
