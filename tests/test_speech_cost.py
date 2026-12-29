"""Talking costs stamina (speech_cost, docs/decisions.md 60)."""
from __future__ import annotations

import random

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode
from las.model import GameState, Player, Reply
from las.referee import referee, speech_stamina
from las.resolve import resolve_turn

CFG = load_episode(ROOT / "config" / "archive" / "pilot-15.yaml")


def _p(stamina=4):
    return Player("017", "full", "m", "", (3, 3), stamina, health=100)


def _verdict(p, action, comm):
    s = GameState(8, 12, {p.id: p})
    return s, referee(p, Reply(raw={"think": "", "action": action, "comm": comm}), s, CFG, {})


def _words(n):
    return " ".join(["word"] * n)


def test_cost_formula():
    say = CFG.speech_cost.say
    assert [speech_stamina(n, say) for n in (1, 10, 11, 20, 21, 40)] == [0, 0, 1, 1, 2, 3]
    shout = CFG.speech_cost.shout
    assert [speech_stamina(n, shout) for n in (3, 4, 6, 7, 9)] == [0, 1, 1, 2, 2]


def test_paid_after_the_turn_and_long_speech_not_cut():
    p = _p(4)
    s, v = _verdict(p, {"type": "stand"}, {"type": "say", "text": _words(25)})
    assert v.speech_cost == 2 and v.comm.text == _words(25) and v.comm.truncated_from is None
    resolve_turn(s, {p.id: v}, "green", 1, CFG, random.Random(0), random.Random(0))
    assert p.stamina == 3  # 4 - 2 + 1 for standing (capped at max)


def test_unaffordable_speech_is_cut_to_what_the_player_can_afford():
    p = _p(3)
    _, v = _verdict(p, {"type": "run", "dir": "N", "cells": 3}, {"type": "say", "text": _words(25)})
    assert v.run_cost == 2 and v.action.type == "run"
    assert v.comm.text == _words(20) and v.comm.truncated_from == 25 and v.comm.cut == "breath"
    assert v.speech_cost == 1 and v.rejections == []
    _, v = _verdict(_p(0), {"type": "stand"}, {"type": "say", "text": _words(17)})
    assert v.comm.text == _words(10) and v.speech_cost == 0 and v.comm.cut == "breath"


def test_speaker_history_shows_what_was_heard_and_that_it_was_cut():
    from las.content import load_content
    from las.perception import self_line
    w = load_content(CFG, ROOT).wording
    _, v = _verdict(_p(0), {"type": "stand"}, {"type": "say", "text": "one two three four five six seven eight nine ten eleven twelve"})
    line = self_line(v, w, False)
    assert line == ('You stood still. You said: "one two three four five six seven eight nine ten" '
                    "You ran out of breath; the rest of your words were not heard.")
    _, v = _verdict(_p(4), {"type": "stand"}, {"type": "say", "text": "short"})
    assert self_line(v, w, False) == 'You stood still. You said: "short"'


def test_pilot15_drops_over_the_stated_limit():
    _, v = _verdict(_p(4), {"type": "stand"}, {"type": "say", "text": _words(41)})
    assert v.comm.type == "none" and any("exceeds" in r["reason"] for r in v.rejections)


def test_pilot16_cuts_over_the_limit_and_says_so(tmp_path):
    cfg = load_episode(ROOT / "config" / "archive" / "pilot-16.yaml")
    assert check_config(cfg, ROOT) == []
    p = _p(4)
    s = GameState(8, 12, {p.id: p})
    v = referee(p, Reply(raw={"think": "", "action": {"type": "stand"}, "comm": {"type": "say", "text": _words(45)}}),
                s, cfg, {})
    assert v.comm.cut == "limit" and v.comm.text == _words(40) and v.speech_cost == 3
    cfg = cfg.model_copy(update={"health": cfg.health.model_copy(update={"roster_file": None})})
    run_scripted(cfg, tmp_path / "run", "stand")
    system = (tmp_path / "run" / "players" / "017" / "system.txt").read_text()
    assert ("If you don't have the stamina for all your words, only the words you can afford are heard; "
            "the rest is cut off.") in system


def test_system_prompt_states_the_costs(tmp_path):
    assert check_config(CFG, ROOT) == []
    cfg = CFG.model_copy(update={"health": CFG.health.model_copy(update={"roster_file": None})})
    run_scripted(cfg, tmp_path / "run", "stand")
    system = (tmp_path / "run" / "players" / "017" / "system.txt").read_text()
    assert ("- say: up to 40 words, heard within 3 cells (the first 10 words are free; "
            "every 10 words after that cost 1 stamina)") in system
    assert "- shout: up to 9 words, heard far away (the first 3 words are free; every 3 words after that cost 1 stamina)" in system
