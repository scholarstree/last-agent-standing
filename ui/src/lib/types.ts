/**
 * Typed model of a Last Agent Standing episode, built from runs/<dir>/log.jsonl.
 *
 * The raw log records are reduced (src/lib/model.ts) into an `Episode`. The same reducer runs on the
 * server (initial render, runs list) and in the browser (live SSE updates), so the UI only ever deals
 * with this model, never with raw records.
 */

export type XY = [number, number];
export type Profile = "full" | "blind" | "deaf" | "mute" | (string & {});
export type PlayerStatus = "on_field" | "crossed" | "eliminated" | (string & {});
export type Light = "green" | "red" | (string & {});
export type RunStatus = "live" | "finished" | "interrupted";

/** One perceived event, as the Observation filter produced it. Extra fields depend on `kind`. */
export interface PEvent {
  cat: string; // now | sight | sound | touch | speech | announce | stop | ...
  kind: string;
  text: string;
  player?: string;
  speaker?: string;
  label?: string;
  [k: string]: unknown;
}

export interface Action {
  type: string; // stand | walk | run | push
  dir?: string;
  cells?: number;
  target?: string;
  target_id?: string;
  [k: string]: unknown;
}

export interface Comm {
  type: string; // none | say | whisper | shout | gesture
  text?: string;
  to?: string;
  to_id?: string;
  kind?: string; // gesture kind
  dir?: string;
  target?: string;
  truncated_from?: number;
  [k: string]: unknown;
}

export interface Rejection {
  level?: string;
  reason?: string;
  [k: string]: unknown;
}

export interface PlayerInfo {
  id: string;
  profile: Profile;
  model: string;
  agent: string; // llm | scripted
  agentName: string | null;
  name: string | null; // parsed from persona "Name: X.", else the persona's model name
  persona: string;
  /** company runs (decisions 135): cast[].maker, never shown to the players */
  maker: string | null;
  /** company runs: the model the persona says the player is ("You are X, an AI model made by Y"); may differ from `model` (a Haiku rehearsal) */
  playsAs: string | null;
}

export interface PlayerState {
  id: string;
  profile: Profile;
  pos: XY;
  stamina: number;
  health: number | null; // null when the run has no health system
  status: PlayerStatus;
  outcomeTurn: number | null;
  outcomeReason: string | null;
}

export interface CallInfo {
  durationMs: number | null;
  cost: number | null;
  error: string | null;
  timedOut: boolean;
  attempt: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  thinkingTokens: number | null;
}

export interface VerdictInfo {
  action: Action | null;
  comm: Comm | null;
  submittedAction: Action | null;
  submittedComm: Comm | null;
  think: string | null;
  feel: string | null; // the player's own one-line mood (newer runs)
  react: string | null; // visible body reaction: tremble, look_around, clench_fists, ... (newer runs)
  rejections: Rejection[];
  runCost: number | null;
  /** waiting room with say_and_whisper (decisions 135): the second, whisper-only communication */
  whisper?: Comm | null;
}

export interface PlayerTurn {
  id: string;
  now: PEvent[] | null; // pre-action perception (the NOW block)
  estimatedTokens: number | null;
  call: CallInfo | null;
  verdict: VerdictInfo | null;
  perceived: PEvent[] | null; // what the player perceived as the turn resolved
}

export interface Move {
  player: string;
  dir: string;
  cells: number;
  from: XY;
  to: XY;
  moved: number;
  bumped: boolean;
  blocked_by: string | null;
  crossed: boolean;
}

export interface Push {
  pusher: string;
  target: string;
  dir: string;
  status: string;
  cells_moved: number;
  chains: string[][];
}

export interface Elimination {
  player: string;
  reason: string;
  pos: XY;
  /** with prize.per_kill (decisions 135): the players who caused this death (maybe empty) and what it added to the pot */
  killed_by?: string[];
  prize_added?: number;
}

export interface Crossing {
  player: string;
  pos: XY;
  by: string;
}

export interface Announcement {
  kind: string;
  text: string;
  [k: string]: unknown;
}

