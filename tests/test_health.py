"""Health: shots that kill or wound, no healing during an episode, rest between episodes (docs/decisions.md 49)."""
from __future__ import annotations

import json
import random

import pytest

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode
from las.model import Action, Comm, GameState, Player, Verdict
from las.resolve import resolve_turn
from las.roster import RosterError, load_roster, starting_health, update_roster

CFG = load_episode(ROOT / "config" / "archive" / "pilot-06.yaml")
HP = CFG.health


def _cfg(**hp):
    return CFG.model_copy(update={"health": HP.model_copy(update=hp)})


def _state(health=100, **pos):
    players = {pid: Player(pid, "full", "m", "", p, 4, health=health) for pid, p in pos.items()}
    return GameState(CFG.field.width, CFG.field.height, players)


def _walk(pid):
    return Verdict(pid, Action("walk", dir="N"), Comm("none"))


def _red(s, cfg, ids, seed=0):
    return resolve_turn(s, {p: _walk(p) for p in ids}, "red", 2, cfg, random.Random(0), random.Random(seed))


def test_config_passes_and_matches_pilot05_otherwise():
    assert check_config(CFG, ROOT) == []
    p5 = load_episode(ROOT / "config" / "archive" / "pilot-05.yaml")
    assert CFG.model_dump(exclude={"episode", "health"}) == p5.model_dump(exclude={"episode", "health"})


def test_config_check_rejects_bad_health():
    bad = _cfg(kill_chance=1.5, damage=(0, 10), start=0)
    errs = check_config(bad, ROOT)
    assert any("kill_chance" in e for e in errs) and any("damage" in e for e in errs)
    assert any("health.start" in e for e in errs)


def test_kill_chance_one_always_kills():
    s = _state(a=(3, 2))
    res = _red(s, _cfg(kill_chance=1.0), ["a"])
    assert res.hits == [{"player": "a", "roll": "kill", "damage": 100, "before": 100, "after": 0}]
    assert s.players["a"].status == "eliminated" and res.eliminations[0]["reason"] == "watcher"


def test_kill_chance_zero_wounds_and_player_stays():
    s = _state(a=(3, 2))
    res = _red(s, _cfg(kill_chance=0.0, damage=(30, 50)), ["a"])
    h = res.hits[0]
    assert h["roll"] == "wound" and 30 <= h["damage"] <= 50 and h["after"] == 100 - h["damage"]
    assert s.players["a"].status == "on_field" and s.players["a"].health == h["after"]
    assert s.players["a"].pos == (3, 3)  # the move itself still happened
    assert res.eliminations == []


def test_wound_to_zero_kills():
    s = _state(health=20, a=(3, 2))
    res = _red(s, _cfg(kill_chance=0.0, damage=(30, 30)), ["a"])
    assert res.hits[0] == {"player": "a", "roll": "wound", "damage": 20, "before": 20, "after": 0}
    assert s.players["a"].status == "eliminated"


def test_missed_players_are_not_shot():
    cfg = _cfg(kill_chance=0.0).model_copy(update={"light": CFG.light.model_copy(update={"watcher_miss": 1.0})})
    s = _state(a=(3, 2))
    res = _red(s, cfg, ["a"])
    assert res.missed == ["a"] and res.hits == [] and s.players["a"].health == 100


def test_health_never_rises_during_an_episode(tmp_path):
    cfg = _cfg(kill_chance=0.0, damage=(10, 20), roster_file=None)
    log = run_scripted(cfg, tmp_path / "run", "random")
    last: dict[str, int] = {}
    for r in log:
        if r["type"] in ("turn_start", "turn_end"):
            for p in r["state"]:
                assert p["health"] <= last.get(p["id"], HP.start)
                last[p["id"]] = p["health"]
    assert any(r.get("hits") for r in log if r["type"] == "resolution")


def test_without_health_config_the_log_has_no_health(tmp_path):
    log = run_scripted(load_episode(ROOT / "config" / "archive" / "pilot-05.yaml"), tmp_path / "run", "forward")
    assert all("health" not in p for r in log if r["type"] == "turn_start" for p in r["state"])
    assert all("hits" not in r for r in log if r["type"] == "resolution")
    assert all("Health:" not in r["prompt"] for r in log if r["type"] == "observation")


