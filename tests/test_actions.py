"""No stamina, every action explained, bumps that say who (docs/decisions.md 74)."""
from __future__ import annotations

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode
from las.content import load_content
from las.model import Player
from las.prompts import system_prompt
from las.referee import referee
from las.model import GameState, Reply
from test_resolve import play, walk, world

CFG = load_episode(ROOT / "config" / "archive" / "pilot-27.yaml")


def _p(pos=(3, 0), stamina=0):
    c = CFG.cast[0]
    return Player(c.id, c.profile, c.model, c.persona, pos, stamina)


def test_config_checks():
    assert check_config(CFG, ROOT) == []
    bad = CFG.model_copy(update={"prompt": CFG.prompt.model_copy(update={"actions_file": None})})
    assert any("actions_file" in e for e in check_config(bad, ROOT))


def test_system_prompt_explains_every_action_and_never_says_stamina():
    text = system_prompt(_p(), CFG, load_content(CFG, ROOT))
    for snippet in ('{"type": "push", "target": "049", "dir": "N"}', '{"type": "run", "dir": "N", "cells": 3}',
                    '{"type": "whisper", "to": "041", "text": "..."}', "You stay where you are.",
                    "neither of them moves", "between rows 9 and 10", "Players who have crossed stay on the field"):
        assert snippet in text
    assert "stamina" not in text.lower()


def test_run_is_free_with_no_stamina():
    p = _p(stamina=0)
    st = GameState(CFG.field.width, CFG.field.height, {p.id: p})
    raw = {"feel": "f", "think": "t", "action": {"type": "run", "dir": "N", "cells": 3}, "comm": {"type": "none"}}
    v = referee(p, Reply(raw), st, CFG, {})
    assert v.action.type == "run" and v.run_cost == 0 and not v.rejections


def test_clash_is_recorded_only_with_bump_detail():
    state = world({"017": (3, 2), "023": (5, 2)})
    res = play(state, {"017": walk("NE"), "023": walk("NW")}, cfg=CFG)
    m = {x["player"]: x for x in res.moves}
    assert m["017"]["bumped"] and m["017"]["clash_with"] == ["023"] and tuple(m["017"]["clash_cell"]) == (4, 3)
    old = load_episode(ROOT / "config" / "archive" / "pilot-21.yaml")
    res = play(world({"017": (3, 2), "023": (5, 2)}), {"017": walk("NE"), "023": walk("NW")}, cfg=old)
    assert all("clash_with" not in x for x in res.moves)


def test_scripted_run_has_no_stamina_and_named_bumps(tmp_path):
    cfg = CFG.model_copy(update={"health": CFG.health.model_copy(update={"roster_file": None})})
    log = run_scripted(cfg, tmp_path / "run", "random")
    obs = [r["prompt"] for r in log if r["type"] == "observation"]
    assert obs and not any("Stamina:" in p for p in obs)
    assert all(r["stamina"] == {} for r in log if r["type"] == "resolution")
    moves = [m for r in log if r["type"] == "resolution" for m in r["moves"]]
    text = "\n".join(obs)
    if any(m.get("clash_with") for m in moves):
        assert "at the same time, so nobody moved." in text
    if any(m["bumped"] and m["blocked_by"] for m in moves):
        assert "but bumped into 0" in text
