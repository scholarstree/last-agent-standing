"""Tests for turn resolution (spec section 10, docs/decisions.md items 1-12)."""
from __future__ import annotations

import random
from pathlib import Path
from typing import Optional

from las.config import load_episode
from las.model import Action, Comm, GameState, Player, Verdict
from las.resolve import resolve_turn

CFG = load_episode(Path(__file__).resolve().parents[1] / "config" / "archive" / "pilot-01.yaml")

A, B, C, D, E = "017", "023", "041", "058", "099"


def tweak(cfg=CFG, **sections):
    """tweak(rules={"max_ripple": 2}) -> a copy with nested fields replaced."""
    update = {}
    for name, value in sections.items():
        sub = getattr(cfg, name)
        update[name] = sub.model_copy(update=value) if isinstance(value, dict) else value
    return cfg.model_copy(update=update)


def world(positions: dict[str, tuple[int, int]], stamina: Optional[dict[str, int]] = None) -> GameState:
    stamina = stamina or {}
    players = {pid: Player(pid, "full", "m", "p.md", pos, stamina.get(pid, 4))
               for pid, pos in positions.items()}
    return GameState(width=8, height=10, players=players)


def stand():
    return Action("stand")


def walk(d):
    return Action("walk", dir=d)


def run(d, n):
    return Action("run", dir=d, cells=n)


def push(target, d):
    return Action("push", dir=d, target=target, target_id=target)


def play(state, actions: dict, light="green", turn=1, cfg=CFG, comms: Optional[dict] = None):
    comms = comms or {}
    verdicts = {}
    for pid in state.players:
        a = actions.get(pid, stand())
        cost = (a.cells - 1) * cfg.movement.run_cost_per_extra_cell if a.type == "run" else 0
        verdicts[pid] = Verdict(pid, a, comms.get(pid, Comm("none")), run_cost=cost)
    return resolve_turn(state, verdicts, light, turn, cfg, random.Random(0))


def pos(state, pid):
    return state.players[pid].pos


def push_rec(res, pusher):
    return next(p for p in res.pushes if p["pusher"] == pusher)


def move_rec(res, pid):
    return next(m for m in res.moves if m["player"] == pid)


# ---- pushes ---------------------------------------------------------------

def test_three_player_ripple_moves_all():
    s = world({A: (3, 3), B: (3, 4), C: (3, 5), D: (3, 6)})
    res = play(s, {A: push(B, "N")})
    assert (pos(s, A), pos(s, B), pos(s, C), pos(s, D)) == ((3, 3), (3, 5), (3, 6), (3, 7))
    p = push_rec(res, A)
    assert p["status"] == "applied" and p["cells_moved"] == 1 and p["chains"] == [[B, C, D]]
    assert res.displaced[D] == {"from": (3, 6), "to": (3, 7), "push_dir": "N", "by": [A]}


def test_four_player_ripple_blocked():
    s = world({A: (3, 3), B: (3, 4), C: (3, 5), D: (3, 6), E: (3, 7)})
    res = play(s, {A: push(B, "N")})
    assert push_rec(res, A)["status"] == "blocked"
    assert pos(s, B) == (3, 4) and pos(s, E) == (3, 7)
    assert res.displaced == {}


def test_push_into_wall_blocked():
    s = world({A: (1, 3), B: (0, 3)})
    res = play(s, {A: push(B, "W")})
    assert push_rec(res, A)["status"] == "blocked"
    assert pos(s, B) == (0, 3)


def test_pushed_player_loses_its_own_push():
    s = world({A: (3, 3), B: (4, 3), C: (5, 3)})
    res = play(s, {A: push(B, "N"), B: push(C, "E")})
    assert push_rec(res, B)["status"] == "cancelled"
    assert push_rec(res, A)["status"] == "applied"
    assert pos(s, B) == (4, 4) and pos(s, C) == (5, 3)


def test_mutual_push_cancels():
    s = world({A: (3, 3), B: (4, 3)})
    res = play(s, {A: push(B, "E"), B: push(A, "W")})
    assert [p["status"] for p in res.pushes] == ["cancelled", "cancelled"]
    assert pos(s, A) == (3, 3) and pos(s, B) == (4, 3)


def test_two_same_direction_pushes_move_two_cells():
    s = world({A: (3, 3), C: (2, 3), B: (3, 4)})
    res = play(s, {A: push(B, "N"), C: push(B, "N")})
    assert pos(s, B) == (3, 6)
    for pid in (A, C):
        p = push_rec(res, pid)
        assert p["status"] == "applied" and p["cells_moved"] == 2 and p["chains"] == [[B], [B]]
    assert res.displaced[B]["by"] == [A, C] and res.displaced[B]["from"] == (3, 4)


