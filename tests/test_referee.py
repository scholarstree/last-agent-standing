"""Tests for the Referee (spec sections 8 and 9)."""
from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path

import pytest

from las.config import load_episode
from las.model import Action, Comm, GameState, Player, Reply
from las.referee import referee, resolve_target

CFG = load_episode(Path(__file__).resolve().parents[1] / "config" / "archive" / "pilot-01.yaml")


def make_players() -> dict[str, Player]:
    # A (017, full) at (3,3). B (023, full) is adjacent E. C (041, blind) is adjacent NW of... (3,4) is N of A.
    # D (058, mute) at (5,3): distance 2 from A, visible to A but not whisperable.
    # E (099, full) at (3,8): distance 5 from A, not visible.
    return {
        "017": Player("017", "full", "claude-haiku-5-5", "p.md", (3, 3), 4),
        "023": Player("023", "full", "claude-haiku-5-5", "p.md", (4, 3), 4),
        "041": Player("041", "blind", "claude-haiku-5-5", "p.md", (3, 4), 4),
        "058": Player("058", "mute", "claude-haiku-5-5", "p.md", (5, 3), 4),
        "099": Player("099", "full", "claude-haiku-5-5", "p.md", (3, 8), 4),
    }


@pytest.fixture
def state() -> GameState:
    return GameState(width=8, height=10, players=make_players())


def judge(sender_id: str, state: GameState, action=None, comm=None, think="t",
          voice_tags=None, stamina=None, cfg=None):
    players = state.players
    sender = players[sender_id]
    if stamina is not None:
        sender = replace(sender, stamina=stamina)
        players = dict(players)
        players[sender_id] = sender
        state = GameState(width=state.width, height=state.height, players=players)
    raw: dict = {"think": think}
    raw["action"] = action if action is not None else {"type": "stand"}
    raw["comm"] = comm if comm is not None else {"type": "none"}
    return referee(sender, Reply(raw=raw), state, cfg or CFG, voice_tags or {})


def reasons(v):
    return [(r["level"], r["reason"]) for r in v.rejections]


# ---- basics -------------------------------------------------------------

def test_valid_walk(state):
    v = judge("017", state, action={"type": "walk", "dir": "N"})
    assert v.action == Action("walk", dir="N")
    assert v.comm == Comm("none")
    assert v.rejections == []
    assert v.run_cost == 0
    assert v.submitted_action == {"type": "walk", "dir": "N"}
    assert v.think == "t"


def test_invalid_json_gives_stand_and_none(state):
    v = referee(state.players["017"], Reply(raw=None, error="invalid_json"), state, CFG, {})
    assert v.action == Action("stand")
    assert v.comm == Comm("none")
    assert v.rejections and v.rejections[0]["level"] == "reply"
    assert v.submitted_action is None and v.submitted_comm is None and v.think is None


def test_timeout_gives_stand(state):
    v = referee(state.players["017"], Reply(raw=None, error="timeout"), state, CFG, {})
    assert v.action == Action("stand")
    assert v.comm == Comm("none")
    assert reasons(v)[0][0] == "reply"


def test_missing_think_is_reply_level(state):
    raw = {"action": {"type": "walk", "dir": "N"}, "comm": {"type": "none"}}
    v = referee(state.players["017"], Reply(raw=raw), state, CFG, {})
    assert v.action == Action("stand")
    assert v.comm == Comm("none")
    assert [r["level"] for r in v.rejections] == ["reply"]
    assert v.think is None
    assert v.submitted_action == {"type": "walk", "dir": "N"}


def test_cells_as_bool_is_reply_level(state):
    v = judge("017", state, action={"type": "run", "dir": "E", "cells": True})
    assert v.action == Action("stand")
    assert [r["level"] for r in v.rejections] == ["reply"]


# ---- action level -------------------------------------------------------

def test_run_cells_4_rejected(state):
    v = judge("017", state, action={"type": "run", "dir": "E", "cells": 4})
    assert v.action == Action("stand")
    assert v.run_cost == 0
    assert reasons(v) == [("action", "run cells 4 outside 2..3")]


def test_run_not_enough_stamina_rejected_but_comm_kept(state):
    v = judge("017", state, stamina=1,
              action={"type": "run", "dir": "E", "cells": 3},
              comm={"type": "say", "text": "go go"})
    assert v.action == Action("stand")
    assert v.run_cost == 0
    assert ("action", "not enough stamina") in reasons(v)
    assert v.comm == Comm("say", text="go go")


