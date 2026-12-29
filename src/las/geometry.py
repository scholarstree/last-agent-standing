"""Directions, distances and compass bearings on the grid (spec sections 4 and 12)."""
from __future__ import annotations

import math

Pos = tuple[int, int]

# N = row +1, S = row -1, E = column +1, W = column -1.
DIRS: dict[str, Pos] = {
    "N": (0, 1),
    "NE": (1, 1),
    "E": (1, 0),
    "SE": (1, -1),
    "S": (0, -1),
    "SW": (-1, -1),
    "W": (-1, 0),
    "NW": (-1, 1),
}
DIR_NAMES = list(DIRS)
OPPOSITE = {"N": "S", "NE": "SW", "E": "W", "SE": "NW", "S": "N", "SW": "NE", "W": "E", "NW": "SE"}

# Compass order by angle, counter-clockwise from E (math convention, +y = N).
_BY_ANGLE = ["E", "NE", "N", "NW", "W", "SW", "S", "SE"]


def step(pos: Pos, d: str, n: int = 1) -> Pos:
    dx, dy = DIRS[d]
    return (pos[0] + dx * n, pos[1] + dy * n)


def king(a: Pos, b: Pos) -> int:
    return max(abs(a[0] - b[0]), abs(a[1] - b[1]))


def direction(frm: Pos, to: Pos) -> str:
    """8-way compass direction from `frm` to `to`, by angle (45-degree sectors centred on each direction)."""
    dx, dy = to[0] - frm[0], to[1] - frm[1]
    if dx == 0 and dy == 0:
        raise ValueError("direction to the same cell")
    ang = math.degrees(math.atan2(dy, dx)) % 360.0
    return _BY_ANGLE[int(((ang + 22.5) % 360.0) // 45.0)]


def band(dist: int, bands: dict[str, tuple[int, int]]) -> str:
    for name, (lo, hi) in bands.items():
        if lo <= dist <= hi:
            return name
    # Beyond every band: use the last (farthest) one.
    return list(bands)[-1]


def blocks_sight(eye: tuple[float, float], target: Pos, body: Pos, radius: float) -> bool:
    """Does a disc of `radius` at `body`'s centre cut the segment eye -> target, strictly between them?

    Exact geometry: the closest point of the segment to the body must lie inside the segment's open
    interior (not at either end) and within `radius` of the body's centre."""
    ex, ey = eye
    tx, ty = target
    bx, by = body
    dx, dy = tx - ex, ty - ey
    seg2 = dx * dx + dy * dy
    if seg2 == 0:
        return False
    t = ((bx - ex) * dx + (by - ey) * dy) / seg2
    if not 0.0 < t < 1.0:
        return False
    cx, cy = ex + t * dx, ey + t * dy
    return (bx - cx) ** 2 + (by - cy) ** 2 < radius * radius
