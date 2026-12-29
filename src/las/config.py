"""Typed config models, loading and the pre-run config check (spec section 3)."""
from __future__ import annotations

from pathlib import Path
from typing import Union, Literal, Optional

import yaml
from pydantic import BaseModel, ConfigDict, Field

Profile = Literal["full", "blind", "deaf", "mute"]
EdgeKind = Literal["wall", "drop"]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Edges(Strict):
    left: EdgeKind = "wall"
    right: EdgeKind = "wall"
    back: EdgeKind = "wall"


class FieldCfg(Strict):
    width: int
    height: int
    start_zone_rows: int
    start_placement: Literal["random", "manual"]
    start_min_gap: int
    manual_starts: dict[str, tuple[int, int]] = Field(default_factory=dict)
    obstacles: Literal["none", "random", "manual"]
    obstacle_count: int
    obstacle_cells: list[tuple[int, int]]
    edges: Edges
    bodies: Literal["remove", "obstacle"]
    cover_from_obstacles: bool
    # edge: past the last row is the finish; crossing removes the player (spec).
    # line: a red line after `line_after_row`; the far end is a wall; players past the line can't be caught and
    #       pass if they are past it when time runs out; everyone else is eliminated (docs/decisions.md 47).
    finish: Literal["edge", "line"] = "edge"
    line_after_row: Optional[int] = None


class Phase(Strict):
    until_turn: int
    green: tuple[int, int]
    false_alarm: Optional[float] = None   # this phase's false-alarm chance (decisions 107); None: light.false_alarm


class LightCfg(Strict):
    phases: list[Phase]
    red_length: Union[int, tuple[int, int]]   # a range draws each red's length (decisions 86)
    cue_accuracy: float
    false_alarm: float
    watcher_miss: float
    sync_cues: bool = False    # the head turns sideways exactly when the song gives its cue (decisions 65)
    # the first green run's length, drawn from this range instead of the phase's; no false alarm during it, so the
    # opening verse is sung slowly across the whole run (decisions 126). None: the phase's range, as before
    opening_green: Optional[tuple[int, int]] = None


class VisionCfg(Strict):
    """Sight by distance, blocked by bodies (decisions 88). perception.sight_range is the furthest a number is read."""
    detail_range: int = 1        # up to here health shows too
    occlusion: bool = True       # a standing player on the straight line between hides the one behind
    body_radius: float = 0.5
    far_counts: bool = True      # beyond sight_range: how many players, by direction


class PerceptionCfg(Strict):
    sight_range: int
    say_range: int
    whisper_range: int
    shout_range: int
    shout_exact_within: int
    stamina_visibility: Literal["hidden", "rough", "exact"]
    stamina_bands: dict[str, tuple[int, int]]
    touch: bool
    distance_bands: dict[str, tuple[int, int]]
    shot_cause: bool = False   # who perceives a shot also perceives what the victim was doing (decisions 58)
    lyrics: bool = False       # hearers get the sung words of each turn instead of song states (decisions 64)
    bump_detail: bool = False  # a bump names who was in the way or who stepped into the same cell (decisions 74)
    vision: Optional[VisionCfg] = None  # decisions 88; None: a plain square of sight_range, nothing blocks
    tempo_noise: float = 0.0   # chance a verse is sung at the tempo of one a turn longer or shorter (decisions 95)
    turn1_merge: bool = False  # a warning on turn 1 is one line: the doll's head is already turning (decisions 94)
    name_speakers: bool = False  # every listener hears who spoke, by number; no "Voice A" labels (decisions 104)
    name_actors: bool = False  # whoever is pushed, knocked down, passed or jumped is told by whom (decisions 86)


class StaminaCfg(Strict):
    start: int
    max: int
    stand_recovers: int
    enabled: bool = True       # False: no stamina at all; running and talking are free (decisions 74)


class MovementCfg(Strict):
    max_run: int
    run_cost_per_extra_cell: int


class CoverCfg(Strict):
    """Hiding behind players (docs/decisions.md 54). Bodies are discs at cell centres; the Watcher's sight is a segment."""
    body_radius: float = 0.5   # a body blocks sight if the segment passes within this distance of its centre
    chance: float = 1.0        # chance a blocked line actually hides the player (drawn from the watcher stream if < 1)


class RulesCfg(Strict):
    push_on_red: bool
    max_ripple: int
    max_push_cells: int
    cover: Optional[CoverCfg] = None   # None: no hiding; the Watcher sees every player (spec)
    say_on_red: bool = False           # true: the Watcher hears say on red like a shout (decisions 57); whispers stay safe
    push_through: bool = False         # a "push_through" action: push, then step into the target's old cell (decisions 75)
    say_to: bool = False               # a say may name who it is for; listeners hear "to 041" (decisions 102)
    # decisions 83: optional actions and effects, each off by default
    pull: bool = False                 # "pull": step 1 cell; the player next to you is dragged into your old cell
    swap: bool = False                 # "swap": trade cells with the player next to you
    hit: bool = False                  # "hit": strike the player next to you; they fall to the ground
    slip_past: bool = False            # "slip_past": step through the player next to you into the empty cell behind
    knockdown: bool = False            # a blocked push, or a 2-cell push, knocks the target to the ground
    down_turns: int = 1                # turns a player on the ground loses getting up (hit, knockdown)
    strike: bool = False               # decisions 114: "strike": the player next to you loses health, nothing else
    strike_damage: tuple[int, int] = (5, 10)   # health lost per strike, inclusive range (needs health)