/** A Watcher shot that landed: `kill` = dead outright, `wound` = health dropped by `damage` (dead if `after` is 0). */
export interface Hit {
  player: string;
  roll: "kill" | "wound" | (string & {});
  damage: number;
  before: number;
  after: number;
}

export interface Resolution {
  light: Light;
  moves: Move[];
  pushes: Push[];
  displaced: Record<string, { from: XY; to: XY; [k: string]: unknown }>;
  caught: Record<string, string[]>;
  missed: string[];
  eliminations: Elimination[];
  hits: Hit[];
  crossings: Crossing[];
  announcements: Announcement[];
  stamina: Record<string, { before: number; after: number }>;
}

/** One sung chunk as a hearing player perceived it (perception.lyrics, decisions 64): verse = planned verse length L. */
export interface SungChunk {
  verse: number;
  /** 0-based chunk index within the verse */
  chunk: number;
  words: string;
}

/** Bridge (decisions 128-130): where a player stands. row 0 = the platform, 1..rows = the boards, rows + 1 = across. */
export interface BridgePlace {
  row: number;
  board: string | null;
  status: string; // playing | eliminated | crossed
  group: number;
}
export interface BridgeGroupRes {
  steps: { player: string; from: number; to: number; board: string | null; jump?: boolean }[];
  blocked: { player: string; row: number; why: string }[];
  falls: { player: string; row: number; board: string | null; why: string; by?: string }[];
  crossings: string[];
}
export interface BridgeTurn {
  start: Record<string, BridgePlace>;
  end: Record<string, BridgePlace> | null;
  /** broken boards: group -> row -> boards */
  gapsStart: Record<string, Record<string, string[]>>;
  gapsEnd: Record<string, Record<string, string[]>> | null;
  groups: Record<string, BridgeGroupRes>;
  pot: number | null;
}
export interface BridgeInfo {
  rows: number;
  boards: string[];
  groupSize: number;
  sight: string | null;
  groups: { group: number; members: string[]; rotten: Record<string, string[]> }[];
  cut: { fell: string[]; pot: number | null } | null;
}

/** A talk room before the game that is not the waiting room: a bridge's platform talk, or the team-pick room. */
export interface TalkRoom {
  kind: "team" | "platform";
  group: number | null;
  members: string[];
  rounds: number;
  intro: string;
  lines: LobbyLine[];
  ended: boolean;
}
export interface TeamPick {
  size: number;
  told: string;
  picks: Record<string, string[]>;
  feel: Record<string, string | null>;
  teams: string[][] | null;
  /** how each placement was made: mutual picks first, then the draw */
  steps: { step: string; link?: string[]; team?: number; placed?: string[]; how?: string }[];
}

export interface Turn {
  n: number;
  /** bridge runs: rows, boards and falls by group */
  bridge?: BridgeTurn;
  light: Light;
  /** the chunk of the doll's song heard at the start of this turn (from any hearing player's NOW block), or null */
  sung: SungChunk | null;
  startedAt: number;
  endedAt: number | null;
  start: PlayerState[];
  end: PlayerState[] | null;
  players: Record<string, PlayerTurn>;
  resolution: Resolution | null;
}

export interface FieldConfig {
  width: number;
  height: number;
  finish: "edge" | "line";
  lineAfterRow: number | null;
  timeLimit: number;
  staminaMax: number;
  healthMax: number | null; // null when the run has no health system
  sightRange: number | null;
  sayRange: number | null;
  prize: { start: number; perElimination: number; currency: string; perKill: number | null; perKillRival: number | null } | null;
}

export interface Outcome {
  status: PlayerStatus;
  turn: number | null;
  reason: string | null;
  health?: number | null; // at the end of the episode
  healthRested?: number | null; // after resting, carried to the next episode
  prize?: number | null; // this player's share of the pot
}

export interface EpisodeEnd {
  ts: number;
  turn: number;
  outcomes: Record<string, Outcome>;
  stopped: string | null;
  calls: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
  costByPlayer: Record<string, number>;
}

export interface MemoryCall {
  player: string;
  kind: string; // recap | memory | budget_summary
  turn: number;
  parsed: string | null;
}

