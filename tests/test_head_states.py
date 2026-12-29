"""The doll's head in three states, synced with the song (docs/decisions.md 65)."""
from __future__ import annotations

import random

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode
from las.light import build_schedule, draw_cues

CFG = load_episode(ROOT / "config" / "archive" / "pilot-18.yaml")


def test_synced_head_follows_song_and_keeps_song_draws():
    sched = build_schedule(CFG.light, CFG.time_limit, random.Random(1))
    synced = draw_cues(sched, CFG.light, random.Random(2))
    plain = draw_cues(sched, CFG.light.model_copy(update={"sync_cues": False}), random.Random(2))
    assert all(c.head == c.song for c in synced)
    assert [c.song for c in synced] == [c.song for c in plain]


def test_sideways_on_the_last_words(tmp_path):
    assert check_config(CFG, ROOT) == []
    cfg = CFG.model_copy(update={"health": CFG.health.model_copy(update={"roster_file": None})})
    log = run_scripted(cfg, tmp_path / "run", "random")
    obs = [r for r in log if r["type"] == "observation"]
    assert obs
    for r in obs:
        now = [e for e in r["events"] if e.get("cat") == "now" and e.get("kind") in ("song", "watcher")]
        sung = [e for e in now if e["kind"] == "song" and e.get("key") == "sung"]
        sideways = any(e["kind"] == "watcher" and e["key"] == "head_turning" for e in now)
        if sung:
            assert sideways == sung[0]["words"].endswith("!"), r["turn"]
    joined = "\n".join(r["prompt"] for r in obs)
    assert "The doll's head has turned sideways." in joined and "The doll's head faces the field." in joined
