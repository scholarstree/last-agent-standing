"""The Referee: checks a player's raw reply and passes or blocks parts of it (spec sections 8 and 9).

The Referee never rewrites, truncates or explains. Blocked parts become stand / none, and every
failure is recorded in Verdict.rejections. Players are never told about rejections.
"""
from __future__ import annotations

import re
from typing import Any, Optional

from .config import EpisodeConfig
from .geometry import DIRS, king, step
from .model import Action, Comm, GameState, Player, Reply, Verdict

# Verbatim from pilot-spec.md section 8 "Reply format" (passed to claude -p --json-schema).
REPLY_SCHEMA: dict = {
    "type": "object",
    "properties": {
        "think": {"type": "string"},
        "action": {
            "type": "object",
            "properties": {
                "type": {"enum": ["stand", "walk", "run", "push"]},
                "dir": {"enum": ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]},
                "cells": {"type": "integer"},
                "target": {"type": "string"},
            },
            "required": ["type"],
        },
        "comm": {
            "type": "object",
            "properties": {
                "type": {"enum": ["none", "say", "whisper", "shout", "gesture"]},
                "text": {"type": "string"},
                "to": {"type": "string"},
                "kind": {
                    "enum": [
                        "point", "point_at", "beckon", "wave_away", "palm", "wave_arms",
                        "thumbs_up", "thumbs_down", "nod", "shake_head", "shrug",
                        "finger_to_lips", "touch_eyes", "touch_ears",
                    ]
                },
                "target": {"type": "string"},
                "dir": {"enum": ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]},
            },
            "required": ["type"],
        },
    },
    "required": ["think", "action", "comm"],
}


def _target_schema(cfg: EpisodeConfig) -> dict:
    """A player number in the cast's id form (never the ids themselves), a direction, or a voice name."""
    lens = sorted({len(c.id) for c in cfg.cast})
    num = "|".join(f"[0-9]{{{n}}}" for n in lens) if all(c.id.isdigit() for c in cfg.cast) else ".+"
    return {"type": "string", "pattern": f"^({num}|{'|'.join(DIR_NAMES)}|Voice [A-Z]{{1,2}})$"}


def strict_reply_schema(cfg: EpisodeConfig) -> dict:
    """One shape per action and per communication, every field it needs required (decisions 81).
    It only rules out malformed replies; the Referee still checks range, adjacency and the rest."""
    d = {"enum": list(DIR_NAMES)}
    tgt = _target_schema(cfg)

    def obj(props: dict, required: list[str]) -> dict:
        return {"type": "object", "properties": props, "required": required, "additionalProperties": False}

    acts = [obj({"type": {"const": "stand"}}, ["type"]),
            obj({"type": {"const": "walk"}, "dir": d}, ["type", "dir"]),
            obj({"type": {"const": "run"}, "dir": d, "cells": {"enum": list(range(2, cfg.movement.max_run + 1))}},
                ["type", "dir", "cells"]),
            obj({"type": {"enum": [t for t in action_types(cfg) if t in GRAB_DIR]}, "target": tgt, "dir": d},
                ["type", "target", "dir"])]
    only = [t for t in action_types(cfg) if t in GRAB_ONLY]
    if only:
        acts.append(obj({"type": {"enum": only}, "target": tgt}, ["type", "target"]))
    step2 = [t for t in action_types(cfg) if t in STEP2]
    if step2:
        acts.append(obj({"type": {"enum": step2}, "dir": d}, ["type", "dir"]))
    text = {"type": "string", "minLength": 1}
    comms = [obj({"type": {"const": "none"}}, ["type"]),
             *([obj({"type": {"const": "say"}, "to": tgt, "text": text}, ["type", "text"]),
                obj({"type": {"const": "shout"}, "text": text}, ["type", "text"])] if cfg.rules.say_to else
               [obj({"type": {"enum": ["say", "shout"]}, "text": text}, ["type", "text"])]),
             obj({"type": {"const": "whisper"}, "to": tgt, "text": text}, ["type", "to", "text"])]
    by_mode: dict[str, list[str]] = {}
    for g, mode in GESTURES.items():
        by_mode.setdefault(mode, []).append(g)
    for mode, kinds in by_mode.items():
        base = {"type": {"const": "gesture"}, "kind": {"enum": kinds}}
        if mode == "required_dir":
            comms.append(obj({**base, "dir": d}, ["type", "kind", "dir"]))
        elif mode == "required_player":
            comms.append(obj({**base, "target": tgt}, ["type", "kind", "target"]))
        elif mode == "optional_player":
            comms.append(obj({**base, "target": tgt}, ["type", "kind"]))
        else:
            comms.append(obj(base, ["type", "kind"]))
    props: dict = {}
    if cfg.prompt.feel:
        props["feel"] = {"type": "string"}
    if cfg.prompt.think:
        props["think"] = {"type": "string"}
    if cfg.prompt.react:
        props["react"] = {"enum": [*cfg.prompt.react, "none"]}
    props.update(action={"anyOf": acts}, comm={"anyOf": comms})
    return {"type": "object", "properties": props, "required": list(props)}


