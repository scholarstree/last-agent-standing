"""prompt.think off: replies carry only feel, action and comm (docs/decisions.md 110)."""
from __future__ import annotations

from helpers import ROOT
from las.config import check_config, load_episode
from las.content import load_content
from las.model import GameState, Player, Reply
from las.prompts import system_prompt
from las.referee import referee, reply_schema

BASE = load_episode(ROOT / "config" / "baseline-v3.yaml")
CFG = BASE.model_copy(update={"prompt": BASE.prompt.model_copy(update={
    "think": False, "think_max_words": None, "reply_format": "reply_format_feel_comm"})})


def _p():
    c = CFG.cast[0]
    return Player(c.id, c.profile, c.model, c.persona, (3, 2), 4)


def test_schema_and_reply_format_have_no_think():
    assert check_config(CFG, ROOT) == []
    s = reply_schema(CFG)
    assert list(s["properties"]) == ["feel", "action", "comm"] and s["required"] == ["feel", "action", "comm"]
    text = system_prompt(_p(), CFG, load_content(CFG, ROOT))
    assert '"think"' not in text and '"feel": "what you feel right now' in text
    assert "think" in reply_schema(BASE)["properties"]


def test_reply_without_think_is_accepted_and_a_stray_think_ignored():
    p = _p()
    st = GameState(8, 21, {p.id: p})
    raw = {"feel": "f", "action": {"type": "stand"}, "comm": {"type": "none"}}
    v = referee(p, Reply(raw), st, CFG, {})
    assert v.rejections == [] and v.think is None
    v = referee(p, Reply({**raw, "think": "hidden"}), st, CFG, {})
    assert v.think is None
    assert referee(p, Reply(raw), st, BASE, {}).rejections == [{"level": "reply", "reason": "think missing"}]


def test_think_limit_needs_think():
    bad = CFG.model_copy(update={"prompt": CFG.prompt.model_copy(update={"think_max_words": 60})})
    assert "prompt.think_max_words needs prompt.think" in check_config(bad, ROOT)