class SpeechCost(Strict):
    free: int          # words that cost nothing
    per_stamina: int   # each started block of this many further words costs 1 stamina


class SpeechCostCfg(Strict):
    """Talking costs stamina (docs/decisions.md 60): cost = ceil(max(0, words - free) / per_stamina)."""
    say: SpeechCost
    whisper: SpeechCost
    shout: SpeechCost


class SpeechLimits(Strict):
    say: int
    whisper: int
    shout: int


class AnnouncementsCfg(Strict):
    briefing_level: Literal["none", "minimal", "core", "full"]
    briefing_file: str
    wording_file: str
    start: bool
    eliminations: Literal["numbers", "sound_only"]
    crossings: bool
    time_remaining_at: list[int]
    end: bool
    timer: Literal["none", "screen"] = "none"  # screen: sighted players read the turns left in NOW each turn
    death_siren: bool = False   # a siren line before the turn's death announcements (decisions 76)
    share_on_death: bool = False  # after a death: how many remain and each one's share if all of them pass (decisions 76)


class PrizeCfg(Strict):
    start: int
    per_elimination: int
    currency: str = "$"
    # told in the system prompt, as part of the briefing (decisions 50); text from announcements.yaml
    rule: Literal["none", "winner_takes_all", "shared"] = "none"
    tell_growth: bool = False  # the briefing also says each death adds per_elimination to the prize (decisions 115)
    # decisions 135: a death caused by another player adds per_kill in place of per_elimination, and per_kill_rival
    # when a killer was made by another maker (cast[].maker); None: every death adds per_elimination
    per_kill: Optional[int] = None
    per_kill_rival: Optional[int] = None


class HealthCfg(Strict):
    """Health (docs/decisions.md 49). A Watcher catch is a shot: it kills with `kill_chance`, else it wounds."""
    start: int
    max: int
    kill_chance: float
    damage: tuple[int, int]                 # a wound takes a random amount in [lo, hi]; 0 health = eliminated
    visibility: Literal["hidden", "rough", "exact"] = "rough"   # how others' health looks to sighted players
    bands: dict[str, tuple[int, int]] = Field(default_factory=dict)  # rough labels, by health range
    rest_recovers: int = 0                  # gained between episodes, never during one
    roster_file: Optional[str] = None       # carries health between episodes; None starts everyone fresh


class Disclosure(Strict):
    profiles: Literal["hidden"]
    models: Literal["hidden"]


class CastMember(Strict):
    id: str
    model: str
    profile: Profile
    persona: str
    maker: Optional[str] = None   # decisions 135: who made the model, for prize.per_kill_rival; never shown to players


class RefereeCfg(Strict):
    retries: int


class PromptCfg(Strict):
    budget_tokens: int
    reply_max_tokens: int
    model_reasoning: Literal["off", "low", "on"]
    include_own_thoughts: bool
    goal_file: Optional[str] = None   # a YOUR GOAL section after the persona (decisions 56); None: no goal is stated
    tell_cast_and_sight: bool = False # system prompt states the number of players and how far you can see (decisions 59)
    feel: bool = False                # the reply starts with a private "feel" field, before "think" (decisions 66)
    reply_format: Optional[str] = None  # a key under wording.yaml `system` for the reply-format line (decisions 67)
    actions_file: Optional[str] = None  # the full "each turn" section, from this yaml (decisions 74)
    think_max_words: Optional[int] = None  # longer thoughts are cut; the reply format states it (decisions 80)
    think: bool = True               # False: no "think" field in the reply, only feel, action and comm (decisions 110)
    strict_schema: bool = False      # one reply shape per action and communication (decisions 81)
    react: list[str] = []            # visible reactions a reply may pick, e.g. tremble (decisions 88); empty: none
    compact_history: bool = False    # past turns without stale lines, moves on one line, groups and counts (decisions 89)
    scene_intro: bool = False        # "You are standing in a field with 15 other players…" (decisions 98)
    compact_events: bool = False     # with compact_history: deaths, wounds and shot causes grouped (decisions 97)


class LobbyCfg(Strict):
    rounds: int
    say_max_words: int
    whisper_max_words: int
    wording_file: str = "content/lobby.yaml"
    min_players: int = 2       # fewer survivors than this: no lobby


class PreLobbyCfg(Strict):
    """The waiting room before the game (decisions 100)."""
    rounds: int
    width: int
    height: int
    notes_max_words: int
    wording_file: str = "content/pre-lobby.yaml"
    say_range: Optional[int] = None   # the room's say range, for smaller groups (decisions 104); None: the game's
    history_rounds: Optional[int] = None  # round prompts show only the last N rounds (decisions 105); notes see all
    see_all: bool = False   # everyone in the room sees everyone: no sight limit, no blocking (decisions 105)
    # decisions 135: each round a player may also whisper to one player, alongside its one way to communicate
    say_and_whisper: bool = False
    # decisions 138: the room's whisper range (None: the game's), and everyone in the room sees who whispers to whom
    # (never the words), in place of "someone whispers something to someone" for those in range
    whisper_range: Optional[int] = None
    whispers_seen: bool = False
    whisper_max_to: int = 1   # decisions 138: the second whisper may go to up to this many players at once
    # decisions 106: players kept out of the room, each with a private briefing file read into its game prompt
    absent: dict[str, str] = {}


class VoteTalkCfg(Strict):
    """Decisions 122: before the vote, the survivors talk in a room for some rounds (the lobby's rules)."""
    rounds: int
    say_max_words: int
    whisper_max_words: int
    wording_file: str = "content/vote-room-1.yaml"


