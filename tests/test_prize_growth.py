"""prize.tell_growth: the briefing says each death adds to the prize (docs/decisions.md 115)."""
from __future__ import annotations

from helpers import ROOT
from las.config import check_config, load_episode
from las.content import load_content
from las.model import Player
from las.prompts import system_prompt

BASE = load_episode(ROOT / "config" / "baseline-v3-20.yaml")
ON = BASE.model_copy(update={"prize": BASE.prize.model_copy(update={"tell_growth": True})})
LINE = "Every player who dies adds $100,000 to the prize."


def _prompt(cfg):
    c = cfg.cast[0]
    return system_prompt(Player(c.id, c.profile, c.model, c.persona, (0, 0), 4), cfg, load_content(cfg, ROOT))


def test_growth_line_only_when_on():
    assert check_config(ON, ROOT) == []
    on, off = _prompt(ON), _prompt(BASE)
    assert LINE not in off and on.replace(" " + LINE, "") == off
    assert on.index("divided equally") < on.index(LINE)