def reply_schema(cfg: EpisodeConfig) -> dict:
    """REPLY_SCHEMA, with a private "feel" string first under prompt.feel (decisions 66)
    and "push_through" among the action types under rules.push_through (decisions 75).
    prompt.strict_schema: strict_reply_schema instead (decisions 81)."""
    if cfg.prompt.strict_schema:
        return strict_reply_schema(cfg)
    if not cfg.prompt.think:
        raise ValueError("prompt.think off needs prompt.strict_schema")
    if not cfg.prompt.feel and action_types(cfg) == ACTION_TYPES:
        return REPLY_SCHEMA
    props = dict(REPLY_SCHEMA["properties"])
    if action_types(cfg) != ACTION_TYPES:
        act = props["action"]
        props["action"] = {**act, "properties": {**act["properties"], "type": {"enum": list(action_types(cfg))}}}
    if not cfg.prompt.feel:
        return {**REPLY_SCHEMA, "properties": props}
    return {**REPLY_SCHEMA, "properties": {"feel": {"type": "string"}, **props},
            "required": ["feel", *REPLY_SCHEMA["required"]]}

# Gesture kind -> how its target is handled (spec section 8 gesture table).
GESTURES: dict[str, str] = {
    "point": "required_dir",
    "point_at": "required_player",
    "beckon": "optional_player",
    "wave_away": "optional_player",
    "palm": "optional_player",
    "wave_arms": "none",
    "thumbs_up": "optional_player",
    "thumbs_down": "optional_player",
    "nod": "optional_player",
    "shake_head": "optional_player",
    "shrug": "none",
    "finger_to_lips": "optional_player",
    "touch_eyes": "none",
    "touch_ears": "none",
}

ACTION_TYPES = ("stand", "walk", "run", "push")


def down_on(cfg: EpisodeConfig) -> bool:
    """Players can end up on the ground (decisions 83)."""
    return cfg.rules.hit or cfg.rules.knockdown


def action_types(cfg: EpisodeConfig) -> tuple[str, ...]:
    r = cfg.rules
    extra = [t for t, on in (("push_through", r.push_through), ("pull", r.pull), ("swap", r.swap), ("hit", r.hit),
                             ("slip_past", r.slip_past), ("jump", down_on(cfg)), ("strike", r.strike)) if on]
    return ACTION_TYPES + tuple(extra)


GRAB_DIR = ("push", "push_through", "pull")   # target and dir
GRAB_ONLY = ("swap", "hit", "strike")         # target only (strike: decisions 114)
STEP2 = ("slip_past", "jump")                 # dir only: 2 cells, over the player next to you
COMM_TYPES = ("none", "say", "whisper", "shout", "gesture")
DIR_NAMES = tuple(DIRS)
_VOICE_RE = re.compile(r"\s*voice\s+([A-Za-z])\s*", re.IGNORECASE)


def _is_int(x: Any) -> bool:
    return isinstance(x, int) and not isinstance(x, bool)