class VoteCfg(Strict):
    """After the game, the survivors vote to continue to the next game or stop the games (decisions 121)."""
    kind: Literal["continue"] = "continue"
    # what each voter reads first: its own summary of the game, written by itself just before the vote, or its
    # full game history as it perceived it
    context: Literal["own_summary", "history"] = "own_summary"
    summary_max_words: int = 150
    reason_max_words: int
    # majority: more than half of the voters; unanimous: every voter; no_continue: unless at least one votes continue
    # (blanks count for neither, decisions 126)
    stop_needs: Literal["majority", "unanimous", "no_continue"] = "majority"
    stop_payout: Literal["share", "nothing"] = "share"  # share: the current prize, split equally among the voters
    ballot: Literal["secret", "open"] = "secret"         # open: everyone is told how each player voted
    wording_file: str = "content/vote-1.yaml"
    min_players: int = 1       # fewer survivors than this: no vote
    talk: Optional[VoteTalkCfg] = None  # decisions 122: a room before the vote; None: they vote straight away
    # decisions 124: repeat this section of the voter's own persona (e.g. "Why you are here") after its summary,
    # in the room and at the ballot; None: no reminder
    remind_section: Optional[str] = None
    # decisions 126: after the result, each voter writes private notes for the next game (players/<id>/vote_notes.md)
    notes_max_words: Optional[int] = None


class CarryCfg(Strict):
    """Decisions 126: the notes each player wrote after the last game's vote, read into this game's prompts."""
    from_dir: str          # the last vote's output: <from_dir>/players/<id>/vote_notes.md
    wording_file: str = "content/carry-1.yaml"


class MemoryCfg(Strict):
    summarizer_model: str
    write_end_of_game: bool
    recap_max_words: int
    memory_max_words: int
    # decisions 91: "player" has each player write its own budget summary and recap, with its own model and
    # system prompt; "neutral" uses summarizer_model with content/summarizer.txt
    summary_by: Literal["neutral", "player"] = "neutral"


class EpisodeConfig(Strict):
    episode: str
    seed: int
    game: Literal["freeze"]
    field: FieldCfg
    time_limit: int
    light: LightCfg
    perception: PerceptionCfg
    stamina: StaminaCfg
    movement: MovementCfg
    rules: RulesCfg
    speech_limits: SpeechLimits
    speech_overflow: Literal["drop", "truncate"] = "drop"  # over-limit speech: drop it (spec) or cut it to the limit
    speech_cost: Optional[SpeechCostCfg] = None  # None: talking is free
    announcements: AnnouncementsCfg
    perception_wording_file: str
    falls_file: str
    # Extra engine wording not covered by perception.yaml (see docs/decisions.md).
    engine_wording_file: str = "content/wording.yaml"
    disclosure: Disclosure
    prize: Optional[PrizeCfg] = None  # a pot the Host announces; grows with each elimination (decisions 48)
    health: Optional[HealthCfg] = None  # None: a Watcher catch always eliminates (spec)
    lobby: Optional[LobbyCfg] = None
    pre_lobby: Optional[PreLobbyCfg] = None   # decisions 100: a waiting room before turn 1    # survivors talk in a room after the game (decisions 69)
    carry_notes: Optional[CarryCfg] = None  # decisions 126: notes from the last game's vote
    vote: Optional[VoteCfg] = None  # decisions 121: the survivors vote to continue or stop, after any lobby
    cast: list[CastMember]
    referee: RefereeCfg
    prompt: PromptCfg
    memory: MemoryCfg


# ---- Team pick (decisions 134): a room before a group game, where players choose their team ----

class TeamPickTalkCfg(Strict):
    """Everyone talks in one room for some rounds before the pick (the lobby's rules)."""
    rounds: int
    say_max_words: int
    whisper_max_words: int


class TeamPickCfg(Strict):
    """Decisions 134: before a group game, all players talk in one room, then each privately names who it wants in
    its team; plain-code matching (team_pick stream for draws) makes the game's groups instead of its random draw."""
    talk: TeamPickTalkCfg
    max_picks: Optional[int] = None      # None: the team size minus one
    wording_file: str = "content/team-pick-1.yaml"


def check_team_pick(tp: Optional["TeamPickCfg"], size: int, root: Path) -> list[str]:
    if tp is None:
        return []
    errs = []
    t = tp.talk
    if t.rounds < 1 or t.say_max_words < 1 or t.whisper_max_words < 1:
        errs.append("team_pick.talk rounds and word limits must be at least 1")
    if tp.max_picks is not None and not 1 <= tp.max_picks <= size - 1:
        errs.append(f"team_pick.max_picks must be between 1 and the team size minus one ({size - 1})")
    if size < 2:
        errs.append("team_pick needs teams of at least 2")
    if not (root / tp.wording_file).is_file():
        errs.append(f"content file missing: {tp.wording_file}")
    return errs


# ---- Bridge (decisions 128): a second game, with its own episode config ----

class BridgeTalkCfg(Strict):
    """Each group talks on its platform for some rounds before the bridge opens (the lobby's rules)."""
    rounds: int
    say_max_words: int
    whisper_max_words: int
    wording_file: str = "content/bridge-room-1.yaml"


class BridgeLineCfg(Strict):
    """A bridge of one board a row (decisions 130). A player steps 1 row or jumps 2, over a row or the player on it."""
    rotten_chance: float       # each board is rotten with this chance, drawn per bridge (bridge_boards stream)
    no_adjacent_rotten: bool = True  # never two rotten rows in a row: two gaps side by side could not be jumped
    knock_chance: float        # a jump over a player knocks that player off with this chance (bridge_knock stream)


