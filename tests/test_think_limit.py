"""Thoughts cut at prompt.think_max_words, stated in the reply format (docs/decisions.md 80)."""
from __future__ import annotations

from helpers import ROOT
from las.config import check_config, load_episode
from las.content import load_content
from las.model import GameState, Player, Reply
from las.prompts import system_prompt
from las.referee import referee

CFG = load_episode(ROOT / "config" / "archive" / "pilot-32.yaml")


def _p():
    c = CFG.cast[0]
    return Player(c.id, c.profile, c.model, c.persona, (3, 2), 4)


def test_configs_and_reply_format():
    for n in (32, 33):
        assert check_config(load_episode(ROOT / "config" / "archive" / f"pilot-{n}.yaml"), ROOT) == []
    text = system_prompt(_p(), CFG, load_content(CFG, ROOT))
    assert '"think": "your private thoughts, at most 60 words"' in text and "{think_max}" not in text
    assert text.index('"type": "push_through"') < text.index('"type": "push",')


def test_long_thought_is_cut_and_short_one_kept():
    p = _p()
    st = GameState(8, 12, {p.id: p})
    long = " ".join(f"w{i}" for i in range(100))
    raw = {"feel": "f", "think": long, "action": {"type": "stand"}, "comm": {"type": "none"}}
    v = referee(p, Reply(raw), st, CFG, {})
    assert len(v.think.split()) == 60 and v.think_truncated_from == 100 and v.to_dict()["think_truncated_from"] == 100
    raw["think"] = "short"
    v = referee(p, Reply(raw), st, CFG, {})
    assert v.think == "short" and "think_truncated_from" not in v.to_dict()
    old = load_episode(ROOT / "config" / "archive" / "pilot-30.yaml")
    raw["think"] = long
    assert referee(p, Reply(raw), st, old, {}).think == long