def test_mixed_direction_pushes_nobody_moves():
    s = world({A: (3, 3), C: (2, 4), B: (3, 4)})
    res = play(s, {A: push(B, "N"), C: push(B, "E")})
    assert [p["status"] for p in res.pushes] == ["conflict", "conflict"]
    assert pos(s, B) == (3, 4)


def test_pusher_pushing_target_into_itself_blocked():
    s = world({A: (3, 3), B: (3, 4)})
    res = play(s, {A: push(B, "S")})
    assert push_rec(res, A)["status"] == "blocked"
    assert pos(s, A) == (3, 3) and pos(s, B) == (3, 4)


def test_two_cell_push_partial_when_step_two_hits_wall():
    s = world({A: (5, 3), C: (5, 4), B: (6, 3)})
    res = play(s, {A: push(B, "E"), C: push(B, "E")})
    p = push_rec(res, A)
    assert p["status"] == "partial" and p["cells_moved"] == 1
    assert pos(s, B) == (7, 3)


def test_later_chain_blocked_by_player_displaced_earlier():
    s = world({A: (3, 3), B: (3, 4), C: (2, 5), D: (1, 5)})
    res = play(s, {A: push(B, "N"), D: push(C, "E")})
    assert pos(s, B) == (3, 5)
    assert push_rec(res, D)["status"] == "blocked"
    assert pos(s, C) == (2, 5)


def test_displaced_player_loses_its_walk():
    s = world({A: (3, 3), B: (3, 4)})
    res = play(s, {A: push(B, "N"), B: walk("E")})
    assert pos(s, B) == (3, 5)
    assert res.moves == []


# ---- moves ----------------------------------------------------------------

def test_same_cell_collision_both_bump():
    s = world({A: (2, 3), B: (4, 3)})
    res = play(s, {A: walk("E"), B: walk("W")})
    assert move_rec(res, A)["bumped"] and move_rec(res, B)["bumped"]
    assert pos(s, A) == (2, 3) and pos(s, B) == (4, 3)


def test_swap_both_bump():
    s = world({A: (2, 3), B: (3, 3)})
    res = play(s, {A: walk("E"), B: walk("W")})
    assert move_rec(res, A)["bumped"] and move_rec(res, B)["bumped"]
    assert move_rec(res, A)["blocked_by"] is None


def test_three_cycle_all_bump():
    s = world({A: (2, 3), B: (3, 3), C: (3, 4)})
    res = play(s, {A: walk("E"), B: walk("N"), C: walk("SW")})
    assert all(m["bumped"] and m["moved"] == 0 for m in res.moves)
    assert (pos(s, A), pos(s, B), pos(s, C)) == ((2, 3), (3, 3), (3, 4))


def test_following_into_a_vacated_cell_succeeds():
    s = world({A: (3, 3), B: (3, 4)})
    res = play(s, {A: walk("N"), B: walk("N")})
    assert pos(s, A) == (3, 4) and pos(s, B) == (3, 5)
    assert not move_rec(res, A)["bumped"]


def test_follower_of_a_bumping_mover_bumps():
    # B and D collide on (3,5); A was following B.
    s = world({A: (3, 3), B: (3, 4), D: (2, 5)})
    res = play(s, {A: walk("N"), B: walk("N"), D: walk("E")})
    assert all(m["bumped"] for m in res.moves)
    assert move_rec(res, A)["blocked_by"] == B
    assert pos(s, A) == (3, 3)


def test_run_cut_by_non_mover_stops_before_it():
    s = world({A: (3, 3), C: (3, 6)})
    res = play(s, {A: run("N", 3)})
    m = move_rec(res, A)
    assert m["moved"] == 2 and not m["bumped"] and m["to"] == (3, 5)
    assert pos(s, A) == (3, 5)


def test_crossing_paths_both_succeed():
    s = world({A: (2, 3), B: (4, 1)})
    play(s, {A: run("E", 3), B: run("N", 3)})
    assert pos(s, A) == (5, 3) and pos(s, B) == (4, 4)


def test_blocked_by_set_when_cut_to_zero_by_a_standing_player():
    s = world({A: (3, 3), C: (3, 4)})
    res = play(s, {A: run("N", 2)})
    m = move_rec(res, A)
    assert m["bumped"] and m["blocked_by"] == C and m["moved"] == 0


def test_diagonal_walk_into_corner_wall_bumps():
    s = world({A: (0, 0)})
    res = play(s, {A: walk("SW")})
    m = move_rec(res, A)
    assert m["bumped"] and m["blocked_by"] is None and pos(s, A) == (0, 0)


