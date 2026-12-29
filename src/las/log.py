"""The game log: one JSON object per line (spec section 16)."""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, Callable


def _default(o: Any):
    if hasattr(o, "to_dict"):
        return o.to_dict()
    if isinstance(o, (set, frozenset)):
        return sorted(o)
    if isinstance(o, Path):
        return str(o)
    raise TypeError(f"not JSON serialisable: {type(o).__name__}")


def dumps(obj: Any) -> str:
    return json.dumps(obj, default=_default, ensure_ascii=False)


class GameLog:
    """Appends records to log.jsonl. Every record has type, turn and ts; ts is the only non-deterministic field."""

    def __init__(self, path: Path, clock: Callable[[], float] = time.time):
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._f = open(path, "w", encoding="utf-8")
        self._clock = clock

    def write(self, type_: str, turn: int, **fields: Any) -> None:
        rec = {"type": type_, "turn": turn, "ts": round(self._clock(), 3), **fields}
        self._f.write(dumps(rec) + "\n")
        self._f.flush()

    def close(self) -> None:
        self._f.close()


def read_log(path: Path) -> list[dict]:
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]
