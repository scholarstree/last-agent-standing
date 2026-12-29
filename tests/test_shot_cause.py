"""Perceived shot causes (perception.shot_cause, docs/decisions.md 58)."""
from __future__ import annotations

import random

from helpers import ROOT
from las.config import check_config, load_episode
from las.content import load_content
from las.light import Cue
from las.model import Action, Comm, GameState, Player, Verdict
from las.perception import ObservationFilter
from las.resolve import resolve_turn

CFG = load_episode(ROOT / "config" / "archive" / "pilot-14.yaml")
CFG = CFG.model_copy(update={"health": CFG.health.model_copy(update={"kill_chance": 0.0, "damage": (10, 10)}),
                             "rules": CFG.rules.model_copy(update={"cover": None})})


def _turn(cfg, comms, pos):
    s = GameState(8, 12, {pid: Player(pid, "full", "m", "", p, 4, health=100) for pid, p in pos.items()})
    vs = {pid: Verdict(pid, Action("stand"), comms.get(pid, Comm("none"))) for pid in pos}
    start = {pid: s.players[pid].pos for pid in pos}
    active = list(s.players.values())
    res = resolve_turn(s, vs, "red", 2, cfg, random.Random(0), random.Random(0))
    f = ObservationFilter(cfg, load_content(cfg, ROOT), ["green", "red"] + ["green"] * 13,
                          [Cue(False, False)] * 15, list(range(8)))
    return res, f.post_events(2, active, start, dict(start), vs, res, [])


def _texts(events):
    return [e["text"] for e in events]


def test_config():
    assert check_config(load_episode(ROOT / "config" / "archive" / "pilot-14.yaml"), ROOT) == []


def test_sighted_observer_sees_speaker_shot_and_speaker_feels_it():
    res, post = _turn(CFG, {"017": Comm("say", text="freeze")}, {"017": (3, 2), "023": (4, 2)})
    assert res.hits and res.hits[0]["player"] == "017"
    assert "017 was speaking when the shot came." in _texts(post["023"])
    assert "You were speaking when the shot came." in _texts(post["017"])


def test_listener_out_of_sight_hears_the_words_cut_off():
    res, post = _turn(CFG, {"017": Comm("say", text="freeze")}, {"017": (3, 2), "023": (6, 2)})  # 3 away: heard, not seen
    lines = _texts(post["023"])
    assert any("Voice A" in t and "freeze" in t for t in lines)
    assert "Voice A's words were cut off by the gunshot." in lines
    assert not any("was speaking" in t for t in lines)


def test_far_observer_gets_no_cause():
    _, post = _turn(CFG, {"017": Comm("say", text="freeze")}, {"017": (0, 0), "023": (7, 8)})
    assert not any("shot came" in t or "cut off" in t for t in _texts(post["023"]))


def test_off_by_default():
    cfg = CFG.model_copy(update={"perception": CFG.perception.model_copy(update={"shot_cause": False})})
    _, post = _turn(cfg, {"017": Comm("say", text="freeze")}, {"017": (3, 2), "023": (4, 2)})
    assert not any("shot came" in t for t in _texts(post["023"]) + _texts(post["017"]))