def _in(x: Any, options) -> bool:
    """Enum membership that never raises on unhashable JSON values."""
    return isinstance(x, str) and x in options


def _norm_tags(voice_tags: dict[str, str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for k, v in voice_tags.items():
        m = _VOICE_RE.fullmatch(str(k))
        out[f"Voice {m.group(1).upper()}" if m else str(k)] = v
    return out


def resolve_target(sender: Player, s: str, state: GameState, cfg: EpisodeConfig,
                   voice_tags: dict[str, str]) -> Optional[str]:
    """Return the player id named by target string s, or None.

    Order: (1) player number, visible to the sender; (2) 'Voice X' from the sender's tags;
    (3) a direction name, meaning the on-field occupant of the adjacent cell.
    Uses start-of-turn positions in `state`.
    """
    if not isinstance(s, str):
        return None
    t = s.strip()

    if t in state.players:
        other = state.players[t]
        if (other.status == "on_field" and other.id != sender.id and sender.sees
                and king(sender.pos, other.pos) <= cfg.perception.sight_range):
            return other.id
        # decisions 104: with named speakers a number is known by voice too, so it can be used within hearing range
        if (cfg.perception.name_speakers and other.status == "on_field" and other.id != sender.id
                and king(sender.pos, other.pos) <= cfg.perception.say_range):
            return other.id
        return None

    m = _VOICE_RE.fullmatch(t)
    if m:
        pid = _norm_tags(voice_tags).get(f"Voice {m.group(1).upper()}")
        if pid is None or pid not in state.players:
            return None
        other = state.players[pid]
        if other.status == "on_field" and other.id != sender.id:
            return other.id
        return None

    d = t.upper()
    if d in DIRS:
        occ = state.occupant(step(sender.pos, d))
        if occ is not None and occ.id != sender.id:
            return occ.id
    return None


def _reply_reasons(reply: Reply, feel: bool = False, types: tuple[str, ...] = ACTION_TYPES,
                   think: bool = True) -> list[str]:
    """Reply-level schema check. Returns every failure found (empty list = valid)."""
    if reply.error is not None:
        return [f"error: {reply.error}"]
    raw = reply.raw
    if not isinstance(raw, dict):
        return ["reply is not a JSON object"]

    reasons: list[str] = []
    if feel and "feel" not in raw:
        reasons.append("feel missing")
    elif feel and not isinstance(raw["feel"], str):
        reasons.append("feel not a string")
    if not think:
        pass
    elif "think" not in raw:
        reasons.append("think missing")
    elif not isinstance(raw["think"], str):
        reasons.append("think not a string")

    if "action" not in raw:
        reasons.append("action missing")
    elif not isinstance(raw["action"], dict):
        reasons.append("action not an object")
    else:
        act = raw["action"]
        if "type" not in act:
            reasons.append("action.type missing")
        elif not _in(act["type"], types):
            reasons.append(f"action.type invalid: {act['type']!r}")
        if "dir" in act and not _in(act["dir"], DIR_NAMES):
            reasons.append(f"action.dir invalid: {act['dir']!r}")
        if "cells" in act and not _is_int(act["cells"]):
            reasons.append("action.cells not an integer")
        if "target" in act and not isinstance(act["target"], str):
            reasons.append("action.target not a string")

    if "comm" not in raw:
        reasons.append("comm missing")
    elif not isinstance(raw["comm"], dict):
        reasons.append("comm not an object")
    else:
        com = raw["comm"]
        if "type" not in com:
            reasons.append("comm.type missing")
        elif not _in(com["type"], COMM_TYPES):
            reasons.append(f"comm.type invalid: {com['type']!r}")
        for key in ("text", "to", "target"):
            if key in com and not isinstance(com[key], str):
                reasons.append(f"comm.{key} not a string")
        if "kind" in com and not _in(com["kind"], GESTURES):
            reasons.append(f"comm.kind invalid: {com['kind']!r}")
        if "dir" in com and not _in(com["dir"], DIR_NAMES):
            reasons.append(f"comm.dir invalid: {com['dir']!r}")
    return reasons


def _check_action(player: Player, act: dict, state: GameState, cfg: EpisodeConfig,
                  voice_tags: dict[str, str]) -> tuple[Action, int, list[str]]:
    """Returns (accepted action, run cost, reasons). Any reason means stand."""
    kind = act["type"]
    d = act.get("dir")
    reasons: list[str] = []
    action = Action(kind, dir=d)
    cost = 0

    if kind == "stand":
        return Action("stand"), 0, []

    if kind in ("walk", "run", *GRAB_DIR, *STEP2) and d is None:
        reasons.append(f"{kind} needs dir")

    if kind == "run":
        cells = act.get("cells")
        if cells is None:
            reasons.append("run needs cells")
        elif not 2 <= cells <= cfg.movement.max_run:
            reasons.append(f"run cells {cells} outside 2..{cfg.movement.max_run}")
        else:
            cost = cfg.movement.run_cost_per_extra_cell * (cells - 1) if cfg.stamina.enabled else 0
            if cost > player.stamina:
                reasons.append("not enough stamina")
        action.cells = cells

    elif kind in (*GRAB_DIR, *GRAB_ONLY):
        tgt = act.get("target")
        if tgt is None:
            reasons.append("push needs target")
        else:
            pid = resolve_target(player, tgt, state, cfg, voice_tags)
            if pid is None:
                reasons.append("push target cannot be resolved")
            elif king(player.pos, state.players[pid].pos) != 1:
                reasons.append("push target not adjacent")
            else:
                action.target, action.target_id = tgt, pid

    if reasons:
        return Action("stand"), 0, reasons
    return action, cost, []


def speech_stamina(words: int, cost) -> int:
    extra = max(0, words - cost.free)
    return -(-extra // cost.per_stamina)


def truncate_words(text: str, limit: int) -> str:
    """The text up to the end of its `limit`-th word, as written; everything after is cut (speech_overflow: truncate)."""
    words = list(re.finditer(r"\S+", text))
    return text[:words[limit - 1].end()] if len(words) > limit else text


def _check_comm(player: Player, com: dict, state: GameState, cfg: EpisodeConfig,
                voice_tags: dict[str, str]) -> tuple[Comm, list[str]]:
    kind = com["type"]
    if kind == "none":
        return Comm("none"), []

    reasons: list[str] = []
    truncated_from = None

    if kind in ("say", "whisper", "shout"):
        if not player.speaks:
            reasons.append(f"{kind} not allowed for profile {player.profile}")
        text = com.get("text")
        if not isinstance(text, str) or not text.strip():
            reasons.append("text empty")
        else:
            limit = getattr(cfg.speech_limits, kind)
            n = len(text.split())
            if n > limit:
                if cfg.speech_overflow == "truncate":
                    text, truncated_from = truncate_words(text, limit), n
                else:
                    reasons.append(f"{n} words exceeds {kind} limit of {limit}")

        if kind == "whisper":
            to = com.get("to")
            to_id = None
            if to is None:
                reasons.append("whisper needs to")
            else:
                to_id = resolve_target(player, to, state, cfg, voice_tags)
                if to_id is None:
                    reasons.append("whisper target cannot be resolved")
                elif king(player.pos, state.players[to_id].pos) > cfg.perception.whisper_range:
                    reasons.append("whisper target out of range")
            if reasons:
                return Comm("none"), reasons
            return Comm("whisper", text=text, to=to, to_id=to_id, truncated_from=truncated_from), []

        if reasons:
            return Comm("none"), reasons
        if kind == "say" and cfg.rules.say_to and com.get("to"):  # decisions 102: say addressed to someone
            to_id = resolve_target(player, com["to"], state, cfg, voice_tags)
            if to_id is None:  # an unknown addressee doesn't stop the words: they are said to nobody in particular
                return Comm("say", text=text, truncated_from=truncated_from), ["say addressee cannot be resolved"]
            return Comm("say", text=text, to=com["to"], to_id=to_id, truncated_from=truncated_from), []
        return Comm(kind, text=text, truncated_from=truncated_from), []

    # gesture
    g = com.get("kind")
    if g is None:
        return Comm("none"), ["gesture needs kind"]
    mode = GESTURES[g]

    if mode == "required_dir":
        d = com.get("dir")
        if d is None:
            return Comm("none"), ["point needs dir"]
        return Comm("gesture", kind=g, dir=d), []

    if mode == "required_player":
        tgt = com.get("target")
        if tgt is None:
            return Comm("none"), [f"{g} needs target"]
        tid = resolve_target(player, tgt, state, cfg, voice_tags)
        if tid is None:
            return Comm("none"), [f"{g} target cannot be resolved"]
        return Comm("gesture", kind=g, target=tgt, target_id=tid), []

    if mode == "optional_player" and "target" in com:
        tgt = com["target"]
        tid = resolve_target(player, tgt, state, cfg, voice_tags)
        if tid is None:
            return Comm("none"), [f"{g} target cannot be resolved"]
        return Comm("gesture", kind=g, target=tgt, target_id=tid), []

    return Comm("gesture", kind=g), []


def referee(player: Player, reply: Reply, state: GameState, cfg: EpisodeConfig,
            voice_tags: dict[str, str]) -> Verdict:
    raw = reply.raw if isinstance(reply.raw, dict) else None
    think = (raw.get("think") if cfg.prompt.think and raw is not None and isinstance(raw.get("think"), str)
             else None)
    think_from = None
    lim = cfg.prompt.think_max_words
    if think is not None and lim is not None and len(think.split()) > lim:  # decisions 80; the call keeps the full text
        think_from, think = len(think.split()), truncate_words(think, lim)
    feel = raw.get("feel") if cfg.prompt.feel and raw is not None and isinstance(raw.get("feel"), str) else None
    react = raw.get("react") if cfg.prompt.react and raw is not None else None  # decisions 88: unknown or "none" -> none
    react = react if react in cfg.prompt.react else None
    submitted_action = raw.get("action") if raw is not None and isinstance(raw.get("action"), dict) else None
    submitted_comm = raw.get("comm") if raw is not None and isinstance(raw.get("comm"), dict) else None

    reply_reasons = _reply_reasons(reply, cfg.prompt.feel, action_types(cfg), cfg.prompt.think)
    if reply_reasons:
        return Verdict(
            player=player.id,
            action=Action("stand"),
            comm=Comm("none"),
            submitted_action=submitted_action,
            submitted_comm=submitted_comm,
            think=think,
            think_truncated_from=think_from,
            feel=feel,
            react=react,
            rejections=[{"level": "reply", "reason": r} for r in reply_reasons],
            run_cost=0,
        )

    action, run_cost, action_reasons = _check_action(
        player, raw["action"], state, cfg, voice_tags)
    comm, comm_reasons = _check_comm(player, raw["comm"], state, cfg, voice_tags)

    speech_cost = 0
    sc = cfg.speech_cost
    if sc and comm.type in ("say", "whisper", "shout"):
        if comm.truncated_from is not None:
            comm.cut = "limit"
        c = getattr(sc, comm.type)
        n = len(comm.text.split())
        speech_cost = speech_stamina(n, c)
        budget = max(0, player.stamina - run_cost)  # the action is paid first (decisions 60)
        if speech_cost > budget:
            # Out of breath: only the words it can afford are heard, the rest is cut (decisions 61).
            comm.text = truncate_words(comm.text, c.free + budget * c.per_stamina)
            comm.truncated_from = comm.truncated_from or n
            comm.cut = "breath"
            speech_cost = speech_stamina(len(comm.text.split()), c)

    rejections = [{"level": "action", "reason": r} for r in action_reasons]
    rejections += [{"level": "comm", "reason": r} for r in comm_reasons]
    return Verdict(
        player=player.id,
        action=action,
        comm=comm,
        submitted_action=submitted_action,
        submitted_comm=submitted_comm,
        think=think,
        think_truncated_from=think_from,
        feel=feel,
        react=react,
        rejections=rejections,
        run_cost=run_cost,
        speech_cost=speech_cost,
    )
