"""A private feeling, written first in every reply (docs/decisions.md 66)."""
from __future__ import annotations

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode
from las.content import load_content
from las.model import Player, Reply
from las.prompts import system_prompt
from las.referee import REPLY_SCHEMA, referee, reply_schema

CFG = load_episode(ROOT / "config" / "archive" / "pilot-19.yaml")
OLD = load_episode(ROOT / "config" / "archive" / "pilot-18.yaml")


def test_schema_puts_feel_first_only_when_on():
    assert reply_schema(OLD) is REPLY_SCHEMA
    s = reply_schema(CFG)
    assert list(s["properties"])[0] == "feel" and s["required"][0] == "feel"
    assert "feel" not in REPLY_SCHEMA["properties"]


def test_system_prompt_reply_format():
    content = load_content(CFG, ROOT)
    c = CFG.cast[0]
    p = Player(c.id, c.profile, c.model, c.persona, (0, 0), 4)
    text = system_prompt(p, CFG, content)
    assert '{"feel": "what you feel right now, in a few words", "think": "your private thoughts"' in text
    old = system_prompt(p, OLD, load_content(OLD, ROOT))
    assert '{"think": "your private thoughts", "action": {...}' in old and '"feel"' not in old


def _state():
    from las.model import GameState
    c = CFG.cast[0]
    p = Player(c.id, c.profile, c.model, c.persona, (3, 0), 4)
    return p, GameState(CFG.field.width, CFG.field.height, {p.id: p})


def test_missing_feel_is_a_reply_rejection():
    p, st = _state()
    v = referee(p, Reply({"think": "x", "action": {"type": "walk", "dir": "N"}, "comm": {"type": "none"}}), st, CFG, {})
    assert v.action.type == "stand" and any(r["reason"] == "feel missing" for r in v.rejections)


def test_feel_recorded_only_when_on():
    p, st = _state()
    raw = {"feel": "scared stiff", "think": "x", "action": {"type": "walk", "dir": "N"}, "comm": {"type": "none"}}
    v = referee(p, Reply(raw), st, CFG, {})
    assert v.feel == "scared stiff" and v.to_dict()["feel"] == "scared stiff" and v.action.type == "walk"
    v2 = referee(p, Reply(raw), st, OLD, {})
    assert v2.feel is None and "feel" not in v2.to_dict()


def test_own_history_shows_feeling(tmp_path):
    assert check_config(CFG, ROOT) == []
    cfg = CFG.model_copy(update={"health": CFG.health.model_copy(update={"roster_file": None})})
    log = run_scripted(cfg, tmp_path / "run", "random")
    assert any(r.get("feel") == "steady" for r in log if r["type"] == "verdict")
    assert any('You felt: "steady"' in r["prompt"] for r in log if r["type"] == "observation")


def test_mind_wording_pilot_20():
    cfg = load_episode(ROOT / "config" / "archive" / "pilot-20.yaml")
    assert check_config(cfg, ROOT) == [] and not cfg.prompt.feel
    c = cfg.cast[0]
    text = system_prompt(Player(c.id, c.profile, c.model, c.persona, (0, 0), 4), cfg, load_content(cfg, ROOT))
    assert '{"think": "what is going through your mind right now", "action": {...}' in text
    assert reply_schema(cfg) is REPLY_SCHEMA
