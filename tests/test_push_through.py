"""Push through: push, then step into the target's old cell in the same turn (docs/decisions.md 75)."""
from __future__ import annotations

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode
from las.content import load_content
from las.model import Action, GameState, Player, Reply
from las.prompts import system_prompt
from las.referee import REPLY_SCHEMA, referee, reply_schema
from test_resolve import play, pos, push, walk, world

CFG = load_episode(ROOT / "config" / "archive" / "pilot-28.yaml")
A, B, C = "017", "023", "041"


def through(target, d):
    return Action("push_through", dir=d, target=target, target_id=target)


def test_pusher_steps_into_the_freed_cell():
    s = world({A: (3, 2), B: (3, 3)})
    res = play(s, {A: through(B, "N")}, cfg=CFG)
    assert pos(s, B) == (3, 4) and pos(s, A) == (3, 3)
    m = next(x for x in res.moves if x["player"] == A)
    assert m["push_through"] and m["moved"] == 1 and m["dir"] == "N"


def test_sideways_push_steps_toward_the_target():
    s = world({A: (3, 2), B: (4, 3)})
    play(s, {A: through(B, "E")}, cfg=CFG)
    assert pos(s, B) == (5, 3) and pos(s, A) == (4, 3)


def test_blocked_push_means_no_step():
    s = world({A: (3, 2), B: (3, 3), C: (3, 4)})
    play(s, {A: through(B, "N"), C: push(B, "S")}, cfg=CFG)  # C is a fixed pusher: the chain is blocked
    assert pos(s, A) == (3, 2) and pos(s, B) == (3, 3)


def test_pusher_beats_a_walker_to_the_cell():
    s = world({A: (3, 2), B: (3, 3), C: (2, 3)})
    res = play(s, {A: through(B, "N"), C: walk("E")}, cfg=CFG)
    assert pos(s, A) == (3, 3) and pos(s, C) == (2, 3)
    m = next(x for x in res.moves if x["player"] == C)
    assert m["bumped"] and m["blocked_by"] == A


def test_two_pushers_after_one_cell_both_stay():
    s = world({A: (2, 2), C: (4, 2), B: (3, 3)})
    play(s, {A: through(B, "N"), C: through(B, "N")}, cfg=CFG)
    assert pos(s, B) == (3, 5) and pos(s, A) == (2, 2) and pos(s, C) == (4, 2)


def test_pusher_is_caught_on_red():
    s = world({A: (3, 2), B: (3, 3)})
    cfg = CFG.model_copy(update={"health": None, "rules": CFG.rules.model_copy(update={"cover": None})})  # B hides A
    res = play(s, {A: through(B, "N")}, light="red", cfg=cfg)
    assert "moved" in res.caught[A] and "push_attempt" in res.caught[A]


def test_referee_and_schema_only_allow_it_when_on():
    old = load_episode(ROOT / "config" / "archive" / "pilot-27.yaml")
    p = Player(A, "full", "m", "x", (3, 2), 4)
    q = Player(B, "full", "m", "x", (3, 3), 4)
    st = GameState(8, 12, {A: p, B: q})
    raw = {"feel": "f", "think": "t", "action": {"type": "push_through", "target": B, "dir": "N"},
           "comm": {"type": "none"}}
    assert referee(p, Reply(raw), st, CFG, {}).action.type == "push_through"
    assert referee(p, Reply(raw), st, old, {}).action.type == "stand"
    assert "push_through" in reply_schema(CFG)["properties"]["action"]["properties"]["type"]["enum"]
    assert "push_through" not in str(reply_schema(old)) and "push_through" not in str(REPLY_SCHEMA)


def test_prompt_and_scripted_run():
    assert check_config(CFG, ROOT) == []
    c = CFG.cast[0]
    text = system_prompt(Player(c.id, c.profile, c.model, c.persona, (0, 0), 4), CFG, load_content(CFG, ROOT))
    assert '{"type": "push_through", "target": "049", "dir": "N"}' in text and "stamina" not in text.lower()