def test_accepted_run_cost(state):
    v = judge("017", state, action={"type": "run", "dir": "E", "cells": 3})
    assert v.action == Action("run", dir="E", cells=3)
    assert v.run_cost == 2
    assert v.rejections == []


def test_walk_missing_dir_rejected(state):
    v = judge("017", state, action={"type": "walk"})
    assert v.action == Action("stand")
    assert reasons(v) == [("action", "walk needs dir")]


def test_push_adjacent_by_number_accepted(state):
    v = judge("017", state, action={"type": "push", "dir": "E", "target": "023"})
    assert v.action.type == "push"
    assert v.action.target_id == "023"
    assert v.action.dir == "E"
    assert v.rejections == []


def test_push_by_direction_string_accepted(state):
    v = judge("017", state, action={"type": "push", "dir": "E", "target": "E"})
    assert v.action.type == "push"
    assert v.action.target_id == "023"


def test_push_at_distance_two_rejected(state):
    v = judge("017", state, action={"type": "push", "dir": "E", "target": "058"})
    assert v.action == Action("stand")
    assert ("action", "push target not adjacent") in reasons(v)


def test_blind_sender_cannot_push_by_hidden_number(state):
    # 041 is blind; 023 is adjacent (SE of 041) but not visible to it by number.
    v = judge("041", state, action={"type": "push", "dir": "SE", "target": "023"})
    assert v.action == Action("stand")
    assert ("action", "push target cannot be resolved") in reasons(v)


def test_blind_sender_pushes_via_voice_tag(state):
    v = judge("041", state, action={"type": "push", "dir": "SE", "target": "Voice A"},
              voice_tags={"Voice A": "023"})
    assert v.action.type == "push"
    assert v.action.target_id == "023"
    assert v.rejections == []


# ---- communication level -----------------------------------------------

def test_mute_say_rejected_but_action_kept(state):
    v = judge("058", state, action={"type": "walk", "dir": "S"},
              comm={"type": "say", "text": "hello"})
    assert v.action == Action("walk", dir="S")
    assert v.comm == Comm("none")
    assert v.rejections == [{"level": "comm", "reason": "say not allowed for profile mute"}]


def test_too_many_words_dropped_not_truncated(state):
    text = " ".join(["word"] * (CFG.speech_limits.say + 1))
    v = judge("017", state, action={"type": "walk", "dir": "N"},
              comm={"type": "say", "text": text}, cfg=CFG.model_copy(update={"speech_overflow": "drop"}))
    assert v.action == Action("walk", dir="N")
    assert v.comm == Comm("none")
    assert [r["level"] for r in v.rejections] == ["comm"]
    assert v.submitted_comm == {"type": "say", "text": text}


def test_say_at_limit_accepted_unchanged(state):
    text = " ".join(["word"] * CFG.speech_limits.say)
    v = judge("017", state, comm={"type": "say", "text": text})
    assert v.comm == Comm("say", text=text)


def test_empty_text_dropped(state):
    v = judge("017", state, action={"type": "walk", "dir": "N"},
              comm={"type": "say", "text": "   "})
    assert v.action == Action("walk", dir="N")
    assert v.comm == Comm("none")
    assert v.rejections and v.rejections[0]["level"] == "comm"


def test_whisper_out_of_range_dropped(state):
    # 058 is two cells away from 017: visible, but whisper_range is 1.
    v = judge("017", state, comm={"type": "whisper", "text": "psst", "to": "058"})
    assert v.comm == Comm("none")
    assert ("comm", "whisper target out of range") in reasons(v)


def test_whisper_by_voice_tag_adjacent_ok(state):
    v = judge("017", state, comm={"type": "whisper", "text": "psst", "to": "Voice A"},
              voice_tags={"Voice A": "023"})
    assert v.comm == Comm("whisper", text="psst", to="Voice A", to_id="023")
    assert v.rejections == []


def test_gesture_point_without_dir_dropped(state):
    v = judge("017", state, comm={"type": "gesture", "kind": "point"})
    assert v.comm == Comm("none")
    assert [r["level"] for r in v.rejections] == ["comm"]


def test_gesture_point_at_unresolvable_dropped(state):
    v = judge("017", state, comm={"type": "gesture", "kind": "point_at", "target": "099"})
    assert v.comm == Comm("none")
    assert [r["level"] for r in v.rejections] == ["comm"]


