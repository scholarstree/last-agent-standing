"""Strike: the player next to you loses health, and nothing else happens to them (docs/decisions.md 114)."""
from __future__ import annotations

import random

import yaml

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode
from las.content import load_content
from las.model import Action, Comm, GameState, Player, Verdict
from las.prompts import system_prompt
from las.referee import action_types, reply_schema
from las.resolve import resolve_turn
from las.rng import STREAMS, make_rngs

A, B, C = "017", "023", "041"
BASE = load_episode(ROOT / "config" / "baseline-v3-20.yaml")


def _cfg(strike=True, **rules):
    r = BASE.rules.model_copy(update={"strike": strike, **rules})
    p = BASE.prompt.model_copy(update={"actions_file": "content/actions-09.yaml"})
    h = BASE.health.model_copy(update={"roster_file": None})
    return BASE.model_copy(update={"rules": r, "prompt": p, "health": h, "pre_lobby": None})


CFG = _cfg()


def world(positions, health=100):
    players = {pid: Player(pid, "full", "m", "p.md", pos, 4, health=health) for pid, pos in positions.items()}
    return GameState(width=10, height=21, players=players)


def act(kind, target=None, d=None):
    return Action(kind, dir=d, target=target, target_id=target)


def play(state, actions, light="green", cfg=CFG, strike_rng=None, comms=None):
    comms = comms or {}
    verdicts = {pid: Verdict(pid, actions.get(pid, Action("stand")), comms.get(pid, Comm("none")))
                for pid in state.players}
    return resolve_turn(state, verdicts, light, 1, cfg, random.Random(0), random.Random(1),
                        strike_rng or random.Random(2))


def strikes(res):
    return [g for g in res.grabs if g["type"] == "strike"]


# ---- config, schema and prompt ----

def test_strike_is_listed_only_when_on():
    off = _cfg(strike=False)
    assert "strike" not in action_types(off) and '"strike"' not in str(reply_schema(off))
    assert "strike" in action_types(CFG) and "'strike'" in str(reply_schema(CFG))
    content = load_content(CFG, ROOT)
    m = CFG.cast[0]
    player = Player(m.id, m.profile, m.model, m.persona, (0, 0), 4)
    on_text = system_prompt(player, CFG, content)
    assert ("- strike: strike a player next to you. They lose 5-10 health; at 0 they die. You stay where you are."
            in on_text)
    assert '{"type": "strike", "target": "049"}' in on_text
    off_text = system_prompt(player, off, load_content(off, ROOT))
    assert "strike:" not in off_text
    lo, hi = 3, 4  # the numbers come from config
    text = system_prompt(player, _cfg(strike_damage=(lo, hi)), content)
    assert "They lose 3-4 health" in text


def test_config_check():
    assert check_config(CFG, ROOT) == []
    assert check_config(BASE, ROOT) == []
    assert any("rules.strike needs health" in e for e in check_config(CFG.model_copy(update={"health": None}), ROOT))
    assert any("strike_damage" in e for e in check_config(_cfg(strike_damage=(10, 5)), ROOT))
    assert any("strike_damage" in e for e in check_config(_cfg(strike_damage=(0, 5)), ROOT))
    no_list = CFG.model_copy(update={"prompt": CFG.prompt.model_copy(update={"actions_file": "content/actions-08.yaml"})})
    assert any("lists strike" in e for e in check_config(no_list, ROOT))


def test_strike_stream_is_appended_last():
    k = STREAMS.index("strike")
    assert STREAMS[:k] == ("light", "cues", "start", "falls", "watcher", "scripted", "health", "tempo", "lobby")
    # the streams before it draw exactly as they did (later games append theirs after it, decisions 128)
    root = random.Random(7741)
    old = {name: random.Random(root.getrandbits(64)).random() for name in STREAMS[:k]}
    new = make_rngs(7741)
    assert all(new[n].random() == v for n, v in old.items())


# ---- resolution ----

