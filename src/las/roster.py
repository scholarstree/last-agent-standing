"""The roster: what carries between episodes (docs/decisions.md 49). For now, each player's health and whether it lives.

One JSON file, read before an episode and written after it. Health never rises during an episode;
between episodes a surviving player rests and gains `health.rest_recovers`, up to `health.max`.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Optional

from .config import EpisodeConfig, HealthCfg


class RosterError(Exception):
    pass


def roster_path(cfg: EpisodeConfig, root: Path) -> Optional[Path]:
    if cfg.health is None or not cfg.health.roster_file:
        return None
    return (root / cfg.health.roster_file).resolve()


def load_roster(path: Optional[Path]) -> dict:
    if path is None or not path.is_file():
        return {"players": {}}
    return json.loads(path.read_text(encoding="utf-8"))


def starting_health(cfg: EpisodeConfig, roster: dict) -> dict[str, dict]:
    """pid -> {"start": health, "carried": bool}. Refuses a cast member the roster lists as eliminated."""
    hp = cfg.health
    out: dict[str, dict] = {}
    dead = []
    for c in cfg.cast:
        rec = roster["players"].get(c.id)
        if rec is None:
            out[c.id] = {"start": hp.start, "carried": False}
        elif rec.get("status") == "eliminated":
            dead.append(f"{c.id} (eliminated in {rec.get('episode')})")
        else:
            out[c.id] = {"start": min(hp.max, rec["health"]), "carried": True}
    if dead:
        raise RosterError("the roster lists these players as eliminated: " + ", ".join(dead)
                          + ". Remove them from the cast or edit the roster file.")
    return out


def rested(health: int, hp: HealthCfg) -> int:
    return min(hp.max, health + hp.rest_recovers)


def update_roster(path: Path, roster: dict, episode: str, run_dir: Path, players: dict, hp: HealthCfg) -> dict:
    """Write each player's state after the episode: survivors rest; the eliminated stay eliminated."""
    for pid, p in sorted(players.items()):
        if p.status == "eliminated":
            rec = {"status": "eliminated", "health": 0}
        else:
            rec = {"status": "alive", "health": rested(p.health, hp), "health_end": p.health}
        roster["players"][pid] = {**rec, "episode": episode, "run": run_dir.name}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(roster, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return roster