def test_gesture_nod_without_target_ok(state):
    v = judge("017", state, comm={"type": "gesture", "kind": "nod"})
    assert v.comm == Comm("gesture", kind="nod")
    assert v.rejections == []


def test_gesture_nod_toward_unknown_target_dropped(state):
    v = judge("017", state, comm={"type": "gesture", "kind": "nod", "target": "999"})
    assert v.comm == Comm("none")
    assert [r["level"] for r in v.rejections] == ["comm"]


def test_gesture_point_accepted_keeps_dir(state):
    v = judge("017", state, comm={"type": "gesture", "kind": "point", "dir": "NE"})
    assert v.comm == Comm("gesture", kind="point", dir="NE")


def test_comm_none_ok(state):
    v = judge("017", state, action={"type": "walk", "dir": "W"}, comm={"type": "none"})
    assert v.comm == Comm("none")
    assert v.rejections == []


# ---- resolve_target -----------------------------------------------------

def test_number_beyond_sight_range_is_none(state):
    assert resolve_target(state.players["017"], "099", state, CFG, {}) is None


def test_number_within_sight_range_resolves(state):
    assert resolve_target(state.players["017"], "058", state, CFG, {}) == "058"


def test_voice_tag_lowercase_works(state):
    got = resolve_target(state.players["017"], "voice a", state, CFG, {"Voice A": "023"})
    assert got == "023"


def test_voice_tag_whitespace_and_case_trimmed(state):
    got = resolve_target(state.players["017"], "  VOICE  a ", state, CFG, {"Voice A": "023"})
    assert got == "023"


def test_direction_resolves_to_adjacent_occupant(state):
    assert resolve_target(state.players["017"], "e", state, CFG, {}) == "023"


def test_unknown_string_is_none(state):
    assert resolve_target(state.players["017"], "banana", state, CFG, {}) is None


# ---- extra edge cases ---------------------------------------------------

def test_run_exact_stamina_accepted(state):
    v = judge("017", state, stamina=2, action={"type": "run", "dir": "E", "cells": 3})
    assert v.action == Action("run", dir="E", cells=3)
    assert v.run_cost == 2


def test_run_cells_1_and_0_rejected(state):
    for n in (1, 0, -2):
        v = judge("017", state, action={"type": "run", "dir": "E", "cells": n})
        assert v.action == Action("stand") and v.run_cost == 0
        assert reasons(v)[0][0] == "action"


def test_run_missing_dir_and_cells(state):
    v = judge("017", state, action={"type": "run"})
    assert v.action == Action("stand")
    assert reasons(v) == [("action", "run needs dir"), ("action", "run needs cells")]


def test_push_missing_dir_rejected(state):
    v = judge("017", state, action={"type": "push", "target": "023"})
    assert v.action == Action("stand")
    assert reasons(v) == [("action", "push needs dir")]


def test_push_missing_target_rejected(state):
    v = judge("017", state, action={"type": "push", "dir": "E"})
    assert v.action == Action("stand")
    assert reasons(v) == [("action", "push needs target")]


def test_push_self_rejected(state):
    v = judge("017", state, action={"type": "push", "dir": "E", "target": "017"})
    assert v.action == Action("stand")
    assert ("action", "push target cannot be resolved") in reasons(v)


def test_push_target_off_field_rejected(state):
    state.players["023"].status = "crossed"
    v = judge("017", state, action={"type": "push", "dir": "E", "target": "023"})
    assert v.action == Action("stand")
    state.players["023"].status = "eliminated"
    v = judge("017", state, action={"type": "push", "dir": "E", "target": "E"})
    assert v.action == Action("stand")


def test_push_rejected_keeps_comm(state):
    v = judge("017", state, action={"type": "push", "dir": "E", "target": "099"},
              comm={"type": "say", "text": "hey"})
    assert v.action == Action("stand")
    assert v.comm == Comm("say", text="hey")
    assert [r["level"] for r in v.rejections] == ["action"]


def test_action_and_comm_both_rejected(state):
    v = judge("058", state, action={"type": "walk"}, comm={"type": "shout", "text": "x"})
    assert v.action == Action("stand") and v.comm == Comm("none")
    assert [r["level"] for r in v.rejections] == ["action", "comm"]


