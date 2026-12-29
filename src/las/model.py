"""Core data types shared by every module. Plain dataclasses, JSON-friendly via to_dict()."""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Literal, Optional

from .geometry import Pos

Status = Literal["on_field", "crossed", "eliminated"]


@dataclass
class Player:
    id: str
    profile: str          # full | blind | deaf | mute
    model: str
    persona_path: str
    pos: Pos
    stamina: int
    status: Status = "on_field"
    outcome_turn: Optional[int] = None    # turn it crossed or was eliminated
    outcome_reason: Optional[str] = None  # "crossed", "watcher", "drop", "time_limit"
    health: Optional[int] = None          # None when the episode has no health config
    down: int = 0                         # turns still to spend on the ground (decisions 83)

    @property
    def sees(self) -> bool:
        return self.profile in ("full", "deaf", "mute")

    @property
    def hears(self) -> bool:
        return self.profile in ("full", "blind", "mute")

    @property
    def speaks(self) -> bool:
        return self.profile in ("full", "blind", "deaf")

    def to_dict(self) -> dict:
        d = asdict(self)
        d["pos"] = list(self.pos)
        if self.health is None:
            del d["health"]  # logs without health stay byte-identical
        if not self.down:
            del d["down"]
        return d


@dataclass
class Action:
    type: str                      # stand | walk | run | push | push_through | pull | swap | hit | slip_past | jump
    dir: Optional[str] = None
    cells: Optional[int] = None
    target: Optional[str] = None   # the raw target string as sent
    target_id: Optional[str] = None  # resolved by the Referee (push only)

    def to_dict(self) -> dict:
        return {k: v for k, v in asdict(self).items() if v is not None}


@dataclass
class Comm:
    type: str = "none"             # none | say | whisper | shout | gesture
    text: Optional[str] = None
    to: Optional[str] = None       # whisper target, raw
    kind: Optional[str] = None     # gesture kind
    target: Optional[str] = None   # gesture target, raw
    dir: Optional[str] = None      # gesture direction (point)
    to_id: Optional[str] = None    # resolved whisper target
    target_id: Optional[str] = None  # resolved gesture target
    truncated_from: Optional[int] = None  # original word count when the Referee cut the text to the limit
    cut: Optional[str] = None      # "breath" (couldn't afford more words) | "limit"; the speaker is told (decisions 61)

    def to_dict(self) -> dict:
        return {k: v for k, v in asdict(self).items() if v is not None}


@dataclass
class Reply:
    """A player's raw reply after JSON parsing. `raw` is the parsed object (or None)."""
    raw: Optional[dict[str, Any]]
    error: Optional[str] = None    # "timeout", "invalid_json", "api_error", ...


@dataclass
class Verdict:
    player: str
    action: Action                 # accepted action (stand if blocked)
    comm: Comm                     # accepted communication (none if blocked)
    submitted_action: Optional[dict] = None  # what the player asked for (for its own history)
    submitted_comm: Optional[dict] = None
    think: Optional[str] = None
    think_truncated_from: Optional[int] = None  # word count before prompt.think_max_words cut it
    feel: Optional[str] = None     # prompt.feel only (decisions 66)
    react: Optional[str] = None    # a visible reaction, prompt.react only (decisions 88)
    rejections: list[dict] = field(default_factory=list)  # [{"level":..., "reason":...}]
    run_cost: int = 0              # stamina paid for an accepted run
    speech_cost: int = 0           # stamina paid for accepted speech (speech_cost config only)

    def to_dict(self) -> dict:
        return {
            "player": self.player,
            **({"feel": self.feel} if self.feel is not None else {}),
            **({"react": self.react} if self.react is not None else {}),
            "action": self.action.to_dict(),
            "comm": self.comm.to_dict(),
            "submitted_action": self.submitted_action,
            "submitted_comm": self.submitted_comm,
            "think": self.think,
            **({"think_truncated_from": self.think_truncated_from} if self.think_truncated_from else {}),
            "rejections": self.rejections,
            "run_cost": self.run_cost,
            **({"speech_cost": self.speech_cost} if self.speech_cost else {}),
        }


@dataclass
class GameState:
    width: int
    height: int
    players: dict[str, Player]     # by id
    turn: int = 0
    death_values: dict[str, int] = field(default_factory=dict)  # decisions 135: what each death added to the prize

    def on_field(self) -> list[Player]:
        return [p for _, p in sorted(self.players.items()) if p.status == "on_field"]

    def occupant(self, pos: Pos) -> Optional[Player]:
        for p in self.on_field():
            if p.pos == pos:
                return p
        return None

    def snapshot(self) -> list[dict]:
        return [self.players[k].to_dict() for k in sorted(self.players)]