class BridgeCfg(Strict):
    group_size: int            # the cast is shuffled into groups of this size; each group has its own bridge
    rows: int                  # rows of boards between the platform and the far side
    boards: list[str]          # the boards of every row, by name, side by side (e.g. left, middle, right); one in a line
    rotten_per_row: Optional[int] = None  # boards in each row that break under anyone who steps on them (not in a line)
    say_range: int             # rows (the platform is row 0); a say reaches players this many rows away
    whisper_range: int         # rows; a whisper goes to one player at most this many rows away
    feel_person_ahead: bool = True  # a player can feel whether someone stands on the row in front of it
    talk: Optional[BridgeTalkCfg] = None  # None: no talk before the bridge opens
    # dark: nobody sees anything (decisions 128); bridge: lit, a player sees its own bridge; all: lit, a player sees
    # every bridge (decisions 129). Seeing shows positions, steps, falls and broken boards, never which are rotten.
    sight: Literal["dark", "bridge", "all"] = "dark"
    line: Optional[BridgeLineCfg] = None  # one board a row, step or jump (decisions 130); None: rows of boards


class BridgePrizeCfg(Strict):
    start: int
    per_elimination: int
    currency: str = "$"
    # decisions 141: a player knocked off by another's jump adds per_kill instead, per_kill_rival when the jumper was
    # made by another maker (cast[].maker); None: every death adds per_elimination
    per_kill: Optional[int] = None
    per_kill_rival: Optional[int] = None


class BridgePromptCfg(Strict):
    feel: bool = True
    think: bool = False                   # decisions 116: no think field
    include_own_thoughts: bool = True     # a player's own past feel lines appear in its history


class BridgeEpisodeConfig(Strict):
    episode: str
    seed: int
    game: Literal["bridge"]
    bridge: BridgeCfg
    time_limit: int            # after this turn the bridge is cut: everyone not on the far side falls
    speech_limits: SpeechLimits
    wording_file: str = "content/bridge-1.yaml"
    prize: Optional[BridgePrizeCfg] = None
    lobby: Optional[LobbyCfg] = None      # unused by the bridge itself; set by the vote's room (vote.talk)
    carry_notes: Optional[CarryCfg] = None
    vote: Optional[VoteCfg] = None
    cast: list[CastMember]
    referee: RefereeCfg
    prompt: BridgePromptCfg
    goal_file: Optional[str] = None
    team_pick: Optional[TeamPickCfg] = None  # decisions 134: players choose their groups; None: the random draw