# ---- crossings -----------------------------------------------------------

def test_crossing_by_walking_from_last_row():
    s = world({A: (3, 9)})
    res = play(s, {A: walk("N")})
    assert s.players[A].status == "crossed" and s.players[A].outcome_turn == 1
    assert res.crossings == [{"player": A, "pos": (3, 10), "by": "move"}]
    assert A not in res.positions_after


def test_crossing_by_being_pushed_on_green():
    s = world({A: (3, 8), B: (3, 9)})
    res = play(s, {A: push(B, "N")})
    assert s.players[B].status == "crossed"
    assert res.crossings == [{"player": B, "pos": (3, 10), "by": "push"}]
    assert pos(s, A) == (3, 8)


def test_walking_across_on_red_is_caught_not_crossed():
    s = world({A: (3, 9)})
    res = play(s, {A: walk("N")}, light="red")
    assert res.caught == {A: ["moved"]}
    assert s.players[A].status == "eliminated" and s.players[A].outcome_reason == "watcher"
    assert res.crossings == []
    assert res.eliminations == [{"player": A, "reason": "watcher", "pos": (3, 10)}]


# ---- watcher ---------------------------------------------------------------

def test_zero_cell_move_on_red_not_caught():
    s = world({A: (0, 3), B: (3, 3), C: (3, 4)})
    res = play(s, {A: walk("W"), B: walk("N")}, light="red")
    assert res.caught == {}
    assert all(p.status == "on_field" for p in s.players.values())


def test_shout_and_gesture_caught_say_and_whisper_not():
    s = world({A: (0, 0), B: (2, 0), C: (4, 0), D: (6, 0)})
    comms = {A: Comm("shout", text="hi"), B: Comm("gesture", kind="shrug"),
             C: Comm("say", text="hi"), D: Comm("whisper", text="hi", to=C, to_id=C)}
    res = play(s, {}, light="red", comms=comms)
    assert res.caught == {A: ["shout"], B: ["gesture"]}
    assert {e["player"] for e in res.eliminations} == {A, B}


def test_cancelled_push_attempt_on_red_caught():
    s = world({A: (3, 3), B: (4, 3)})
    res = play(s, {A: push(B, "E"), B: push(A, "W")}, light="red")
    assert res.caught == {A: ["push_attempt"], B: ["push_attempt"]}


def test_push_on_red_false_push_attempt_not_caught():
    cfg = tweak(rules={"push_on_red": False})
    s = world({A: (1, 3), B: (0, 3)})
    res = play(s, {A: push(B, "W")}, light="red", cfg=cfg)
    assert res.caught == {}


def test_watcher_miss_one_saves_everyone():
    cfg = tweak(light={"watcher_miss": 1.0})
    s = world({A: (3, 3), B: (5, 5)})
    res = play(s, {A: walk("N"), B: walk("N")}, light="red", cfg=cfg)
    assert res.missed == [A, B] and res.eliminations == []
    assert pos(s, A) == (3, 4)


# ---- stamina and time limit -------------------------------------------------

def test_displaced_player_does_not_recover_stamina():
    s = world({A: (3, 3), B: (3, 4)}, stamina={A: 4, B: 2})
    res = play(s, {A: push(B, "N")})
    assert res.stamina[B] == {"before": 2, "after": 2}


def test_run_cost_paid_when_run_blocked():
    s = world({A: (3, 3), C: (3, 4)})
    res = play(s, {A: run("N", 3)})
    assert move_rec(res, A)["bumped"]
    assert res.stamina[A] == {"before": 4, "after": 2}


def test_stand_recovers_capped_at_max():
    s = world({A: (0, 0), B: (4, 0)}, stamina={A: 4, B: 2})
    res = play(s, {})
    assert res.stamina[A] == {"before": 4, "after": 4}
    assert res.stamina[B] == {"before": 2, "after": 3}


def test_time_limit_eliminates_remaining():
    s = world({A: (3, 9), B: (0, 0)})
    res = play(s, {A: walk("N")}, turn=CFG.time_limit)
    assert s.players[A].status == "crossed"
    assert s.players[B].status == "eliminated" and s.players[B].outcome_reason == "time_limit"
    assert res.eliminations == [{"player": B, "reason": "time_limit", "pos": (0, 0)}]


def test_to_dict_is_json_friendly():
    import json
    s = world({A: (3, 3), B: (3, 4)})
    d = play(s, {A: push(B, "N")}).to_dict()
    json.dumps(d)
    assert d["displaced"][B]["to"] == [3, 5] and d["positions_after"][A] == [3, 3]
