"""The light schedule and cue draws (spec section 7), with the pilot config."""
from __future__ import annotations

from helpers import pilot_cfg

from las.light import build_schedule, draw_cues
from las.rng import make_rngs


def _build(cfg, seed=None):
    rngs = make_rngs(cfg.seed if seed is None else seed)
    sched = build_schedule(cfg.light, cfg.time_limit, rngs["light"])
    return sched, draw_cues(sched, cfg.light, rngs["cues"])


def test_pilot_schedule_opens_with_four_greens_then_red():
    sched, _ = _build(pilot_cfg())
    assert sched[:5] == ["green"] * 4 + ["red"]


def test_schedule_length_is_time_limit():
    cfg = pilot_cfg()
    for seed in range(40):
        sched, cues = _build(cfg, seed)
        assert len(sched) == cfg.time_limit
        assert len(cues) == cfg.time_limit
        assert set(sched) <= {"green", "red"}


def test_schedule_never_has_two_reds_with_red_length_one():
    cfg = pilot_cfg()
    for seed in range(40):
        sched, _ = _build(cfg, seed)
        assert "red" in sched
        assert not any(a == b == "red" for a, b in zip(sched, sched[1:]))


def test_green_runs_respect_phase_ranges():
    cfg = pilot_cfg()
    for seed in range(40):
        sched, _ = _build(cfg, seed)
        runs, start = [], 0
        for i, c in enumerate(sched):
            if c == "red":
                runs.append((start + 1, i - start))  # (first turn of the run, run length)
                start = i + 1
        for first, length in runs:
            phase = next(ph for ph in cfg.light.phases if ph.until_turn >= first)
            lo, hi = phase.green
            assert lo <= length <= hi, (seed, first, length)


def test_cues_precede_every_red_with_full_accuracy():
    cfg = pilot_cfg()
    assert cfg.light.cue_accuracy == 1.0
    for seed in range(40):
        sched, cues = _build(cfg, seed)
        for i, c in enumerate(sched):
            if c == "red" and i >= 1 and sched[i - 1] == "green":
                assert cues[i - 1].song and cues[i - 1].head, (seed, i + 1)


def test_no_cues_before_greens_without_false_alarms():
    cfg = pilot_cfg()
    assert cfg.light.false_alarm == 0.0
    for seed in range(40):
        sched, cues = _build(cfg, seed)
        for i, c in enumerate(sched):
            nxt_red = i + 1 < len(sched) and sched[i + 1] == "red"
            if not nxt_red:
                assert not cues[i].song and not cues[i].head, (seed, i + 1)


def test_cues_on_red_turns_are_off():
    cfg = pilot_cfg()
    for seed in range(20):
        sched, cues = _build(cfg, seed)
        for c, cue in zip(sched, cues):
            if c == "red":
                assert not cue.song and not cue.head


def test_last_turn_green_gets_no_cue_without_false_alarm():
    cfg = pilot_cfg()
    for seed in range(40):
        sched, cues = _build(cfg, seed)
        if sched[-1] == "green":
            assert not cues[-1].song and not cues[-1].head


def test_same_seed_same_schedule_and_cues():
    cfg = pilot_cfg()
    assert _build(cfg) == _build(cfg)
    assert _build(cfg, 123) == _build(cfg, 123)


def test_different_seeds_give_different_schedules():
    cfg = pilot_cfg()
    assert len({tuple(_build(cfg, s)[0]) for s in range(30)}) > 1


def test_opening_green_sets_the_first_run_and_has_no_false_alarm():
    cfg = pilot_cfg()
    light = cfg.light.model_copy(update={"opening_green": (3, 5), "false_alarm": 1.0, "cue_accuracy": 1.0})
    seen = set()
    for seed in range(60):
        rngs = make_rngs(seed)
        sched = build_schedule(light, cfg.time_limit, rngs["light"])
        cues = draw_cues(sched, light, rngs["cues"])
        g = sched.index("red")
        seen.add(g)
        assert 3 <= g <= 5
        # the song gives its cue only on the last green before the first red, never earlier in the opening
        assert [c.song for c in cues[:g]] == [False] * (g - 1) + [True]
    assert seen == {3, 4, 5}


def test_opening_green_off_leaves_the_schedule_unchanged():
    cfg = pilot_cfg()
    on = cfg.light.model_copy(update={"opening_green": None})
    for seed in range(20):
        a, b = make_rngs(seed), make_rngs(seed)
        sa = build_schedule(cfg.light, cfg.time_limit, a["light"])
        assert sa == build_schedule(on, cfg.time_limit, b["light"])
        assert draw_cues(sa, cfg.light, a["cues"]) == draw_cues(sa, on, b["cues"])
