"""Red-line finish mode (field.finish: line, docs/decisions.md 47)."""
from __future__ import annotations

import random

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode
from las.model import Action, Comm, GameState, Player, Verdict
from las.resolve import resolve_turn

CFG = load_episode(ROOT / "config" / "archive" / "pilot-04.yaml")
H, LINE = CFG.field.height, CFG.field.line_after_row


def _state(**pos):
    players = {pid: Player(pid, "full", "m", "", p, 4) for pid, p in pos.items()}
    return GameState(CFG.field.width, H, players)


def _v(pid, t="stand", **kw):
    return Verdict(pid, Action(t, **kw), Comm("none"))


def test_config_passes():
    assert check_config(CFG, ROOT) == []
    assert CFG.field.finish == "line" and LINE == 9 and H == 12


def test_walking_past_the_line_does_not_remove_the_player():
    s = _state(a=(3, LINE))
    res = resolve_turn(s, {"a": _v("a", "walk", dir="N")}, "green", 1, CFG, random.Random(0))
    assert s.players["a"].status == "on_field" and s.players["a"].pos == (3, LINE + 1)
    assert res.crossings == []


def test_far_end_is_a_wall():
    s = _state(a=(3, H - 1))
    res = resolve_turn(s, {"a": _v("a", "walk", dir="N")}, "green", 1, CFG, random.Random(0))
    assert s.players["a"].pos == (3, H - 1) and res.moves[0]["bumped"]


def test_watcher_ignores_players_who_start_past_the_line():
    s = _state(a=(3, LINE + 1), b=(5, LINE))
    vs = {"a": _v("a", "walk", dir="S"), "b": _v("b", "walk", dir="N")}
    res = resolve_turn(s, vs, "red", 2, CFG, random.Random(0))
    assert "a" not in res.caught            # started past the line, walked back: safe this turn
    assert res.caught.get("b") == ["moved"]  # started behind the line: caught crossing it on red
    assert s.players["a"].status == "on_field" and s.players["a"].pos == (3, LINE)


def test_time_limit_passes_players_past_the_line_and_eliminates_the_rest():
    s = _state(a=(1, LINE + 1), b=(3, LINE), c=(5, H - 1))
    res = resolve_turn(s, {k: _v(k) for k in "abc"}, "green", CFG.time_limit, CFG, random.Random(0))
    assert {k: s.players[k].status for k in "abc"} == {"a": "crossed", "b": "eliminated", "c": "crossed"}
    assert s.players["a"].outcome_reason == "passed_line"
    assert [e["player"] for e in res.eliminations] == ["b"]


def test_game_runs_to_the_timer_and_sighted_see_the_line(tmp_path):
    log = run_scripted(CFG, tmp_path / "run", "oracle")
    turns = [r["turn"] for r in log if r["type"] == "turn_start"]
    assert turns[-1] == CFG.time_limit      # oracle players reach the far wall and the game still runs on
    blind = {c.id for c in CFG.cast if c.profile == "blind"}
    line_text = f"A red line is painted across the ground between rows {LINE} and {LINE + 1}."
    for r in log:
        if r["type"] == "observation":
            assert (line_text in r["prompt"]) == (r["player"] not in blind)
    end = next(r for r in log if r["type"] == "episode_end")
    assert all(o["status"] == "crossed" for o in end["outcomes"].values())
    assert not any("has crossed" in r["prompt"] for r in log if r["type"] == "observation")


def test_edge_mode_unchanged():
    cfg = load_episode(ROOT / "config" / "archive" / "pilot-01.yaml")
    s = GameState(8, 10, {"a": Player("a", "full", "m", "", (3, 9), 4)})
    res = resolve_turn(s, {"a": _v("a", "walk", dir="N")}, "green", 1, cfg, random.Random(0))
    assert s.players["a"].status == "crossed" and res.crossings
