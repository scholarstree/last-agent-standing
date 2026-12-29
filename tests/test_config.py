"""Config loading and the pre-run config check (spec section 3)."""
from __future__ import annotations

import copy

import pytest
import yaml
from pydantic import ValidationError

from helpers import ROOT

from las.config import EpisodeConfig, check_config, load_episode, load_run

FIXTURES = ROOT / "tests" / "fixtures"


def _raw() -> dict:
    with open(ROOT / "config" / "archive" / "pilot-01.yaml", encoding="utf-8") as f:
        return yaml.safe_load(f)


def _errors(mutate) -> list[str]:
    d = copy.deepcopy(_raw())
    mutate(d)
    return check_config(EpisodeConfig.model_validate(d), ROOT)


def _has(errs: list[str], *needles: str) -> bool:
    return any(all(n.lower() in e.lower() for n in needles) for e in errs)


def test_pilot_config_passes():
    assert check_config(load_episode(ROOT / "config" / "archive" / "pilot-01.yaml"), ROOT) == []


def test_run_config_loads():
    load_run(ROOT / "config" / "run.yaml")


# ---- unknown keys ----

def test_unknown_top_level_key_rejected_from_file():
    with pytest.raises(ValidationError):
        load_episode(FIXTURES / "bad_unknown_key.yaml")


def test_unknown_nested_key_rejected_from_file():
    with pytest.raises(ValidationError):
        load_episode(FIXTURES / "bad_nested_unknown_key.yaml")


@pytest.mark.parametrize("section", ["light", "perception", "stamina", "movement", "rules", "speech_limits",
                                     "announcements", "referee", "prompt", "memory", "disclosure"])
def test_unknown_key_in_each_section_rejected(section):
    d = _raw()
    d[section]["bogus"] = 1
    with pytest.raises(ValidationError):
        EpisodeConfig.model_validate(d)


def test_unknown_key_in_cast_member_rejected():
    d = _raw()
    d["cast"][0]["bogus"] = 1
    with pytest.raises(ValidationError):
        EpisodeConfig.model_validate(d)


def test_unknown_key_in_run_config_rejected():
    with open(ROOT / "config" / "run.yaml", encoding="utf-8") as f:
        d = yaml.safe_load(f)
    d["bogus"] = 1
    from las.config import RunConfig
    with pytest.raises(ValidationError):
        RunConfig.model_validate(d)


# ---- one test per config-check rule ----

def test_start_zone_too_small_for_cast_with_gap():
    errs = _errors(lambda d: d["field"].update(start_min_gap=3))
    assert _has(errs, "start zone")


def test_start_zone_too_small_for_cast_with_tiny_zone():
    errs = _errors(lambda d: d["field"].update(width=3, start_zone_rows=1, start_min_gap=0))
    assert _has(errs, "start zone")


def test_time_limit_too_short_to_run_the_field():
    # decisions 87: the clock must allow running the whole way at movement.max_run cells a turn
    errs = _errors(lambda d: d.update(time_limit=1))
    assert _has(errs, "time_limit")


def test_time_limit_equal_to_height_is_fine():
    assert _errors(lambda d: d.update(time_limit=d["field"]["height"])) == []


@pytest.mark.parametrize("name", ["sight_range", "say_range", "whisper_range", "shout_range", "shout_exact_within"])
def test_negative_range_rejected(name):
    errs = _errors(lambda d: d["perception"].update({name: -1}))
    assert _has(errs, name)


@pytest.mark.parametrize("name", ["sight_range", "say_range", "whisper_range", "shout_range", "shout_exact_within"])
def test_range_larger_than_field_rejected(name):
    errs = _errors(lambda d: d["perception"].update({name: 11}))  # field is 8 x 10
    assert _has(errs, name)


def test_max_run_below_two():
    errs = _errors(lambda d: d["movement"].update(max_run=1))
    assert _has(errs, "max_run")


def test_missing_persona_file():
    def m(d):
        d["cast"][1]["persona"] = "personas/does-not-exist.md"
    errs = _errors(m)
    assert _has(errs, "persona", "023")


@pytest.mark.parametrize("key", ["briefing_file", "wording_file"])
def test_missing_announcement_content_file(key):
    errs = _errors(lambda d: d["announcements"].update({key: "content/nope.txt"}))
    assert _has(errs, "content file missing", "nope.txt")


@pytest.mark.parametrize("key", ["perception_wording_file", "falls_file", "engine_wording_file"])
def test_missing_content_file(key):
    errs = _errors(lambda d: d.update({key: "content/nope.txt"}))
    assert _has(errs, "content file missing", "nope.txt")


def test_missing_model_id_empty():
    errs = _errors(lambda d: d["cast"][2].update(model=""))
    assert _has(errs, "model", "041")


def test_unknown_model_id():
    errs = _errors(lambda d: d["cast"][2].update(model="not-a-model"))
    assert _has(errs, "model", "041")


def test_missing_summarizer_model():
    errs = _errors(lambda d: d["memory"].update(summarizer_model=""))
    assert _has(errs, "summarizer_model")


def test_missing_model_key_fails_validation():
    d = _raw()
    del d["cast"][0]["model"]
    with pytest.raises(ValidationError):
        EpisodeConfig.model_validate(d)


def test_phases_not_covering_turn_one():
    errs = _errors(lambda d: d["light"].update(phases=[{"until_turn": 0, "green": [2, 3]}]))
    assert _has(errs, "phases", "turn 1")


def test_phases_empty_not_covering_turn_one():
    errs = _errors(lambda d: d["light"].update(phases=[]))
    assert _has(errs, "phases", "turn 1")


def test_green_range_lo_greater_than_hi():
    errs = _errors(lambda d: d["light"].update(phases=[{"until_turn": 15, "green": [4, 2]}]))
    assert _has(errs, "green range")


@pytest.mark.parametrize("green", [[0, 3], [-1, 2]])
def test_green_range_lo_below_one(green):
    errs = _errors(lambda d: d["light"].update(phases=[{"until_turn": 15, "green": green}]))
    assert _has(errs, "green range")


def test_valid_edge_green_range_lo_one_passes():
    assert _errors(lambda d: d["light"].update(phases=[{"until_turn": 15, "green": [1, 1]}])) == []


def test_duplicate_cast_ids_rejected():
    def m(d):
        d["cast"][1]["id"] = d["cast"][0]["id"]
    assert _has(_errors(m), "unique")


def test_probability_out_of_range_rejected():
    errs = _errors(lambda d: d["light"].update(cue_accuracy=1.5))
    assert _has(errs, "cue_accuracy")


def test_several_problems_all_reported():
    def m(d):
        d["movement"]["max_run"] = 1
        d["time_limit"] = 3
        d["cast"][0]["persona"] = "personas/nope.md"
    errs = _errors(m)
    assert _has(errs, "max_run") and _has(errs, "time_limit") and _has(errs, "persona")