def test_bad_enum_is_reply_level(state):
    for action in ({"type": "fly"}, {"type": "walk", "dir": "UP"}, {"type": ["walk"]}):
        v = judge("017", state, action=action)
        assert [r["level"] for r in v.rejections] == ["reply"], action
        assert v.action == Action("stand") and v.comm == Comm("none")


def test_float_cells_is_reply_level(state):
    v = judge("017", state, action={"type": "run", "dir": "E", "cells": 2.0})
    assert [r["level"] for r in v.rejections] == ["reply"]


def test_reply_failure_drops_valid_comm(state):
    raw = {"think": "t", "action": {"type": "fly"}, "comm": {"type": "say", "text": "hi"}}
    v = referee(state.players["017"], Reply(raw=raw), state, CFG, {})
    assert v.comm == Comm("none")
    assert v.submitted_comm == {"type": "say", "text": "hi"}


def test_missing_comm_is_reply_level(state):
    raw = {"think": "t", "action": {"type": "walk", "dir": "N"}}
    v = referee(state.players["017"], Reply(raw=raw), state, CFG, {})
    assert v.action == Action("stand")
    assert [r["level"] for r in v.rejections] == ["reply"]
    assert v.submitted_comm is None


def test_non_dict_reply_is_reply_level(state):
    v = referee(state.players["017"], Reply(raw=None), state, CFG, {})
    assert [r["level"] for r in v.rejections] == ["reply"]


def test_mute_gesture_allowed_and_shout_whisper_rejected(state):
    v = judge("058", state, comm={"type": "gesture", "kind": "shrug"})
    assert v.comm == Comm("gesture", kind="shrug")
    for kind in ("whisper", "shout"):
        v = judge("058", state, comm={"type": kind, "text": "x", "to": "E"})
        assert v.comm == Comm("none")
        assert ("comm", f"{kind} not allowed for profile mute") in reasons(v)


def test_blind_may_speak_and_gesture(state):
    v = judge("041", state, comm={"type": "shout", "text": "help"})
    assert v.comm == Comm("shout", text="help")
    v = judge("041", state, comm={"type": "gesture", "kind": "wave_arms"})
    assert v.comm.kind == "wave_arms"


def test_shout_and_whisper_word_limits(state):
    lim = CFG.speech_limits
    drop = CFG.model_copy(update={"speech_overflow": "drop"})
    v = judge("017", state, comm={"type": "shout", "text": " ".join(["w"] * (lim.shout + 1))}, cfg=drop)
    assert v.comm == Comm("none")
    v = judge("017", state, comm={"type": "whisper", "to": "023",
                                  "text": " ".join(["w"] * (lim.whisper + 1))}, cfg=drop)
    assert v.comm == Comm("none")
    v = judge("017", state, comm={"type": "whisper", "to": "023",
                                  "text": " ".join(["w"] * lim.whisper)})
    assert v.comm.type == "whisper" and v.comm.to_id == "023"


def test_text_not_modified(state):
    text = "  spaced   out\ttext \n"
    v = judge("017", state, comm={"type": "say", "text": text})
    assert v.comm.text == text


def test_whisper_missing_to_or_text(state):
    v = judge("017", state, comm={"type": "whisper", "text": "psst"})
    assert ("comm", "whisper needs to") in reasons(v)
    v = judge("017", state, comm={"type": "whisper", "to": "023"})
    assert ("comm", "text empty") in reasons(v) and v.comm == Comm("none")


def test_whisper_to_self_or_unseen_rejected(state):
    for to in ("017", "099", "nobody"):
        v = judge("017", state, comm={"type": "whisper", "text": "x", "to": to})
        assert v.comm == Comm("none"), to


def test_whisper_blind_by_direction_ok(state):
    # 041 (blind, at (3,4)) whispers to the SE neighbour 023 at (4,3).
    v = judge("041", state, comm={"type": "whisper", "text": "x", "to": "se"})
    assert v.comm.to_id == "023"


def test_gesture_missing_kind_dropped(state):
    v = judge("017", state, comm={"type": "gesture"})
    assert v.comm == Comm("none") and reasons(v) == [("comm", "gesture needs kind")]


def test_gesture_point_at_by_number_and_missing_target(state):
    v = judge("017", state, comm={"type": "gesture", "kind": "point_at", "target": "058"})
    assert v.comm == Comm("gesture", kind="point_at", target="058", target_id="058")
    v = judge("017", state, comm={"type": "gesture", "kind": "point_at"})
    assert v.comm == Comm("none")


