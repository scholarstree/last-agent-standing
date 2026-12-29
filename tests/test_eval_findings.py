"""Independent evaluation findings: behaviour that contradicts docs/pilot-spec.md or docs/decisions.md.

Each test is expected to FAIL against the current engine and pass once the bug is fixed.
"""
from __future__ import annotations

import random
from pathlib import Path

import yaml

from helpers import pilot_cfg, run_scripted
from las.config import load_episode
from las.model import Action, Comm, GameState, Player, Verdict
from las.resolve import resolve_turn

CFG = load_episode(Path(__file__).resolve().parents[1] / "config" / "archive" / "pilot-01.yaml")
A, B, C = "017", "023", "041"

STAND = {"think": "", "action": {"type": "stand"}, "comm": {"type": "none"}}


def _walk(d):
    return {"think": "", "action": {"type": "walk", "dir": d}, "comm": {"type": "none"}}


def _run(d, n):
    return {"think": "", "action": {"type": "run", "dir": d, "cells": n}, "comm": {"type": "none"}}


def _world(positions):
    players = {pid: Player(pid, "full", "m", "p.md", pos, 4) for pid, pos in positions.items()}
    return GameState(width=8, height=10, players=players)


def _play(state, actions, light="green", turn=1):
    verdicts = {pid: Verdict(pid, actions.get(pid, Action("stand")), Comm("none")) for pid in state.players}
    return resolve_turn(state, verdicts, light, turn, CFG, random.Random(0))


def _push(target, d):
    return Action("push", dir=d, target=target, target_id=target)


def _script(tmp_path: Path, script: dict) -> str:
    p = tmp_path / "script.yaml"
    p.write_text(yaml.safe_dump(script), encoding="utf-8")
    return str(p)


# ---- Finding 1: crash when an observer's final cell is the Watcher's cell --------------------------

def test_crossing_at_watcher_column_with_another_elimination_does_not_crash(tmp_path):
    """Spec 4 (crossing at (width/2, height) is legal), 10.5-10.7, 12 (gunshot to every hearing player).

    017 walks across the finish at column width//2 on the red turn 5 (caught), while 023 is also
    caught. Building 017's resolved events calls direction((4,10), watcher=(4,10)) for the gunshot
    and raises ValueError, killing the game. The same happens on the last turn when a player crosses
    at that column while others are eliminated by the time limit.
    """
    cfg = pilot_cfg(start_placement="manual",
                    manual_starts={"017": (4, 1), "023": (0, 0), "041": (2, 0), "058": (7, 0)})
    script = {"default": STAND, "turns": {
        1: {"017": _run("N", 3)}, 2: {"017": _run("N", 3)}, 3: {"017": _walk("N")}, 4: {"017": _walk("N")},
        5: {"017": _walk("N"), "023": _walk("N")}}}
    log = run_scripted(cfg, tmp_path / "run", script_path=_script(tmp_path, script))
    res5 = next(r for r in log if r["type"] == "resolution" and r["turn"] == 5)
    assert sorted(e["player"] for e in res5["eliminations"]) == ["017", "023"]


# ---- Finding 2: a push target that isn't displaced keeps its own walk ------------------------------

def test_target_of_mixed_direction_pushes_loses_its_walk():
    """Spec 10.2: "Any player targeted by a valid push loses its own action this turn."
    Mixed-direction pushes move nobody, but the target is still targeted and must not walk."""
    s = _world({A: (2, 3), B: (3, 3), C: (4, 3)})
    _play(s, {A: _push(B, "E"), C: _push(B, "W"), B: Action("walk", dir="N")})
    assert s.players[B].pos == (3, 3)


def test_target_of_wall_blocked_push_loses_its_walk():
    """Spec 10.2: "Any player targeted by a valid push loses its own action this turn."
    A push into the wall is blocked, but the target was still targeted and must not walk."""
    s = _world({A: (6, 3), B: (7, 3)})
    _play(s, {A: _push(B, "E"), B: Action("walk", dir="N")})
    assert s.players[B].pos == (7, 3)


def test_target_of_cancelled_push_handled_like_a_targeted_pusher():
    """Spec 10.2: a targeted player loses its own action. The engine already applies this to a
    targeted *pusher* even when the push on it is cancelled (B's push is cancelled because A pushes
    B, although A's own push is cancelled by X). A targeted *walker* in the same position must lose
    its walk too; today it walks."""
    X = "058"
    s = _world({X: (2, 2), A: (2, 3), B: (3, 3)})
    res = _play(s, {X: _push(A, "N"), A: _push(B, "E"), B: Action("walk", dir="N")})
    assert next(p for p in res.pushes if p["pusher"] == A)["status"] == "cancelled"
    assert s.players[A].pos == (2, 4)
    assert s.players[B].pos == (3, 3)


# ---- Finding 3: history self-line for a reply that failed at reply level ----------------------------

def test_reply_level_failure_renders_as_stood_still_without_thought(tmp_path):
    """Decision 23: "A reply that failed entirely renders as 'You stood still.' with no thought."
    Decision 16: a missing `comm` fails the schema (reply level). The engine instead renders the
    submitted walk and the thought, so the player's history disagrees with what happened."""
    cfg = pilot_cfg()
    bad = {"think": "secret plan", "action": {"type": "walk", "dir": "N"}}  # no comm -> reply-level failure
    script = {"default": STAND, "turns": {1: {"041": bad}}}
    log = run_scripted(cfg, tmp_path / "run", script_path=_script(tmp_path, script))
    v = next(r for r in log if r["type"] == "verdict" and r["turn"] == 1 and r["player"] == "041")
    assert v["rejections"] and v["rejections"][0]["level"] == "reply"
    obs = next(r for r in log if r["type"] == "observation" and r["turn"] == 2 and r["player"] == "041")
    assert "- You stood still.\n" in obs["prompt"]
    assert "secret plan" not in obs["prompt"]
    assert "You walked N." not in obs["prompt"]
