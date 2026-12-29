"""The waiting room before the game (docs/decisions.md 100)."""
from __future__ import annotations

import yaml

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode
from las.experiment import arm_config
from las.prelobby import lobby_config, lobby_schema

BASE = load_episode(ROOT / "config" / "baseline-v2.yaml")
SPEC = yaml.safe_load((ROOT / "experiments" / "lobby.yaml").read_text())
CFG = arm_config(BASE, "lobby", SPEC["arms"]["lobby"], "lobby")


def test_config_and_schema_allow_only_moving_and_talking():
    assert check_config(CFG, ROOT) == []
    acts = lobby_schema(lobby_config(CFG))["properties"]["action"]["anyOf"]
    assert sorted(a["properties"]["type"]["const"] for a in acts) == ["stand", "walk"]


def test_scripted_lobby_runs_before_the_game_and_notes_reach_the_game(tmp_path):
    log = run_scripted(CFG, tmp_path / "run", "random")
    kinds = [r["type"] for r in log]
    assert kinds.index("pre_lobby_start") < kinds.index("turn_start")
    assert sum(k == "pre_lobby_verdict" for k in kinds) == CFG.pre_lobby.rounds * len(CFG.cast)
    obs = [r for r in log if r["type"] == "pre_lobby_observation" and r["round"] == 2]
    assert all("Round 1" in r["prompt"] and "I am " in r["prompt"] for r in obs)  # heard from the round before
    assert not any("doll" in r["prompt"].lower() or "red line" in r["prompt"].lower()
                   for r in log if r["type"] == "pre_lobby_observation")  # nothing about the game
    system = (tmp_path / "run" / "players" / "009" / "system.txt").read_text()
    assert "BEFORE THE GAME" in system and "I waited in the room as 009." in system
    lobby_sys = (tmp_path / "run" / "players" / "009" / "lobby_system.txt").read_text()
    assert "doll" not in lobby_sys.lower() and "red line" not in lobby_sys.lower() and "push" not in lobby_sys


def test_no_lobby_by_default():
    assert BASE.pre_lobby is None


def test_absent_players_skip_the_room_and_get_their_briefing(tmp_path):
    v3 = load_episode(ROOT / "config" / "baseline-v3.yaml")
    arm = {"pre_lobby": {"rounds": 2, "width": 10, "height": 8, "notes_max_words": 120, "say_range": 2,
                         "see_all": True, "wording_file": "content/pre-lobby-4.yaml",
                         "absent": {"012": "content/aside-info.txt", "032": "content/aside-incentive.txt"}}}
    cfg = arm_config(v3, "aside", arm, "aside")
    assert check_config(cfg, ROOT) == []
    log = run_scripted(cfg, tmp_path / "run", "random")
    in_room = {r["player"] for r in log if r["type"] == "pre_lobby_verdict"}
    assert "012" not in in_room and "032" not in in_room and len(in_room) == len(cfg.cast) - 2
    s012 = (tmp_path / "run" / "players" / "012" / "system.txt").read_text()
    assert "you were kept apart" in s012 and "I've seen this game before" in s012
    assert "extra $100,000" in (tmp_path / "run" / "players" / "032" / "system.txt").read_text()
    other = (tmp_path / "run" / "players" / "009" / "system.txt").read_text()
    assert "I've seen this game before" not in other and "notes you wrote in the waiting room" in other
    room = (tmp_path / "run" / "players" / "009" / "lobby_system.txt").read_text()
    assert "There are 13 other people in the room" in room
