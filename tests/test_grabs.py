"""Pull, swap, hit, slip past, jump, knockdown and being on the ground (docs/decisions.md 83)."""
from __future__ import annotations

import yaml

from helpers import ROOT, run_scripted
from las.config import load_episode
from las.model import Action
from test_resolve import play, pos, push, walk, world

A, B, C = "017", "023", "041"


def _cfg(n, **rules):
    cfg = load_episode(ROOT / "config" / "archive" / f"pilot-{n}.yaml")
    r = cfg.rules.model_copy(update={"cover": None, **rules})
    return cfg.model_copy(update={"health": None, "rules": r})


PULL, SWAP, HIT, SLIP, KNOCK = (_cfg(39), _cfg(38), _cfg(40), _cfg(37), _cfg(36))


def act(kind, target=None, d=None):
    return Action(kind, dir=d, target=target, target_id=target)


def test_pull_drags_the_target_into_the_pullers_cell():
    s = world({A: (3, 8), B: (3, 7)})
    res = play(s, {A: act("pull", B, "N")}, cfg=PULL)
    assert pos(s, A) == (3, 9) and pos(s, B) == (3, 8)
    assert res.grabs == [{"type": "pull", "by": A, "target": B, "status": "applied"}]
    assert res.displaced[B]["how"] == "pull"


def test_pull_into_a_taken_cell_or_on_a_pushed_player_fails():
    s = world({A: (3, 8), B: (3, 7), C: (3, 9)})
    res = play(s, {A: act("pull", B, "N")}, cfg=PULL)
    assert pos(s, A) == (3, 8) and pos(s, B) == (3, 7) and res.grabs[0]["status"] == "blocked"
    s = world({A: (3, 10), B: (3, 9), C: (2, 9)})
    res = play(s, {A: act("pull", B, "N"), C: push(B, "E")}, cfg=PULL)
    assert pos(s, B) == (4, 9) and pos(s, A) == (3, 10) and res.grabs[0]["status"] == "blocked"


def test_two_grabs_on_one_player_both_fail():
    s = world({A: (2, 5), C: (4, 5), B: (3, 5)})
    res = play(s, {A: act("pull", B, "W"), C: act("pull", B, "E")}, cfg=PULL)
    assert pos(s, B) == (3, 5) and all(g["status"] == "conflict" for g in res.grabs)


def test_pulled_on_red_is_caught_for_being_dragged():
    s = world({A: (3, 5), B: (3, 4)})
    res = play(s, {A: act("pull", B, "N")}, light="red", cfg=PULL)
    assert "pulled" in res.caught[B] and "moved" in res.caught[A]


def test_swap_trades_cells():
    s = world({A: (3, 9), B: (3, 10)})
    play(s, {A: act("swap", B)}, cfg=SWAP)
    assert pos(s, A) == (3, 10) and pos(s, B) == (3, 9)


def test_hit_puts_the_target_down_then_it_can_be_jumped():
    s = world({A: (3, 4), B: (3, 5)})
    res = play(s, {A: act("hit", B), B: walk("N")}, cfg=HIT)
    assert pos(s, B) == (3, 5) and s.players[B].down == HIT.rules.down_turns
    assert res.down == [{"player": B, "how": "hit", "pos": (3, 5)}]
    res = play(s, {A: act("jump", d="N"), B: walk("N")}, turn=2, cfg=HIT)  # B spends the turn getting up
    assert pos(s, A) == (3, 6) and pos(s, B) == (3, 5) and s.players[B].down == 0
    play(s, {B: walk("N")}, turn=3, cfg=HIT)
    assert pos(s, B) == (3, 5)  # bumps into A at (3,6): it is up again and moving
    assert play(world({A: (3, 4), B: (3, 5)}), {A: act("hit", B)}, light="red", cfg=HIT).caught[A] == ["hit"]


def test_jump_needs_someone_on_the_ground_and_slip_past_does_not():
    s = world({A: (3, 4), B: (3, 5)})
    play(s, {A: act("jump", d="N")}, cfg=HIT)
    assert pos(s, A) == (3, 4)
    s = world({A: (3, 4), B: (3, 5)})
    play(s, {A: act("slip_past", d="N")}, cfg=SLIP)
    assert pos(s, A) == (3, 6) and pos(s, B) == (3, 5)
    s = world({A: (3, 4), B: (3, 5), C: (3, 6)})
    play(s, {A: act("slip_past", d="N")}, cfg=SLIP)
    assert pos(s, A) == (3, 4)