export interface Episode {
  dir: string;
  /** "freeze" (red light, green light) or "bridge" */
  game: string;
  bridge: BridgeInfo | null;
  /** rooms before the game other than the waiting room: the team-pick room and each bridge's platform talk */
  talkRooms: TalkRoom[];
  teamPick: TeamPick | null;
  /** company runs: the makers in seat order of their first player; empty otherwise */
  makers: string[];
  episode: string;
  seed: number | null;
  startedAt: number | null;
  lastTs: number | null;
  field: FieldConfig;
  lightSchedule: Light[];
  cues: { turn: number; song: boolean; head: boolean }[];
  /** episode_start song_plan (only logged with perception.tempo_noise): [L, chunk] per turn, null = not singing */
  songPlan: ([number, number] | null)[] | null;
  watcher: XY | null;
  startPositions: Record<string, XY>;
  /** starting health per player (carried = came from a previous episode's roster) */
  startHealth: Record<string, { start: number; carried: boolean }>;
  playerIds: string[];
  players: Record<string, PlayerInfo>;
  turns: Turn[]; // index 0 = turn 1
  end: EpisodeEnd | null;
  stops: { type: string; turn: number; reason: string }[];
  memoryCalls: MemoryCall[];
  /** running totals from call records (available while live) */
  calls: number;
  costUsd: number;
  config: Record<string, unknown> | null;
  /** the waiting room before the game (decisions 100), when the run has one */
  preLobby: PreLobby | null;
  /** the survivors' room after the game (decisions 69), when the run has one */
  lobby: PostLobby | null;
}

/** One round of the pre-game waiting room: the game's rules on a green light, no doll, no line. */
export interface RoomRound {
  n: number;
  start: Record<string, XY>; // positions before the round
  end: Record<string, XY> | null; // positions after it (null until resolved)
  moves: Move[];
  players: Record<string, PlayerTurn>; // now = what they saw, verdict = what they chose, perceived = what they noticed
}

export interface PreLobby {
  rounds: number; // planned
  width: number;
  height: number;
  startPositions: Record<string, XY>;
  played: RoomRound[]; // index 0 = round 1
  notes: Record<string, string>; // each player's own notes, written after the last round
  ended: boolean;
}

export interface LobbyLine {
  round: number;
  player: string;
  comm: Comm; // say | whisper (to) | none
  feel: string | null;
  think: string | null;
  rejections: string[];
}

export interface PostLobby {
  turn: number; // the game turn it followed
  survivors: string[];
  dead: string[];
  rounds: number;
  intro: string;
  lines: LobbyLine[];
  costUsd: number;
  ended: boolean;
  /** the standard vote (vote_* records): what each survivor wrote down about the game before the room */
  summaries: Record<string, string>;
  /** the vote after the room: each survivor's ballot, and the count */
  ballotText: string | null;
  pot: number | null;
  share: number | null;
  ballots: Record<string, { vote: string; reason: string | null; feel: string | null }>;
  result: { continue: number; stop: number; blank: number; result: string; announcement: string } | null;
  /** notes each survivor wrote after the vote, carried into the next game */
  notes: Record<string, string>;
}

export interface RunSummary {
  dir: string;
  episode: string;
  startedAt: number | null;
  lastTs: number | null;
  mtimeMs: number;
  status: RunStatus;
  turn: number; // latest started turn
  timeLimit: number;
  finish: string;
  width: number;
  height: number;
  players: number;
  alive: number;
  passed: number;
  eliminated: number;
  costUsd: number;
  calls: number;
  stopped: string | null;
  hasAnalyst?: boolean; // runs/<dir>/analysis.json holds a report
}

export interface PlayerDetail {
  player: string;
  turn: number | null;
  prompt: string | null;
  estimatedTokens: number | null;
  rawOutput: string | null;
  result: string | null; // the model's reply text extracted from the CLI JSON envelope
  usage: unknown;
  attempts: number | null;
  system: string | null;
  recap: string | null;
  memory: string | null;
  persona: string | null;
  memoryCalls: { kind: string; turn: number; parsed: string | null; prompt: string | null }[];
}
