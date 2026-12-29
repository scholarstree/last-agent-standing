"""Hiding behind players: line of sight from the Watcher (rules.cover, docs/decisions.md 54)."""
from __future__ import annotations

import random

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode
from las.field import watcher_pos
from las.geometry import blocks_sight
from las.model import Action, Comm, GameState, Player, Verdict
from las.resolve import resolve_turn

CFG = load_episode(ROOT / "config" / "archive" / "pilot-10.yaml")
EYE = watcher_pos(CFG)  # (4, 12)


def _state(**pos):
    players = {pid: Player(pid, "full", "m", "", p, 4, health=100) for pid, p in pos.items()}
    return GameState(CFG.field.width, CFG.field.height, players)


def _v(pid, t="stand", comm="none", **kw):
    return Verdict(pid, Action(t, **kw), Comm(comm, text="hi" if comm in ("say", "shout") else None))


def _red(s, vs, cfg=CFG):
    return resolve_turn(s, vs, "red", 2, cfg, random.Random(0), random.Random(0))


def test_config_passes_with_16_players():
    assert check_config(CFG, ROOT) == [] and len(CFG.cast) == 16
    assert sum(c.profile == "blind" for c in CFG.cast) == 2 and sum(c.profile == "deaf" for c in CFG.cast) == 2


def test_blocks_sight_geometry():
    assert blocks_sight(EYE, (4, 0), (4, 5), 0.5)          # straight in front
    assert not blocks_sight(EYE, (4, 0), (5, 5), 0.5)      # one column over: clear
    assert not blocks_sight(EYE, (4, 5), (4, 0), 0.5)      # behind the target doesn't count
    assert not blocks_sight(EYE, (4, 5), (4, 5), 0.5)      # the target itself doesn't count
    assert blocks_sight(EYE, (0, 0), (2, 6), 0.5)          # on the diagonal from (4,12) to (0,0)
    assert blocks_sight((0, 0), (4, 0), (2, 0), 0.5) and not blocks_sight((0, 0), (4, 0), (2, 1), 0.5)
    assert not blocks_sight((0, 0), (2, 2), (1, 0), 0.5)   # 0.707 from the diagonal: clear at radius 0.5


def test_mover_hidden_behind_a_standing_player():
    s = _state(hider=(4, 2), shield=(4, 6))
    res = _red(s, {"hider": _v("hider", "walk", dir="N"), "shield": _v("shield")})
    assert res.caught == {} and res.hits == []
    assert res.covered == [{"player": "hider", "by": ["shield"], "why": ["moved"]}]
    assert s.players["hider"].pos == (4, 3) and s.players["hider"].status == "on_field"


def test_sight_uses_end_of_turn_cell():
    s = _state(hider=(3, 2), shield=(4, 6))
    res = _red(s, {"hider": _v("hider", "walk", dir="E"), "shield": _v("shield")})  # steps into the shadow
    assert res.covered and res.covered[0]["player"] == "hider"
    s = _state(hider=(4, 2), shield=(4, 6))
    res = _red(s, {"hider": _v("hider", "walk", dir="W"), "shield": _v("shield")})  # steps out of it
    assert res.caught == {"hider": ["moved"]} and not res.covered


def test_shield_itself_is_still_seen():
    s = _state(hider=(4, 2), shield=(4, 6))
    res = _red(s, {"hider": _v("hider", "walk", dir="N"), "shield": _v("shield", comm="shout")})
    assert res.caught == {"shield": ["shout"]} and [c["player"] for c in res.covered] == ["hider"]


def test_two_rule_breakers_in_a_column_the_front_one_shields_the_back_one():
    s = _state(back=(4, 1), front=(4, 7))
    res = _red(s, {"back": _v("back", "walk", dir="N"), "front": _v("front", "walk", dir="N")})
    assert list(res.caught) == ["front"] and res.covered[0] == {"player": "back", "by": ["front"], "why": ["moved"]}


def test_no_cover_without_config():
    cfg = CFG.model_copy(update={"rules": CFG.rules.model_copy(update={"cover": None})})
    s = _state(hider=(4, 2), shield=(4, 6))
    res = _red(s, {"hider": _v("hider", "walk", dir="N"), "shield": _v("shield")}, cfg)
    assert res.caught == {"hider": ["moved"]} and res.covered == []


def test_cover_chance_zero_never_hides():
    cfg = CFG.model_copy(update={"rules": CFG.rules.model_copy(update={"cover": CFG.rules.cover.model_copy(update={"chance": 0.0})})})
    s = _state(hider=(4, 2), shield=(4, 6))
    res = _red(s, {"hider": _v("hider", "walk", dir="N"), "shield": _v("shield")}, cfg)
    assert res.caught == {"hider": ["moved"]}


def test_full_16_player_game_runs_and_logs_cover(tmp_path):
    cfg = CFG.model_copy(update={"health": CFG.health.model_copy(update={"roster_file": None})})
    log = run_scripted(cfg, tmp_path / "run", "random")
    res = [r for r in log if r["type"] == "resolution"]
    assert any(r.get("covered") for r in res)
    for r in res:
        for c in r.get("covered", []):
            assert c["player"] not in r["caught"] and c["by"]