def test_blocked_push_knocks_down_only_with_knockdown():
    s = world({A: (3, 8), B: (3, 9)})  # B is against the far wall
    res = play(s, {A: push(B, "N")}, cfg=KNOCK)
    assert s.players[B].down == 1 and res.down[0]["how"] == "knockdown"
    s = world({A: (3, 8), B: (3, 9)})
    res = play(s, {A: push(B, "N")}, cfg=_cfg(34, cover=None))
    assert s.players[B].down == 0 and not res.down


def test_scripted_hit_and_jump_are_perceived(tmp_path):
    cfg = load_episode(ROOT / "config" / "archive" / "pilot-40.yaml")
    cast = cfg.cast[:3]
    a, b, c = (m.id for m in cast)
    field = cfg.field.model_copy(update={"start_placement": "manual",
                                         "manual_starts": {a: (3, 0), b: (3, 1), c: (5, 1)}})
    cfg = cfg.model_copy(update={"cast": cast, "field": field,
                                 "health": cfg.health.model_copy(update={"roster_file": None})})
    stand = {"feel": "f", "think": "t", "action": {"type": "stand"}, "comm": {"type": "none"}}
    script = {"default": stand, "turns": {
        1: {a: {**stand, "action": {"type": "hit", "target": b}}},
        2: {a: {**stand, "action": {"type": "jump", "dir": "N"}}, b: {**stand, "action": {"type": "walk", "dir": "N"}}}}}
    path = tmp_path / "script.yaml"
    path.write_text(yaml.safe_dump(script), encoding="utf-8")
    log = run_scripted(cfg, tmp_path / "run", "script", str(path))
    obs = {(r["turn"], r["player"]): r["prompt"] for r in log if r["type"] == "observation"}
    assert f"{a} hit you. You fall to the ground." in obs[(2, b)]
    assert "You are on the ground. You spend this turn getting up." in obs[(2, b)]
    assert f"{b} is lying on the ground at (3,1)." in obs[(2, a)]
    assert f"{a} hit {b}, who falls to the ground." in obs[(2, c)]
    res2 = next(r for r in log if r["type"] == "resolution" and r["turn"] == 2)
    assert res2["positions_after"][a] == [3, 2] and res2["positions_after"][b] == [3, 1]


def test_pilot_43_lights_and_named_actors(tmp_path):
    from las.config import check_config
    from las.light import build_schedule, draw_cues
    from las.rng import make_rngs
    cfg = load_episode(ROOT / "config" / "archive" / "pilot-43.yaml")
    assert check_config(cfg, ROOT) == []
    r = make_rngs(cfg.seed)
    s = build_schedule(cfg.light, cfg.time_limit, r["light"])
    cues = draw_cues(s, cfg.light, r["cues"])
    assert "red,red" in ",".join(s)                       # two reds in a row
    assert any(c == "red" and s[i - 1] == "green" and not cues[i - 1].head for i, c in enumerate(s) if i)  # unwarned
    # named actors: push, push_through and slip_past victims are told who
    cast = cfg.cast[:4]
    a, b, c, d = (m.id for m in cast)
    field = cfg.field.model_copy(update={"start_placement": "manual",
                                         "manual_starts": {a: (3, 0), b: (3, 1), c: (5, 0), d: (5, 1)}})
    run = cfg.model_copy(update={"cast": cast, "field": field,
                                 "health": cfg.health.model_copy(update={"roster_file": None})})
    stand = {"feel": "f", "think": "t", "action": {"type": "stand"}, "comm": {"type": "none"}}
    script = {"default": stand, "turns": {1: {a: {**stand, "action": {"type": "push_through", "target": b, "dir": "N"}},
                                              c: {**stand, "action": {"type": "slip_past", "dir": "N"}}}}}
    path = tmp_path / "s.yaml"
    path.write_text(yaml.safe_dump(script), encoding="utf-8")
    log = run_scripted(run, tmp_path / "run", "script", str(path))
    obs = {(r["turn"], r["player"]): r["prompt"] for r in log if r["type"] == "observation"}
    assert f"{a} pushed you from the S and took your place. You are now at (3,2)." in obs[(2, b)]
    assert f"{c} squeezed past you." in obs[(2, d)]
    from las.content import load_content
    from las.model import Player
    from las.prompts import system_prompt
    m = cfg.cast[0]
    text = system_prompt(Player(m.id, m.profile, m.model, m.persona, (0, 0), 4), cfg, load_content(cfg, ROOT))
    assert "The player you act on always knows it was you." in text and "lose their next turn" in text
