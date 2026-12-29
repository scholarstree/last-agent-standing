"""Same config and seed with scripted players give byte-identical logs, ignoring ts (spec section 19)."""
from __future__ import annotations

import json

import pytest

from helpers import pilot_cfg, run_scripted


def _strip_ts(path) -> list[str]:
    out = []
    for line in path.read_text(encoding="utf-8").splitlines():
        rec = json.loads(line)
        rec.pop("ts")
        out.append(json.dumps(rec, ensure_ascii=False))
    return out


@pytest.mark.parametrize("kind", ["random", "forward", "oracle", "stand"])
def test_byte_identical(tmp_path, kind):
    cfg = pilot_cfg()
    run_scripted(cfg, tmp_path / "a", kind, clock=lambda: 1.0)
    run_scripted(cfg, tmp_path / "b", kind, clock=lambda: 2.0)
    a = (tmp_path / "a" / "log.jsonl").read_bytes().replace(b'"ts": 1.0', b"")
    b = (tmp_path / "b" / "log.jsonl").read_bytes().replace(b'"ts": 2.0', b"")
    assert a == b
    assert _strip_ts(tmp_path / "a" / "log.jsonl") == _strip_ts(tmp_path / "b" / "log.jsonl")


def test_different_seed_differs(tmp_path):
    cfg = pilot_cfg()
    run_scripted(cfg, tmp_path / "a", "random")
    run_scripted(cfg.model_copy(update={"seed": cfg.seed + 1}), tmp_path / "b", "random")
    assert _strip_ts(tmp_path / "a" / "log.jsonl") != _strip_ts(tmp_path / "b" / "log.jsonl")
