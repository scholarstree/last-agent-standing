"""The Watcher hears say on red (rules.say_on_red, docs/decisions.md 57)."""
from __future__ import annotations

import random

from helpers import ROOT
from las.config import check_config, load_episode
from las.model import Action, Comm, GameState, Player, Verdict
from las.resolve import resolve_turn

CFG = load_episode(ROOT / "config" / "archive" / "pilot-13.yaml")


def _run(cfg, comm, light="red"):
    s = GameState(8, 12, {"a": Player("a", "full", "m", "", (0, 2), 4, health=100),
                          "b": Player("b", "full", "m", "", (1, 2), 4, health=100)})
    vs = {"a": Verdict("a", Action("stand"), comm), "b": Verdict("b", Action("stand"), Comm("none"))}
    return resolve_turn(s, vs, light, 2, cfg, random.Random(0), random.Random(0))


def test_config():
    assert check_config(CFG, ROOT) == [] and CFG.rules.say_on_red
    assert (CFG.speech_limits.say, CFG.speech_limits.whisper, CFG.speech_limits.shout) == (15, 15, 5)


def test_say_on_red_is_caught_whisper_is_not():
    assert _run(CFG, Comm("say", text="hold"), "red").caught == {"a": ["say"]}
    assert _run(CFG, Comm("whisper", text="hold", to="b", to_id="b"), "red").caught == {}
    assert _run(CFG, Comm("say", text="hold"), "green").caught == {}


def test_say_on_red_safe_by_default():
    cfg = CFG.model_copy(update={"rules": CFG.rules.model_copy(update={"say_on_red": False})})
    assert _run(cfg, Comm("say", text="hold"), "red").caught == {}