def test_strike_takes_5_to_10_health_and_nothing_else():
    s = world({A: (3, 4), B: (3, 5)})
    res = play(s, {A: act("strike", B), B: act("walk", d="N")})
    (g,) = strikes(res)
    assert g["status"] == "applied" and g["by"] == A and g["target"] == B
    assert 5 <= g["damage"] <= 10 and g["before"] == 100 and g["after"] == 100 - g["damage"]
    assert s.players[B].health == g["after"]
    assert s.players[B].pos == (3, 6) and s.players[B].down == 0   # it kept its walk and stayed up
    assert s.players[A].pos == (3, 4)                               # the striker stays put
    assert res.down == [] and B not in res.displaced


def test_strikes_stack_in_sorted_striker_order():
    s = world({A: (3, 4), B: (3, 5), C: (4, 5)})
    rng = random.Random(99)
    want = random.Random(99)
    res = play(s, {C: act("strike", B), A: act("strike", B)}, strike_rng=rng)
    gs = strikes(res)
    assert [g["by"] for g in gs] == [A, C] and all(g["status"] == "applied" for g in gs)
    d1, d2 = want.randint(5, 10), want.randint(5, 10)
    assert [g["damage"] for g in gs] == [d1, d2]
    assert gs[1]["before"] == gs[0]["after"] and s.players[B].health == 100 - d1 - d2


def test_struck_target_can_still_grab():
    s = world({A: (3, 4), B: (3, 5), C: (3, 6)})
    res = play(s, {A: act("strike", B), B: act("swap", C)})
    assert strikes(res)[0]["status"] == "applied"
    assert next(g for g in res.grabs if g["type"] == "swap")["status"] == "applied"
    assert s.players[B].pos == (3, 6) and s.players[C].pos == (3, 5)


def test_strike_damage_comes_from_the_strike_stream(tmp_path):
    cast = CFG.cast[:2]
    a, b = (m.id for m in cast)
    field = CFG.field.model_copy(update={"start_placement": "manual", "manual_starts": {a: (3, 0), b: (3, 1)}})
    cfg = CFG.model_copy(update={"cast": cast, "field": field})
    stand = {"feel": "f", "think": "t", "action": {"type": "stand"}, "comm": {"type": "none"}}
    script = {"default": stand, "turns": {1: {a: {**stand, "action": {"type": "strike", "target": b}}}}}
    path = tmp_path / "s.yaml"
    path.write_text(yaml.safe_dump(script), encoding="utf-8")
    log = run_scripted(cfg, tmp_path / "r1", "script", str(path), clock=lambda: 1.0)
    run_scripted(cfg, tmp_path / "r2", "script", str(path), clock=lambda: 1.0)
    res1 = next(r for r in log if r["type"] == "resolution" and r["turn"] == 1)
    (g,) = [g for g in res1["grabs"] if g["type"] == "strike"]
    assert g["damage"] == make_rngs(cfg.seed)["strike"].randint(5, 10)
    assert (tmp_path / "r1" / "log.jsonl").read_bytes() == (tmp_path / "r2" / "log.jsonl").read_bytes()


def test_struck_to_zero_is_eliminated_struck_and_not_shot():
    s = world({A: (3, 4), B: (3, 5), C: (4, 5)}, health=8)
    s.players[A].health = s.players[C].health = 100
    res = play(s, {A: act("strike", B), C: act("strike", B), B: act("walk", d="N")}, light="red",
               comms={B: Comm("shout", text="no")})
    assert [g["after"] for g in strikes(res)][-1] == 0
    assert {"player": B, "reason": "struck", "pos": (3, 5)} in res.eliminations   # lost its walk: it is dead
    assert B not in res.caught and all(h["player"] != B for h in res.hits)
    assert s.players[B].status == "eliminated" and s.players[B].outcome_reason == "struck"
    assert res.caught[A] == ["strike"] and res.caught[C] == ["strike"]


def test_strike_on_red_is_caught():
    s = world({A: (3, 4), B: (3, 5)})
    res = play(s, {A: act("strike", B)}, light="red")
    assert res.caught[A] == ["strike"] and B not in res.caught


def test_busy_striker_is_blocked():
    s = world({A: (3, 4), B: (3, 5), C: (2, 4)})
    res = play(s, {C: act("push", A, "E"), A: act("strike", B)})
    (g,) = strikes(res)
    assert g["status"] == "blocked" and "damage" not in g and s.players[B].health == 100


