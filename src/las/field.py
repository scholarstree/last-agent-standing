"""Start placement and field edges (spec section 4)."""
from __future__ import annotations

import random

from .config import EpisodeConfig
from .geometry import Pos, king


def watcher_pos(cfg: EpisodeConfig) -> Pos:
    return (cfg.field.width // 2, cfg.field.height)


def start_positions(cfg: EpisodeConfig, rng: random.Random) -> dict[str, Pos]:
    f = cfg.field
    ids = sorted(c.id for c in cfg.cast)
    if f.start_placement == "manual":
        return {i: tuple(f.manual_starts[i]) for i in ids}
    cells = [(x, y) for y in range(f.start_zone_rows) for x in range(f.width)]
    need = f.start_min_gap + 1
    for _ in range(1000):
        rng.shuffle(cells)
        picked: list[Pos] = []
        for c in cells:
            if all(king(c, p) >= need for p in picked):
                picked.append(c)
                if len(picked) == len(ids):
                    return dict(zip(ids, picked))
    raise RuntimeError("could not place players in the start zone")
