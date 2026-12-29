"""Shared helpers for engine-level tests: run a scripted game into a temp folder."""
from __future__ import annotations

import asyncio
import random
from pathlib import Path

from las.config import load_episode, load_run
from las.game import GameMaster
from las.log import read_log
from las.players import ScriptedPlayer, load_script
from las.rng import make_rngs

ROOT = Path(__file__).resolve().parent.parent


def pilot_cfg(**field_updates):
    cfg = load_episode(ROOT / "config" / "archive" / "pilot-01.yaml")
    if field_updates:
        cfg = cfg.model_copy(update={"field": cfg.field.model_copy(update=field_updates)})
    return cfg


def run_scripted(cfg, out: Path, kind: str = "stand", script_path: str | None = None, clock=None) -> list[dict]:
    run_cfg = load_run(ROOT / "config" / "run.yaml")
    script = load_script(script_path) if script_path else None
    srng = make_rngs(cfg.seed)["scripted"]
    agents = {}
    for c in sorted(cfg.cast, key=lambda c: c.id):
        child = random.Random(srng.getrandbits(64))
        agents[c.id] = ScriptedPlayer("script" if script else kind, child, script)
    gm = GameMaster(cfg, run_cfg, ROOT, out, agents, clock=clock)
    asyncio.run(gm.run())
    return read_log(out / "log.jsonl")