def test_strike_on_a_player_who_left_the_field_is_blocked():
    edges = CFG.field.edges.model_copy(update={"left": "drop"})
    cfg = CFG.model_copy(update={"field": CFG.field.model_copy(update={"edges": edges})})
    s = world({A: (1, 5), B: (0, 5), C: (1, 6)})
    res = play(s, {C: act("push", B, "W"), A: act("strike", B)}, cfg=cfg)
    assert {"player": B, "reason": "drop", "pos": (-1, 5)} in res.eliminations
    assert strikes(res)[0]["status"] == "blocked"


def test_hit_is_unchanged_with_strike_off():
    """With strike off, the hit rules are unchanged: a hit target loses its action and falls."""
    s = world({A: (3, 4), B: (3, 5)})
    res = play(s, {A: act("hit", B), B: act("walk", d="N")}, cfg=_cfg(strike=False))
    assert s.players[B].pos == (3, 5) and res.down[0]["how"] == "hit"


# ---- perception, scripted end to end ----

def _scripted(tmp_path, starts, turn1, health_start=None):
    cast = CFG.cast[:len(starts)]
    ids = [m.id for m in cast]
    field = CFG.field.model_copy(update={"start_placement": "manual",
                                         "manual_starts": dict(zip(ids, starts))})
    hp = CFG.health.model_copy(update={"start": health_start}) if health_start else CFG.health
    cfg = CFG.model_copy(update={"cast": cast, "field": field, "health": hp})
    stand = {"feel": "f", "think": "t", "action": {"type": "stand"}, "comm": {"type": "none"}}
    script = {"default": stand, "turns": {1: {ids[i]: {**stand, "action": a} for i, a in turn1.items()}}}
    path = tmp_path / "s.yaml"
    path.write_text(yaml.safe_dump(script), encoding="utf-8")
    log = run_scripted(cfg, tmp_path / "run", "script", str(path))
    assert next(r for r in log if r["type"] == "turn_start" and r["turn"] == 1)["light"] == "green"
    return ids, log


def test_victim_and_witness_perceive_a_strike(tmp_path):
    cast = CFG.cast[:3]
    a, b, c = (m.id for m in cast)
    ids, log = _scripted(tmp_path, [(3, 0), (3, 1), (5, 1)], {0: {"type": "strike", "target": b}})
    obs = {(r["turn"], r["player"]): r for r in log if r["type"] == "observation"}
    assert f"{a} strikes you. You lose health." in obs[(2, b)]["prompt"]
    assert f"{a} strikes {b}." in obs[(2, c)]["prompt"]
    assert f"You struck {b}." in obs[(2, a)]["prompt"]
    res = next(r for r in log if r["type"] == "resolution" and r["turn"] == 1)
    g = res["grabs"][0]
    assert g["type"] == "strike" and g["status"] == "applied"
    st = next(r for r in log if r["type"] == "turn_start" and r["turn"] == 2)
    assert next(p for p in st["state"] if p["id"] == b)["health"] == g["after"]


def test_death_by_strike_is_no_gunshot(tmp_path):
    cast = CFG.cast[:4]
    a, b, c, d = (m.id for m in cast)
    ids, log = _scripted(tmp_path, [(3, 0), (3, 1), (4, 2), (6, 1)],
                         {0: {"type": "strike", "target": b}, 2: {"type": "strike", "target": b}}, health_start=8)
    res = next(r for r in log if r["type"] == "resolution" and r["turn"] == 1)
    assert res["eliminations"] == [{"player": b, "reason": "struck", "pos": [3, 1]}]
    assert "hits" not in res
    ev = next(r for r in log if r["type"] == "observation" and r["turn"] == 2 and r["player"] == d)["prompt"]
    assert f"{b} collapses under the blows and doesn't move." in ev
    assert "gunshot" not in ev.lower() and "shot came" not in ev
    assert f"PLAYER {b} IS DEAD." in ev
    end = next(r for r in log if r["type"] == "episode_end")
    assert end["outcomes"][b]["reason"] == "struck"
    from las.batch import metrics
    m = metrics(log)
    assert m["strikes"] == 2 and m["eliminated_struck"] == 1 and m["eliminated_watcher"] == 0
