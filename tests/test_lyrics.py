"""The song as sung words, one chunk per turn (docs/decisions.md 64)."""
from __future__ import annotations

import yaml

from helpers import ROOT, run_scripted
from las.config import load_episode
from las.light import Cue, song_verses

G, R = "green", "red"
ON, OFF = Cue(True, True), Cue(False, False)
CFG = load_episode(ROOT / "config" / "archive" / "pilot-17.yaml")


def test_warned_verse_is_as_long_as_its_turns():
    assert song_verses([G, G, R], [OFF, ON, OFF]) == [(2, 0), (2, 1), None]
    assert song_verses([G, R, G, G, G, R], [ON, OFF, OFF, OFF, ON, OFF]) == [(1, 0), None, (3, 0), (3, 1), (3, 2), None]


def test_unwarned_red_is_sung_and_cut():
    # the red turn still sings (the player can't tell it from green), then the verse is cut: planned one longer
    assert song_verses([G, G, R, G], [OFF, OFF, OFF, OFF]) == [(4, 0), (4, 1), (4, 2), (2, 0)]


def test_false_alarm_ends_a_verse_and_starts_another():
    assert song_verses([G, G, G, R], [ON, OFF, ON, OFF]) == [(1, 0), (2, 0), (2, 1), None]


def test_second_red_is_silent():
    assert song_verses([G, R, R, G], [ON, OFF, OFF, ON]) == [(1, 0), None, None, (1, 0)]


def test_last_turn_mid_verse_is_cut():
    assert song_verses([G, G], [OFF, OFF]) == [(3, 0), (3, 1)]


def test_every_lyric_chunks_right():
    lyrics = yaml.safe_load((ROOT / CFG.perception_wording_file).read_text())["lyrics"]
    for n, chunks in lyrics.items():
        assert len(chunks) == n
        assert chunks[-1].endswith("!") and all(c.endswith("…") for c in chunks[:-1])
        assert all(c.startswith("…") for c in chunks[1:])


def test_hearers_get_the_words_and_no_song_states(tmp_path):
    cfg = CFG.model_copy(update={"health": CFG.health.model_copy(update={"roster_file": None})})
    log = run_scripted(cfg, tmp_path / "run", "random")
    prompts = [r["prompt"] for r in log if r["type"] == "observation"]
    joined = "\n".join(prompts)
    assert 'Singing, from the ' in joined
    for gone in ("The song is playing.", "final bars", "The song begins", "The song starts again"):
        assert gone not in joined
