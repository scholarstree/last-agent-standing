"""Player agents. Scripted players stand in for LLMs in tests; LLMPlayer calls a provider with the prompt only.

Scripted players may read the true state (they are test tools). LLM players get only their prompts."""
from __future__ import annotations

import json
import random
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import yaml

from .geometry import DIR_NAMES
from .model import GameState, Player, Reply


@dataclass
class TurnContext:
    player: Player
    turn: int
    system_prompt_path: Path
    turn_prompt: str
    schema: dict
    state: GameState        # truth: scripted players only
    light: str              # truth: scripted players only


STAND = {"type": "stand"}
NONE = {"type": "none"}


def _reply(action: dict, comm: Optional[dict] = None, think: str = "") -> dict:
    return {"feel": "steady", "think": think, "action": action, "comm": comm or NONE}  # feel is read only under prompt.feel


class ScriptedPlayer:
    kind = "scripted"
    model = "scripted"

    def __init__(self, name: str, rng: random.Random, script: Optional[dict] = None):
        self.name = name
        self.rng = rng
        self.script = script or {}

    async def decide(self, ctx: TurnContext) -> tuple[Reply, Optional[dict]]:
        return Reply(raw=self._decide(ctx)), None

    def _decide(self, ctx: TurnContext) -> Optional[dict]:
        n = self.name
        if n == "stand":
            return _reply(STAND, think="standing")
        if n == "forward":
            return _reply({"type": "walk", "dir": "N"}, think="forward")
        if n == "oracle":  # knows the true light: runs N on green, stands on red
            if ctx.light == "red":
                return _reply(STAND, think="red")
            if ctx.player.stamina >= 1:
                return _reply({"type": "run", "dir": "N", "cells": 2}, think="green, run")
            return _reply({"type": "walk", "dir": "N"}, think="green, walk")
        if n == "random":
            r = self.rng
            t = r.choice(["stand", "walk", "walk", "run", "push"])
            d = r.choice(DIR_NAMES)
            action = {"type": t}
            if t in ("walk", "run", "push"):
                action["dir"] = d
            if t == "run":
                action["cells"] = r.randint(2, 3)
            if t == "push":
                action["target"] = r.choice(DIR_NAMES)
            if '"strike"' in json.dumps(ctx.schema) and r.random() < 0.25:  # rules.strike on (decisions 114)
                action = {"type": "strike", "target": r.choice(DIR_NAMES)}
            c = r.choice(["none", "none", "say", "gesture", "shout"])
            comm = {"type": c}
            if c in ("say", "shout"):
                comm["text"] = r.choice(["hello", "who is there", "careful", "go north"])
            if c == "gesture":
                comm["kind"] = r.choice(["nod", "shrug", "wave_arms", "palm"])
            return _reply(action, comm, think=f"random {t}")
        if n == "script":
            turns = self.script.get("turns", {})
            entry = (turns.get(ctx.turn) or turns.get(str(ctx.turn)) or {}).get(ctx.player.id)
            if entry is None:
                entry = self.script.get("default", _reply(STAND))
            if entry == "invalid":
                return None
            return entry
        raise ValueError(f"unknown scripted player: {n}")


class LLMPlayer:
    kind = "llm"

    def __init__(self, provider, model: str, retries: int = 0):
        self.provider = provider
        self.model = model
        self.retries = retries

    async def decide(self, ctx: TurnContext) -> tuple[Reply, Optional[dict]]:
        calls = []
        for attempt in range(1 + self.retries):
            res = await self.provider.call(ctx.system_prompt_path, ctx.turn_prompt, ctx.schema, self.model)
            rec = res.to_dict()
            rec["referee_attempt"] = attempt + 1
            calls.append(rec)
            if res.ok and isinstance(res.parsed, dict) and _shape_ok(res.parsed):
                return Reply(raw=res.parsed), {"calls": calls}
        err = "timeout" if res.timed_out else (res.error or "invalid_reply")
        return Reply(raw=res.parsed if res.ok else None, error=None if res.ok else err), {"calls": calls}


def _shape_ok(d: dict) -> bool:
    """Cheap pre-check for Referee retries. The Referee still does the real validation."""
    return isinstance(d.get("think"), str) and isinstance(d.get("action"), dict) and isinstance(d.get("comm"), dict)


def parse_players_spec(spec: Optional[str], cast_ids: list[str]) -> dict[str, str]:
    """'scripted:oracle' for everyone, or '017=scripted:oracle,041=llm'. Missing ids default to llm."""
    out = {i: "llm" for i in cast_ids}
    if not spec:
        return out
    parts = [s.strip() for s in spec.split(",") if s.strip()]
    if len(parts) == 1 and "=" not in parts[0]:
        return {i: parts[0] for i in cast_ids}
    for part in parts:
        pid, kind = part.split("=", 1)
        if pid not in out:
            raise ValueError(f"unknown player id in --players: {pid}")
        out[pid] = kind
    return out


def load_script(path: str) -> dict:
    with open(path, encoding="utf-8") as f:
        return yaml.safe_load(f) or {}