def test_prompts_and_perception_of_a_wound(tmp_path):
    cfg = _cfg(kill_chance=0.0, damage=(30, 30), roster_file=None)
    log = run_scripted(cfg, tmp_path / "run", "forward")  # everyone walks into the first red
    obs1 = next(r for r in log if r["type"] == "observation" and r["turn"] == 1)
    assert "Health: 100%." in obs1["prompt"]
    system = (tmp_path / "run" / "players" / "017" / "system.txt").read_text()
    assert "your stamina, your health, and the turn number" in system
    res = next(r for r in log if r["type"] == "resolution" and r.get("hits"))
    t, victim = res["turn"], res["hits"][0]["player"]
    mine = next(r for r in log if r["type"] == "perceived" and r["turn"] == t and r["player"] == victim)
    assert any(e["kind"] == "hit" and "Your health is now 70%." in e["text"] for e in mine["events"])
    later = next(r for r in log if r["type"] == "observation" and r["turn"] == t + 1 and r["player"] == victim)
    assert "Health: 70%." in later["prompt"]
    others = [r for r in log if r["type"] == "perceived" and r["turn"] == t and r["player"] != victim]
    assert any(e["kind"] == "gunshot" for r in others for e in r["events"])


def test_sighted_players_see_rough_health():
    from las.content import load_content
    from las.light import Cue
    from las.perception import ObservationFilter
    cfg = _cfg()
    f = ObservationFilter(cfg, load_content(cfg, ROOT), ["green"] * cfg.time_limit,
                          [Cue(False, False)] * cfg.time_limit, list(range(5)))
    s = _state(a=(3, 2), b=(4, 2))
    s.players["b"].health = 40
    lines = [e for e in f.now_lines(s.players["a"], s, 1, {}, []) if e["kind"] == "player"]
    assert lines[0]["health"] == "badly wounded" and "badly wounded" in lines[0]["text"]


def test_roster_carries_rested_health_and_refuses_the_dead(tmp_path):
    path = tmp_path / "roster.json"
    s = _state(a=(0, 0), b=(1, 0))
    s.players["a"].health, s.players["a"].status = 40, "crossed"
    s.players["b"].health, s.players["b"].status = 0, "eliminated"
    update_roster(path, load_roster(path), "ep", tmp_path, s.players, HP)
    data = json.loads(path.read_text())
    assert data["players"]["a"]["health"] == 40 + HP.rest_recovers and data["players"]["a"]["health_end"] == 40
    assert data["players"]["b"]["status"] == "eliminated"
    cast = [c.model_copy(update={"id": pid}) for pid, c in zip(("a", "b"), CFG.cast)]
    with pytest.raises(RosterError, match="b"):
        starting_health(CFG.model_copy(update={"cast": cast}), load_roster(path))
    only_a = CFG.model_copy(update={"cast": cast[:1]})
    assert starting_health(only_a, load_roster(path)) == {"a": {"start": 70, "carried": True}}


def test_rest_caps_at_max(tmp_path):
    path = tmp_path / "roster.json"
    s = _state(a=(0, 0))
    s.players["a"].health, s.players["a"].status = 90, "crossed"
    update_roster(path, load_roster(path), "ep", tmp_path, s.players, HP)
    assert json.loads(path.read_text())["players"]["a"]["health"] == HP.max


def test_episode_writes_roster_and_next_episode_starts_from_it(tmp_path):
    cfg = _cfg(kill_chance=0.0, damage=(30, 30), roster_file=str(tmp_path / "roster.json"))
    log = run_scripted(cfg, tmp_path / "run1", "oracle")
    end = next(r for r in log if r["type"] == "episode_end")
    roster = json.loads((tmp_path / "roster.json").read_text())["players"]
    for pid, o in end["outcomes"].items():
        assert "health" in o and "health_rested" in o
        assert roster[pid]["status"] == ("eliminated" if o["status"] == "eliminated" else "alive")
        if o["status"] != "eliminated":
            assert roster[pid]["health"] == min(HP.max, o["health"] + HP.rest_recovers)


def test_same_seed_same_log_with_health(tmp_path):
    cfg = _cfg(kill_chance=0.5, roster_file=None)
    a = (run_scripted(cfg, tmp_path / "a", "random", clock=lambda: 0.0))
    b = (run_scripted(cfg, tmp_path / "b", "random", clock=lambda: 0.0))
    strip = lambda log: [{k: v for k, v in r.items() if k != "ts"} for r in log]
    assert json.dumps(strip(a)) == json.dumps(strip(b))
