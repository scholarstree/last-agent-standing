"""A rough song tempo (docs/decisions.md 95)."""
from __future__ import annotations

import random

from las.light import rough_tempo


def _verse(planned, n, start=0):
    return [(planned, k) for k in range(n)]


def test_no_noise_changes_nothing_and_draws_nothing():
    v = [None, *_verse(3, 3), None, *_verse(5, 4)]
    r = random.Random(1)
    state = r.getstate()
    assert rough_tempo(v, r, 0.0, 5) == v
    assert r.getstate() != state  # one draw per verse even at 0, so streams stay aligned across settings


def test_rushed_and_held_verses_still_end_on_the_final_words():
    v = _verse(3, 3)
    for seed in range(200):
        out = rough_tempo(v, random.Random(seed), 1.0, 5)
        planned = out[0][0]
        assert planned in (2, 4)
        assert out[-1] == (planned, planned - 1)          # the warning turn sings the final words
        assert all(p == planned for p, _ in out)
        if planned == 4:
            assert [k for _, k in out] == [0, 1, 3]       # rushed: a phrase skipped
        else:
            assert [k for _, k in out] == [0, 0, 1]       # held: a phrase sung twice


def test_cut_verse_only_gets_longer():
    v = _verse(4, 3)  # planned 4, heard 3: cut by an unwarned red
    for seed in range(100):
        out = rough_tempo(v, random.Random(seed), 1.0, 5)
        assert out in (v, _verse(5, 3))
        assert out[-1][1] != out[-1][0] - 1               # its last heard words never sound like the end
