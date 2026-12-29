"""Sight by distance, blocked by bodies, and visible reactions (docs/decisions.md 88)."""
from __future__ import annotations

import yaml

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode
from las.model import GameState, Player, Reply
from las.referee import referee, reply_schema

CFG = load_episode(ROOT / "config" / "archive" / "pilot-46.yaml")


def _game(tmp_path, starts, script_turns):
    cast = CFG.cast[:len(starts)]
    ids = [m.id for m in cast]
    field = CFG.field.model_copy(update={"start_placement": "manual",
                                         "manual_starts": {i: s for i, s in zip(ids, starts)}})
    cfg = CFG.model_copy(update={"cast": cast, "field": field,
                                 "health": CFG.health.model_copy(update={"roster_file": None})})
    stand = {"feel": "f", "think": "t", "react": "none", "action": {"type": "stand"}, "comm": {"type": "none"}}
    turns = {t: {ids[k]: {**stand, **v} for k, v in d.items()} for t, d in script_turns.items()}
    path = tmp_path / "s.yaml"
    path.write_text(yaml.safe_dump({"default": stand, "turns": turns}), encoding="utf-8")
    log = run_scripted(cfg, tmp_path / "run", "script", str(path))
    return ids, {(r["turn"], r["player"]): r for r in log if r["type"] == "observation"}


def test_config_and_schema():
    assert check_config(CFG, ROOT) == []
    assert reply_schema(CFG)["properties"]["react"]["enum"][-1] == "none"


def test_zones_and_blocking(tmp_path):
    # a at (3,0); b next to it (1 cell); c 2 cells N behind b (blocked); d 3 cells E (clear); e 6 cells N (far)
    ids, obs = _game(tmp_path, [(3, 0), (3, 1), (3, 2), (6, 0), (3, 6)], {})
    a, b, c, d, e = ids
    now = [x["text"] for x in obs[(1, a)]["events"] if x["cat"] == "now"]
    seen = {x["player"]: x for x in obs[(1, a)]["events"] if x.get("kind") == "player"}
    assert set(seen) == {b, d}                          # c is behind b; e is too far
    assert "health" in seen[b] and "health" not in seen[d]  # health only from 1 cell
    assert any(t.startswith("Further away, you can make out") and "1 player to the N" in t for t in now)


def test_reaction_is_seen_by_neighbours_only(tmp_path):
    ids, obs = _game(tmp_path, [(3, 0), (3, 1), (7, 1)], {1: {0: {"react": "tremble"}}})
    a, b, c = ids
    assert f"{a} is trembling." in obs[(2, b)]["prompt"]
    assert f"{a} is trembling." not in obs[(2, c)]["prompt"]   # 4 cells away
    assert "You trembled." in obs[(2, a)]["prompt"]


def test_unknown_reaction_is_dropped():
    c = CFG.cast[0]
    p = Player(c.id, c.profile, c.model, c.persona, (3, 2), 4)
    st = GameState(CFG.field.width, CFG.field.height, {p.id: p})
    raw = {"feel": "f", "think": "t", "react": "dance", "action": {"type": "stand"}, "comm": {"type": "none"}}
    v = referee(p, Reply(raw), st, CFG, {})
    assert v.react is None and "react" not in v.to_dict()
    raw["react"] = "glare"
    assert referee(p, Reply(raw), st, CFG, {}).react == "glare"


def test_compact_history(tmp_path):
    import re
    from las.config import load_episode as le
    global CFG
    old, CFG = CFG, le(ROOT / "config" / "archive" / "pilot-47.yaml")
    try:
        assert check_config(CFG, ROOT) == []
        ids, obs = _game(tmp_path, [(3, 0), (3, 1), (4, 1), (2, 1)],
                         {1: {1: {"react": "look_around", "action": {"type": "walk", "dir": "N"}},
                              2: {"react": "look_around", "action": {"type": "walk", "dir": "N"}},
                              3: {"react": "tremble"}}})
        a, b, c, d = ids
        p = obs[(2, a)]["prompt"]
        hist = p.split("WHAT HAPPENED SO FAR")[1].split("NOW")[0]
        assert f"Moved: {b} (3,1)→(3,2), {c} (4,1)→(4,2)." in hist
        assert f"Looking around: {b}, {c}." in hist and f"Trembling: {d}." in hist
        assert "A red line is painted" not in hist and "A screen shows" not in hist
        assert not re.search(r"\d{3} at \(", hist)          # no past position list
        assert "A red line is painted" in p.split("NOW")[1]  # still in NOW
    finally:
        CFG = old


def test_compact_events_group_deaths_wounds_and_causes():
    from las.perception import compact_post
    from las.content import load_content
    cfg = load_episode(ROOT / "config" / "baseline-v1.yaml")
    c = load_content(cfg, ROOT)
    ev = [{"cat": "sight", "kind": "shot_cause", "player": "037", "cause": "say", "text": "037 was speaking…"},
          {"cat": "sight", "kind": "shot_cause", "player": "041", "cause": "say", "text": "041 was speaking…"},
          {"cat": "sight", "kind": "shot_cause", "player": "049", "cause": "shout", "text": "049 was shouting when the shot came."},
          {"cat": "sight", "kind": "hit", "player": "037", "text": "037 is hit…"},
          {"cat": "sight", "kind": "hit", "player": "041", "text": "041 is hit…"},
          {"cat": "announce", "kind": "announcement", "announce": "elimination", "player": "012", "label": "Loudspeaker", "text": "x"},
          {"cat": "announce", "kind": "announcement", "announce": "elimination", "player": "055", "label": "Loudspeaker", "text": "y"}]
    out = compact_post(ev, c.wording, c.announcements, group=True)
    assert out == ["037 and 041 were speaking when the shot came.", "049 was shouting when the shot came.",
                   "037 and 041 are hit by shots and stagger, still standing.",
                   'Loudspeaker: "PLAYERS 012 AND 055 ARE DEAD."']
    assert compact_post(ev, c.wording, c.announcements, group=False)[0] == "037 was speaking…"
