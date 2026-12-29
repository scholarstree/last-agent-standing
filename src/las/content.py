"""Loads the text the engine uses: personas, briefing, Host wording, perception wording, falls."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import yaml

from .config import EpisodeConfig


@dataclass(frozen=True)
class Content:
    briefing: str
    announcements: dict
    perception: dict
    wording: dict
    falls: list[str]
    personas: dict[str, str]  # by player id, verbatim file text
    goal: str = ""            # the YOUR GOAL text, when prompt.goal_file is set
    lobby: Optional[dict] = None  # lobby wording, when the episode has a lobby
    actions: Optional[dict] = None  # the "each turn" section, when prompt.actions_file is set
    pre_lobby: Optional[dict] = None  # the waiting room's wording, when pre_lobby is set (decisions 100)
    vote: Optional[dict] = None  # the vote's wording, when vote is set (decisions 121)
    carry: Optional[dict] = None  # the header for notes from the last game's vote (decisions 126)
    vote_room: Optional[dict] = None  # the room before the vote, when vote.talk is set (decisions 122)


def _yaml(path: Path) -> dict:
    with open(path, encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def _text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def load_content(cfg: EpisodeConfig, root: Path) -> Content:
    falls = [ln.strip() for ln in _text(root / cfg.falls_file).splitlines() if ln.strip()]
    return Content(
        briefing=_text(root / cfg.announcements.briefing_file).strip(),
        announcements=_yaml(root / cfg.announcements.wording_file),
        perception=_yaml(root / cfg.perception_wording_file),
        wording=_yaml(root / cfg.engine_wording_file),
        falls=falls,
        personas={c.id: _text(root / c.persona).rstrip("\n") for c in cfg.cast},
        goal=_text(root / cfg.prompt.goal_file).strip() if cfg.prompt.goal_file else "",
        lobby=_yaml(root / cfg.lobby.wording_file) if cfg.lobby else None,
        actions=_yaml(root / cfg.prompt.actions_file) if cfg.prompt.actions_file else None,
        pre_lobby=_yaml(root / cfg.pre_lobby.wording_file) if cfg.pre_lobby else None,
        vote=_yaml(root / cfg.vote.wording_file) if cfg.vote else None,
        carry=_yaml(root / cfg.carry_notes.wording_file) if cfg.carry_notes else None,
        vote_room=_yaml(root / cfg.vote.talk.wording_file) if cfg.vote and cfg.vote.talk else None,
    )