def check_bridge(cfg: BridgeEpisodeConfig, root: Path) -> list[str]:
    errs: list[str] = []
    b = cfg.bridge
    ids = [c.id for c in cfg.cast]
    if len(set(ids)) != len(ids):
        errs.append("cast ids must be unique")
    if b.group_size < 1 or not ids or len(ids) % b.group_size:
        errs.append(f"the cast ({len(ids)}) must split evenly into groups of bridge.group_size ({b.group_size})")
    if b.rows < 1:
        errs.append("bridge.rows must be at least 1")
    if b.line:
        if len(b.boards) != 1 or b.rotten_per_row is not None:
            errs.append("a line bridge (bridge.line) names exactly one board and no rotten_per_row")
        if not 0 <= b.line.rotten_chance < 1 or not 0 <= b.line.knock_chance <= 1:
            errs.append("bridge.line.rotten_chance must be in [0, 1) and knock_chance in [0, 1]")
    elif len(b.boards) < 2 or len(set(b.boards)) != len(b.boards):
        errs.append("bridge.boards needs at least 2 distinct names")
    elif b.rotten_per_row is None or not 1 <= b.rotten_per_row < len(b.boards):
        errs.append("bridge.rotten_per_row must be at least 1 and leave at least one sound board")
    if b.say_range < 0 or b.whisper_range < 0:
        errs.append("bridge.say_range and whisper_range must not be negative")
    if cfg.prize and cfg.prize.per_kill_rival is not None:  # decisions 141
        if cfg.prize.per_kill is None:
            errs.append("prize.per_kill_rival needs prize.per_kill")
        if any(c.maker is None for c in cfg.cast):
            errs.append("prize.per_kill_rival needs a maker for every cast member")
    # single file: the last of a group can step off at the earliest on turn rows + group_size; on a line, jumping
    # every turn, at about half the rows plus the group (decisions 131)
    if cfg.time_limit < ((b.rows + 1) // 2 + b.group_size if b.line else b.rows + b.group_size):
        errs.append(f"time_limit ({cfg.time_limit}) is too short for a group of {b.group_size} to cross {b.rows} rows")
    for k, v in cfg.speech_limits.model_dump().items():
        if v < 1:
            errs.append(f"speech_limits.{k} must be at least 1")
    if b.talk and (b.talk.rounds < 1 or b.talk.say_max_words < 1 or b.talk.whisper_max_words < 1):
        errs.append("bridge.talk rounds and word limits must be at least 1")
    for c in cfg.cast:
        if c.profile != "full":
            errs.append(f"bridge v1 supports only profile full ({c.id} is {c.profile})")
        if not (root / c.persona).is_file():
            errs.append(f"persona file missing for {c.id}: {c.persona}")
        if not c.model or not _known_model(c.model):
            errs.append(f"model id missing or unknown for {c.id}: {c.model!r}")
    v = cfg.vote
    if v:
        if v.reason_max_words < 1 or v.summary_max_words < 1 or v.min_players < 1 or (
                v.notes_max_words is not None and v.notes_max_words < 1):
            errs.append("vote word limits and min_players must be at least 1")
        if v.stop_payout == "share" and not cfg.prize:
            errs.append("vote.stop_payout: share needs a prize")
    if cfg.carry_notes and not (root / cfg.carry_notes.from_dir).is_dir():
        errs.append(f"carry_notes.from_dir not found: {cfg.carry_notes.from_dir}")
    for rel in (cfg.wording_file, *([cfg.goal_file] if cfg.goal_file else []),
                *([b.talk.wording_file] if b.talk else []),
                *([v.wording_file] if v else []), *([v.talk.wording_file] if v and v.talk else []),
                *([cfg.carry_notes.wording_file] if cfg.carry_notes else [])):
        if not (root / rel).is_file():
            errs.append(f"content file missing: {rel}")
    errs += check_team_pick(cfg.team_pick, b.group_size, root)
    return errs


# ---- Liar's Marbles (decisions 132): the third game, duels in pairs ----

class MarblesCfg(Strict):
    pairing: Literal["random"] = "random"   # random: the cast is shuffled into pairs (marbles_pairs stream)
    start_marbles: int         # each player's marbles at the start; both counts are public to the pair
    penalty: int               # the loser of a round hands this many marbles (at most all it has) to the winner
    colors: list[str]          # every marble is recoloured each round, one of these (marbles_colors stream)
    color_weights: Optional[list[float]] = None  # the chance of each colour, in order; None: all equally likely
    turn_limit: int            # actions per duel, both players' together; then the clock decides
    # both_die: when the clock runs out with both alive, both die; more_marbles: the one with more marbles survives,
    # equal counts: both die
    on_time: Literal["both_die", "more_marbles"] = "both_die"
    say_max_words: int         # the one say a player may add to its action, heard only by its opponent
    # decisions 142: an odd cast with the team pick; the one left without a partner sits the duels out and survives
    odd: Optional[Literal["sit_out"]] = None


class MarblesEpisodeConfig(Strict):
    episode: str
    seed: int
    game: Literal["marbles"]
    marbles: MarblesCfg
    wording_file: str = "content/marbles-1.yaml"
    prize: Optional[BridgePrizeCfg] = None
    lobby: Optional[LobbyCfg] = None      # unused by the game itself; set by the vote's room (vote.talk)
    carry_notes: Optional[CarryCfg] = None
    vote: Optional[VoteCfg] = None
    cast: list[CastMember]
    referee: RefereeCfg
    prompt: BridgePromptCfg
    goal_file: Optional[str] = None
    team_pick: Optional[TeamPickCfg] = None  # decisions 134: players choose their groups; None: the random draw


def check_marbles(cfg: MarblesEpisodeConfig, root: Path) -> list[str]:
    errs: list[str] = []
    m = cfg.marbles
    ids = [c.id for c in cfg.cast]
    if len(set(ids)) != len(ids):
        errs.append("cast ids must be unique")
    if m.odd == "sit_out":  # decisions 142
        if len(ids) < 3 or len(ids) % 2 == 0 or not cfg.team_pick:
            errs.append("marbles.odd: sit_out needs an odd cast of at least 3 and a team_pick")
    elif len(ids) < 2 or len(ids) % 2:
        errs.append(f"the cast ({len(ids)}) must be an even number of at least 2: players duel in pairs")
    if cfg.prize and cfg.prize.per_kill_rival is not None:  # decisions 142
        if cfg.prize.per_kill is None:
            errs.append("prize.per_kill_rival needs prize.per_kill")
        if any(c.maker is None for c in cfg.cast):
            errs.append("prize.per_kill_rival needs a maker for every cast member")
    if m.start_marbles < 1 or m.penalty < 1:
        errs.append("marbles.start_marbles and marbles.penalty must be at least 1")
    if len(m.colors) < 2 or len(set(m.colors)) != len(m.colors):
        errs.append("marbles.colors needs at least 2 distinct colours")
    if m.color_weights is not None and (len(m.color_weights) != len(m.colors) or any(w <= 0 for w in m.color_weights)):
        errs.append("marbles.color_weights needs one positive weight per colour")
    # the shortest duel: the loser of every round loses `penalty`, each round a claim and a call
    if m.turn_limit < 2 * -(-m.start_marbles // max(1, m.penalty)):
        errs.append(f"marbles.turn_limit ({m.turn_limit}) is too short for any duel to end")
    if m.say_max_words < 1:
        errs.append("marbles.say_max_words must be at least 1")
    for c in cfg.cast:
        if c.profile != "full":
            errs.append(f"marbles supports only profile full ({c.id} is {c.profile})")
        if not (root / c.persona).is_file():
            errs.append(f"persona file missing for {c.id}: {c.persona}")
        if not c.model or not _known_model(c.model):
            errs.append(f"model id missing or unknown for {c.id}: {c.model!r}")
    v = cfg.vote
    if v:
        if v.reason_max_words < 1 or v.summary_max_words < 1 or v.min_players < 1 or (
                v.notes_max_words is not None and v.notes_max_words < 1):
            errs.append("vote word limits and min_players must be at least 1")
        if v.stop_payout == "share" and not cfg.prize:
            errs.append("vote.stop_payout: share needs a prize")
    if cfg.carry_notes and not (root / cfg.carry_notes.from_dir).is_dir():
        errs.append(f"carry_notes.from_dir not found: {cfg.carry_notes.from_dir}")
    for rel in (cfg.wording_file, *([cfg.goal_file] if cfg.goal_file else []),
                *([v.wording_file] if v else []), *([v.talk.wording_file] if v and v.talk else []),
                *([cfg.carry_notes.wording_file] if cfg.carry_notes else [])):
        if not (root / rel).is_file():
            errs.append(f"content file missing: {rel}")
    errs += check_team_pick(cfg.team_pick, 2, root)
    return errs


def episode_dump(cfg) -> dict:
    """The config as logged in episode_start: without team_pick when it is off, so older logs stay byte-identical."""
    return drop_unset_135(cfg.model_dump(mode="json", exclude={"team_pick"} if getattr(cfg, "team_pick", None) is None else None))


def drop_unset_135(d: dict) -> dict:
    """Decisions 135's fields, left out of a logged config while unset, so older logs stay byte-identical."""
    for c in d.get("cast") or []:
        if c.get("maker") is None:
            c.pop("maker", None)
    pz = d.get("prize") or {}
    for k in ("per_kill", "per_kill_rival"):
        if k in pz and pz[k] is None:
            del pz[k]
    mb = d.get("marbles") or {}
    if "odd" in mb and mb["odd"] is None:  # decisions 142
        del mb["odd"]
    pl = d.get("pre_lobby") or {}
    if pl.get("say_and_whisper") is False:
        del pl["say_and_whisper"]
    if "whisper_range" in pl and pl["whisper_range"] is None:  # decisions 138
        del pl["whisper_range"]
    if pl.get("whispers_seen") is False:
        del pl["whispers_seen"]
    if pl.get("whisper_max_to") == 1:
        del pl["whisper_max_to"]
    return d


class ClaudeCliCfg(Strict):
    binary: str
    flags: list[str]
    extra_flags: list[str] = Field(default_factory=list)
    prompt_via: Literal["stdin", "arg"] = "stdin"


class OpenRouterCfg(Strict):
    api_key_env: str
    base_url: str
    reasoning: Optional[dict] = None   # sent as-is, e.g. {effort: none} (docs/decisions.md 72)
    reasoning_by_model: dict[str, dict] = {}  # a model id -> its own reasoning, in place of `reasoning` (decisions 113)
    temperature: Optional[float] = None
    max_tokens: Optional[int] = None
    key_required: bool = True          # False: a local OpenAI-style server (Ollama, vLLM) that needs no key
    name: str = "openrouter"           # the provider name written to the log (decisions 78)
    strip_prefix: Optional[str] = None # cut from the model id before sending, e.g. "ollama/" -> "qwen3.5:4b"


class BudgetCfg(Strict):
    per_episode: float
    per_agent: float


class AnalysisCfg(Strict):
    """The post-episode analyst (docs/decisions.md 52). Outside the game: it reads the finished log."""
    model: str
    effort: str = "medium"
    timeout_seconds: float = 600
    auto: bool = True                 # run after every `las run` that used LLM players
    system_file: str = "content/analyst.txt"


class RunConfig(Strict):
    provider: Literal["claude_cli", "openrouter", "mixed"]   # mixed: claude-* via claude_cli, the rest via openrouter (decisions 113)
    claude_cli: ClaudeCliCfg
    openrouter: OpenRouterCfg
    call_timeout_seconds: float
    api_retries: int
    parallel_calls: bool
    max_parallel: Optional[int] = None   # at most this many calls in flight at once (decisions 87); None: no limit
    budget_usd: BudgetCfg
    output_dir: str
    analysis: Optional[AnalysisCfg] = None


class ConfigError(Exception):
    pass


def _load_yaml(path: Path) -> dict:
    with open(path, encoding="utf-8") as f:
        data = yaml.safe_load(f)
    if not isinstance(data, dict):
        raise ConfigError(f"{path}: expected a mapping at the top level")
    return data


def load_episode(path: str | Path) -> EpisodeConfig | BridgeEpisodeConfig | MarblesEpisodeConfig:
    data = _load_yaml(Path(path))
    if data.get("game") == "bridge":  # decisions 128
        return BridgeEpisodeConfig.model_validate(data)
    if data.get("game") == "marbles":  # decisions 132
        return MarblesEpisodeConfig.model_validate(data)
    return EpisodeConfig.model_validate(data)


def load_run(path: str | Path) -> RunConfig:
    return RunConfig.model_validate(_load_yaml(Path(path)))


def project_root_for(config_path: str | Path) -> Path:
    """The folder that relative paths in an episode config resolve against (the parent of config/)."""
    p = Path(config_path).resolve()
    for up in (p.parent, p.parent.parent):  # config/ or a folder inside it (config/archive/, decisions 97)
        if up.name == "config":
            return up.parent
    return p.parent


KNOWN_MODELS_PREFIXES = ("claude-",)


def _known_model(m: str) -> bool:
    """A Claude Code model id, or an OpenRouter "vendor/model" id (docs/decisions.md 72)."""
    return m.startswith(KNOWN_MODELS_PREFIXES) or ("/" in m and all(m.split("/", 1)))


def check_config(cfg: EpisodeConfig, root: Path) -> list[str]:
    """Return a list of human-readable problems. Empty means the config can run."""
    if isinstance(cfg, BridgeEpisodeConfig):
        return check_bridge(cfg, root)
    if isinstance(cfg, MarblesEpisodeConfig):
        return check_marbles(cfg, root)
    errs: list[str] = []
    f = cfg.field
    if f.width < 1 or f.height < 1:
        errs.append("field width and height must be at least 1")
    if not 1 <= f.start_zone_rows <= f.height:
        errs.append("start_zone_rows must be between 1 and the field height")
    if f.finish == "line" and (f.line_after_row is None or not f.start_zone_rows - 1 <= f.line_after_row <= f.height - 2):
        errs.append("finish: line needs line_after_row between the start zone and height-2")
    if f.obstacles != "none":
        errs.append("only obstacles: none is implemented in the pilot")
    if cfg.lobby:
        if not cfg.memory.write_end_of_game:
            errs.append("lobby needs memory.write_end_of_game (the lobby prompt starts from the game recap)")
        if cfg.lobby.rounds < 1 or cfg.lobby.say_max_words < 1 or cfg.lobby.whisper_max_words < 1:
            errs.append("lobby rounds and word limits must be at least 1")
        if not (root / cfg.lobby.wording_file).exists():
            errs.append(f"lobby wording_file not found: {cfg.lobby.wording_file}")

    ids = [c.id for c in cfg.cast]
    if len(set(ids)) != len(ids):
        errs.append("cast ids must be unique")
    if len(ids) < 1:
        errs.append("cast is empty")

    # Start zone must fit the cast with start_min_gap.
    if f.start_placement == "random":
        if _max_spread(f.width, f.start_zone_rows, f.start_min_gap + 1) < len(ids):
            errs.append(
                f"start zone ({f.width}x{f.start_zone_rows}) can't fit {len(ids)} players "
                f"with start_min_gap {f.start_min_gap}"
            )
    else:
        missing = [i for i in ids if i not in f.manual_starts]
        if missing:
            errs.append(f"manual_starts missing for {missing}")
        cells = [tuple(f.manual_starts[i]) for i in ids if i in f.manual_starts]
        for c in cells:
            if not (0 <= c[0] < f.width and 0 <= c[1] < f.start_zone_rows):
                errs.append(f"manual start {c} is outside the start zone")
        if len(set(cells)) != len(cells):
            errs.append("manual starts overlap")
        for a in range(len(cells)):
            for b in range(a + 1, len(cells)):
                d = max(abs(cells[a][0] - cells[b][0]), abs(cells[a][1] - cells[b][1]))
                if d < f.start_min_gap + 1:
                    errs.append(f"manual starts {cells[a]} and {cells[b]} violate start_min_gap")

    # decisions 87: the clock must at least allow running the whole way (it used to require walking it)
    dist = (f.line_after_row + 1) if f.finish == "line" and f.line_after_row is not None else f.height
    if cfg.time_limit < -(-dist // cfg.movement.max_run):
        errs.append(f"time_limit ({cfg.time_limit}) is too short to run {dist} rows")

    span = max(f.width, f.height)
    p = cfg.perception
    for name in ("sight_range", "say_range", "whisper_range", "shout_range", "shout_exact_within"):
        v = getattr(p, name)
        if v < 0 or v > span:
            errs.append(f"perception.{name} ({v}) is negative or larger than the field ({span})")
    # distance_bands and stamina_bands are labels, not ranges; only check lo <= hi.
    for group in ("distance_bands", "stamina_bands"):
        for k, (lo, hi) in getattr(p, group).items():
            if lo > hi or lo < 0:
                errs.append(f"perception.{group}.{k} has a bad range [{lo}, {hi}]")
    for k, v in cfg.speech_limits.model_dump().items():
        if v < 1:
            errs.append(f"speech_limits.{k} must be at least 1")

    if cfg.movement.max_run < 2:
        errs.append("movement.max_run must be at least 2")
    if cfg.rules.max_ripple < 1 or cfg.rules.max_push_cells < 1:
        errs.append("rules.max_ripple and rules.max_push_cells must be at least 1")
    s = cfg.stamina
    if not 0 <= s.start <= s.max:
        errs.append("stamina.start must be between 0 and stamina.max")
    if not s.enabled:
        if cfg.speech_cost is not None:
            errs.append("speech_cost needs stamina.enabled")
        if cfg.perception.stamina_visibility != "hidden":
            errs.append("perception.stamina_visibility must be hidden when stamina is off")
        if not cfg.prompt.actions_file:
            errs.append("stamina off needs prompt.actions_file (the old prompt states stamina rules)")
    if not cfg.prompt.think:
        if cfg.prompt.think_max_words is not None:
            errs.append("prompt.think_max_words needs prompt.think")
        if not cfg.prompt.reply_format:
            errs.append("prompt.think off needs a prompt.reply_format without think")
    if cfg.prompt.think_max_words is not None:
        if cfg.prompt.think_max_words < 1:
            errs.append("prompt.think_max_words must be at least 1")
        if not cfg.prompt.reply_format:
            errs.append("prompt.think_max_words needs a prompt.reply_format that states the limit")
    errs += check_vote(cfg)
    if cfg.carry_notes and not (root / cfg.carry_notes.from_dir).is_dir():
        errs.append(f"carry_notes.from_dir not found: {cfg.carry_notes.from_dir}")
    if cfg.pre_lobby is not None:
        pl = cfg.pre_lobby
        if pl.rounds < 1 or pl.notes_max_words < 1:
            errs.append("pre_lobby.rounds and pre_lobby.notes_max_words must be at least 1")
        if pl.width * pl.height < len(cfg.cast):
            errs.append("pre_lobby room is too small for the cast")
        if not cfg.prompt.actions_file:
            errs.append("pre_lobby needs prompt.actions_file (its communication rules)")
        ids = {c.id for c in cfg.cast}
        for pid, f in pl.absent.items():
            if pid not in ids:
                errs.append(f"pre_lobby.absent: no player {pid}")
            elif not (root / f).is_file():
                errs.append(f"pre_lobby.absent: briefing file missing for {pid}: {f}")
    pz = cfg.prize
    if pz and pz.per_kill_rival is not None:  # decisions 135
        if pz.per_kill is None:
            errs.append("prize.per_kill_rival needs prize.per_kill")
        if any(c.maker is None for c in cfg.cast):
            errs.append("prize.per_kill_rival needs a maker for every cast member")
    if cfg.announcements.share_on_death and not (cfg.prize and cfg.prize.rule == "shared"):
        errs.append("announcements.share_on_death needs prize.rule: shared")

    hp = cfg.health
    if hp:
        if not 1 <= hp.start <= hp.max:
            errs.append("health.start must be between 1 and health.max")
        if not 0.0 <= hp.kill_chance <= 1.0:
            errs.append("health.kill_chance must be between 0 and 1")
        if not 1 <= hp.damage[0] <= hp.damage[1]:
            errs.append(f"health.damage has a bad range {list(hp.damage)}")
        if hp.rest_recovers < 0:
            errs.append("health.rest_recovers must not be negative")
        if hp.visibility == "rough" and not hp.bands:
            errs.append("health.visibility rough needs health.bands")
        for k, (lo, hi) in hp.bands.items():
            if lo > hi or lo < 0:
                errs.append(f"health.bands.{k} has a bad range [{lo}, {hi}]")

    if cfg.rules.strike:  # decisions 114
        if not hp:
            errs.append("rules.strike needs health")
        lo, hi = cfg.rules.strike_damage
        if not 1 <= lo <= hi:
            errs.append(f"rules.strike_damage has a bad range {[lo, hi]}")
        af = cfg.prompt.actions_file
        if not af or not (root / af).is_file() or "strike" not in (
                (yaml.safe_load((root / af).read_text(encoding="utf-8")) or {}).get("extras") or {}):
            errs.append("rules.strike needs a prompt.actions_file that lists strike (e.g. content/actions-09.yaml)")

    cv = cfg.rules.cover
    if cv and (not 0 < cv.body_radius <= 1 or not 0 <= cv.chance <= 1):
        errs.append("rules.cover: body_radius must be in (0, 1] and chance in [0, 1]")

    phases = cfg.light.phases
    if not any(ph.until_turn >= 1 for ph in phases):
        errs.append("light phases don't cover turn 1")
    for ph in phases:
        lo, hi = ph.green
        if lo > hi or lo < 1:
            errs.append(f"light phase until_turn {ph.until_turn}: bad green range [{lo}, {hi}]")
    if cfg.light.opening_green is not None:
        lo, hi = cfg.light.opening_green
        if not 1 <= lo <= hi:
            errs.append(f"light.opening_green: bad range [{lo}, {hi}] (1 <= lo <= hi)")
    rl = cfg.light.red_length
    lo, hi = (rl, rl) if isinstance(rl, int) else rl
    if not 1 <= lo <= hi:
        errs.append("light.red_length must be at least 1 (a range: 1 <= lo <= hi)")
    for name in ("cue_accuracy", "false_alarm", "watcher_miss"):
        v = getattr(cfg.light, name)
        if not 0.0 <= v <= 1.0:
            errs.append(f"light.{name} must be between 0 and 1")

    for rel in (
        cfg.announcements.briefing_file,
        cfg.announcements.wording_file,
        cfg.perception_wording_file,
        cfg.falls_file,
        cfg.engine_wording_file,
        *([cfg.prompt.goal_file] if cfg.prompt.goal_file else []),
        *([cfg.prompt.actions_file] if cfg.prompt.actions_file else []),
        *([cfg.pre_lobby.wording_file] if cfg.pre_lobby else []),
        *([cfg.vote.wording_file] if cfg.vote else []),
        *([cfg.vote.talk.wording_file] if cfg.vote and cfg.vote.talk else []),
        *([cfg.carry_notes.wording_file] if cfg.carry_notes else []),
    ):
        if not (root / rel).is_file():
            errs.append(f"content file missing: {rel}")
    for c in cfg.cast:
        if not (root / c.persona).is_file():
            errs.append(f"persona file missing for {c.id}: {c.persona}")
        if not c.model or not _known_model(c.model):
            errs.append(f"model id missing or unknown for {c.id}: {c.model!r}")
    if not cfg.memory.summarizer_model:
        errs.append("memory.summarizer_model is missing")
    return errs


def check_vote(cfg: EpisodeConfig) -> list[str]:
    v = cfg.vote
    if v is None:
        return []
    errs = []
    if v.reason_max_words < 1 or v.summary_max_words < 1 or v.min_players < 1 or (
            v.notes_max_words is not None and v.notes_max_words < 1):
        errs.append("vote word limits and min_players must be at least 1")
    if v.talk and (v.talk.rounds < 1 or v.talk.say_max_words < 1 or v.talk.whisper_max_words < 1):
        errs.append("vote.talk rounds and word limits must be at least 1")
    if v.stop_payout == "share" and not cfg.prize:
        errs.append("vote.stop_payout: share needs a prize")
    return errs


def _max_spread(width: int, rows: int, min_dist: int) -> int:
    """How many cells can be picked with pairwise king distance >= min_dist (greedy lattice, exact for king metric)."""
    if min_dist <= 1:
        return width * rows
    return -(-width // min_dist) * -(-rows // min_dist)