def test_gesture_optional_target_resolved(state):
    v = judge("017", state, comm={"type": "gesture", "kind": "beckon", "target": "023"})
    assert v.comm == Comm("gesture", kind="beckon", target="023", target_id="023")


def test_gesture_none_kinds_ignore_target(state):
    v = judge("017", state, comm={"type": "gesture", "kind": "shrug", "target": "999"})
    assert v.comm == Comm("gesture", kind="shrug")


def test_gestures_table_matches_spec():
    from las.referee import GESTURES, REPLY_SCHEMA
    kinds = REPLY_SCHEMA["properties"]["comm"]["properties"]["kind"]["enum"]
    assert list(GESTURES) == kinds
    assert {k for k, v in GESTURES.items() if v == "none"} == {
        "wave_arms", "shrug", "touch_eyes", "touch_ears"}
    assert GESTURES["point"] == "required_dir" and GESTURES["point_at"] == "required_player"


def test_submitted_dicts_are_raw(state):
    action = {"type": "walk", "dir": "N", "extra": 1}
    comm = {"type": "say", "text": "hi", "junk": True}
    v = judge("017", state, action=action, comm=comm)
    assert v.submitted_action == action and v.submitted_comm == comm
    json.dumps(v.to_dict())


# ---- resolve_target extras ---------------------------------------------

def test_blind_sender_cannot_resolve_number(state):
    assert resolve_target(state.players["041"], "023", state, CFG, {}) is None


def test_number_self_and_off_field_none(state):
    p = state.players["017"]
    assert resolve_target(p, "017", state, CFG, {}) is None
    state.players["023"].status = "eliminated"
    assert resolve_target(p, "023", state, CFG, {}) is None
    assert resolve_target(p, "E", state, CFG, {}) is None


def test_number_wins_over_voice_tag_and_direction_empty(state):
    p = state.players["017"]
    assert resolve_target(p, "W", state, CFG, {}) is None  # nobody west
    assert resolve_target(p, "Voice B", state, CFG, {"Voice A": "023"}) is None


def test_voice_tag_unknown_or_off_field(state):
    p = state.players["017"]
    assert resolve_target(p, "Voice A", state, CFG, {"Voice A": "999"}) is None
    state.players["099"].status = "eliminated"
    assert resolve_target(p, "Voice A", state, CFG, {"Voice A": "099"}) is None


def test_voice_tag_far_away_still_resolves(state):
    # Heard, not seen: the tag resolves at any distance (whisper/push add their own range checks).
    assert resolve_target(state.players["017"], "Voice A", state, CFG, {"Voice A": "099"}) == "099"


def test_non_string_target_is_none(state):
    assert resolve_target(state.players["017"], None, state, CFG, {}) is None  # type: ignore[arg-type]


# ---- speech_overflow: truncate ----

TRUNC = CFG.model_copy(update={"speech_overflow": "truncate"})


@pytest.mark.parametrize("kind", ["say", "shout", "whisper"])
def test_over_limit_speech_truncated_after_last_allowed_word(state, kind):
    limit = getattr(TRUNC.speech_limits, kind)
    words = [f"w{i}," for i in range(limit + 7)]
    text = "  ".join(words)  # odd spacing and punctuation are kept up to the cut
    comm = {"type": kind, "text": text}
    if kind == "whisper":
        comm["to"] = "023"
    v = judge("017", state, action={"type": "walk", "dir": "N"}, comm=comm, cfg=TRUNC)
    assert v.comm.type == kind
    assert v.comm.text == "  ".join(words[:limit])
    assert v.comm.truncated_from == limit + 7
    assert v.rejections == []
    assert v.submitted_comm["text"] == text  # the raw reply is kept as sent


def test_at_limit_not_marked_truncated(state):
    text = " ".join(["word"] * TRUNC.speech_limits.say)
    v = judge("017", state, comm={"type": "say", "text": text}, cfg=TRUNC)
    assert v.comm.text == text and v.comm.truncated_from is None


def test_truncate_words_helper():
    from las.referee import truncate_words
    assert truncate_words("a b c d", 2) == "a b"
    assert truncate_words(" a  b ", 5) == " a  b "
    assert truncate_words("one, two! three?", 2) == "one, two!"


def test_pilot_config_truncates_at_50():
    assert CFG.speech_overflow == "truncate"
    assert (CFG.speech_limits.say, CFG.speech_limits.whisper, CFG.speech_limits.shout) == (50, 50, 50)
