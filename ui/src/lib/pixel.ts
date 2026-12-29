/*
 * Pixel replay: pure functions that turn one logged turn into timed sprite actions ("segments") per player.
 * The canvas component (components/pixel-replay.tsx) only plays these back, so the animation rules live here.
 * Sheets that are missing (run, bump, push, pushed, cross, ...) are queried through `Anims` and fall back.
 */
import type { Episode, Light, Resolution, Turn, XY } from "./types";

/** Cast sprite ids found in the sheet list (art/out/sheets/chibi_<cast>_idle_frozen), in cast order. */
export function castIds(sheetNames: string[]): string[] {
  return sheetNames.map((n) => /^chibi_([^_]+)_idle_frozen$/.exec(n)?.[1]).filter((c): c is string => Boolean(c)).sort();
}

/** Run player ids map onto the cast: sorted ids -> cast order, cycling only when there are more players than sprites. */
export function castMap(playerIds: string[], cast: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (cast.length) [...playerIds].sort().forEach((id, i) => (out[id] = cast[i % cast.length]));
  return out;
}

/** 3x5 digits for the player's number, painted on the back of the jacket (sprites carry no number). */
export const DIGITS: Record<string, string[]> = {
  "0": ["111", "101", "101", "101", "111"], "1": ["010", "110", "010", "010", "111"],
  "2": ["111", "001", "111", "100", "111"], "3": ["111", "001", "111", "001", "111"],
  "4": ["101", "101", "111", "001", "001"], "5": ["111", "100", "111", "001", "111"],
  "6": ["111", "100", "111", "101", "111"], "7": ["111", "001", "010", "010", "010"],
  "8": ["111", "101", "111", "101", "111"], "9": ["111", "101", "111", "001", "111"],
};

/** Back-view tags of the 32x40 player sheets show the jacket's back, where the number goes. */
export const showsBack = (tag: string) => tag.endsWith("_back") || tag.endsWith("_n");

export type Facing = "front" | "back" | "right" | "left";

/** N = back view (walking away from the camera), S = front, E = right, W = left; diagonals use right/left. */
export function facingFromDir(dir: string | undefined | null, fallback: Facing = "back"): Facing {
  if (!dir) return fallback;
  if (dir === "N") return "back";
  if (dir === "S") return "front";
  if (dir.includes("E")) return "right";
  if (dir.includes("W")) return "left";
  return fallback;
}

/*
 * Eight-way directions. A segment's tag carries the player's WORLD facing as `<anim>_<dir>` (n = towards the Watcher,
 * e = +x across the field). In the 2D replay the camera sits at the start edge, so the world dir is also the sprite dir
 * (n = back to the camera, e = facing screen right); the 3D stage re-picks the view per camera (stage-replay viewTag).
 */
export type Dir8 = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";
export const DIRS8: Dir8[] = ["n", "ne", "e", "se", "s", "sw", "w", "nw"];
const isDir8 = (d: string): d is Dir8 => (DIRS8 as string[]).includes(d);

/** Log direction (N, NE, ...) -> Dir8; unknown or missing keeps the fallback. */
export function dir8FromDir(dir: string | undefined | null, fallback: Dir8 = "n"): Dir8 {
  const d = (dir ?? "").toLowerCase();
  return isDir8(d) ? d : fallback;
}

/** The direction turned 180 degrees (what a camera on the other side of the field sees). */
export const oppositeDir = (d: Dir8): Dir8 => DIRS8[(DIRS8.indexOf(d) + 4) % 8];

/** Old 4-view names <-> dirs. Diagonals fall back to their side view (the old sheets did the same). */
const LEGACY_OF: Record<Dir8, string[]> = {
  n: ["back"], s: ["front"], e: ["right"], w: ["left"], ne: ["e", "right"], se: ["e", "right"], nw: ["w", "left"], sw: ["w", "left"],
};
export const LEGACY_DIR: Record<string, Dir8> = { back: "n", front: "s", right: "e", left: "w" };
/** Push-outcome animations fall back to the plain push / pushed when a sheet doesn't have them. */
const ANIM_BASE: Record<string, string> = {
  push_blocked: "push", push_cancel: "push", push_lock: "push", pushed_far: "pushed", pushed_through: "pushed", jostled: "pushed",
};

/** Split `<anim>_<dir>` (8-way or legacy view suffix); null for tags without a direction (falls, Watcher, ...). */
export function splitDirTag(tag: string): { anim: string; dir: Dir8 } | null {
  if (/^(fall|body|fade|crumple)/.test(tag)) return null; // fall_back etc. name a fall, not a view
  const m = /^(.*)_(n|ne|e|se|s|sw|w|nw|back|front|right|left)$/.exec(tag);
  if (!m) return null;
  return { anim: m[1], dir: LEGACY_DIR[m[2]] ?? (m[2] as Dir8) };
}

/**
 * Tags to try for `tag`, best first: the exact 8-way tag, its 4-view fallbacks (ne -> e -> right), then the same for
 * the base animation (push_blocked_ne -> push_ne -> ...). Tags without a direction are returned as is.
 */
export function tagCandidates(tag: string): string[] {
  const sp = splitDirTag(tag);
  if (!sp) return [tag];
  const one = (anim: string) => [`${anim}_${sp.dir}`, ...LEGACY_OF[sp.dir].map((v) => `${anim}_${v}`)];
  const out = [tag, ...one(sp.anim)];
  if (ANIM_BASE[sp.anim]) out.push(...one(ANIM_BASE[sp.anim]));
  return [...new Set(out)];
}

/** The first of tagCandidates(tag) that the sheet has, or null. */
export function pickTag<T>(tags: Record<string, T> | undefined, tag: string): string | null {
  if (!tags) return null;
  for (const c of tagCandidates(tag)) if (tags[c] !== undefined) return c;
  return null;
}

/** What the sheet registry can tell us. kind = the sheet suffix (walk, run, idle_frozen, fall, bump, push, pushed, cross). */
export interface Anims {
  has(kind: string, tag: string): boolean;
  /** total duration of one pass through the tag, in ms */
  dur(kind: string, tag: string): number;
}

export interface Seg {
  t0: number;
  t1: number;
  from: XY; // cell coordinates (row may be >= height for beyond the finish)
  to: XY;
  kind: string; // sheet suffix, or "none" = not drawn
  tag: string;
  loop: boolean;
  alpha0: number;
  alpha1: number;
  /** pixel lunge along `lunge` (cell direction) following sin(pi * u): used for bumps and pushes without sprites */
  lunge?: XY;
  /** animation playback rate (0.5 = slow motion); the segment's span already accounts for it */
  rate?: number;
  /** position easing: "inout" = a step that starts and stops softly (walks, runs), "out" = a slide that slows (pushed) */
  ease?: "inout" | "out";
  /** show the tag's last frame throughout (a wounded player's held hunch on later turns) */
  last?: boolean;
  /** what to draw instead when the player's own sheet lacks this tag (a `hit` seg on a chibi or an older char sheet) */
  alt?: { kind: string; tag: string };
}

/** One victim's shot: the port flash, tracer, hit flash and fall start all land at `at`. */
export interface Kill {
  id: string;
  /** ms the shot lands and the fall starts */
  at: number;
  /** ms the camera cuts to this victim (or to its group), a little before the shot */
  cut: number;
  /** cell where the victim stands */
  pos: XY;
  /** shown together with the other group victims in one wider shot (not individually) */
  group: boolean;
}

/** The red-light beats (ms into the turn); see CINE. Null on green turns. */
export interface RedBeats {
  /** the doll has fully turned (MOVE_MS when she was already facing the field) */
  turnEnd: number;
  /** her stare across the crowd ends */
  stareEnd: number;
  /** the frozen-faces reverse shot ends (the first kill cut, or the end of a turn without eliminations) */
  frozenEnd: number;
  /** last kill beat ends; the shock reaction starts */
  killEnd: number;
  /** the reaction ends; the pull back starts */
  reactEnd: number;
  /** playback rate of the doll's turning frames (1 / (CINE.dollTurnSlow * pace), or CINE.dollSnapRate / pace after a
   * warning) */
  turnRate: number;
  /** she turns round this turn (the light changed) */
  turned: boolean;
}

export interface TurnScript {
  n: number;
  light: Light;
  total: number;
  actors: Record<string, Seg[]>;
  /** players shot but not killed (wound): red flash from `at` ms */
  wounded: { id: string; at: number }[];
  /** ms at which the first shot lands (eliminations), or null */
  shotAt: number | null;
  /** every elimination's shot, in firing order (staggered) */
  shots: Kill[];
  /** living players next to a victim twitch at that victim's shot */
  flinch: { id: string; at: number }[];
  beats: RedBeats | null;
  /**
   * Green after red: the doll turns her back (turn_back at `rate`) until `end`, the song starts at `songAt`, and every
   * move, push, bump and line of speech is shifted to start there. Null otherwise.
   */
  turnBack: { end: number; songAt: number; rate: number } | null;
  /** ms the song starts on a green turn (0 when she was already facing away) */
  songAt: number;
  /** the sung chunk this turn (audio clip and timing, turn ms), or null when the doll is silent */
  song: ScriptSong | null;
  /** green warning turn: ms the doll's head snaps sideways (on the last word "bone"), held to the end of the turn */
  sideways: number | null;
  /** the head starts sideways (the previous turn was a green warning): red = turns on from there; green = false alarm,
   * she turns back to facing away */
  fromSideways: boolean;
  /** cut verse (unwarned red): the doll sings this long, facing away, before the song stops and the red beats begin;
   * every red beat, shot and move is shifted by it */
  redLead: number;
  /** what players said, whispered or shouted this turn (the comm the Referee accepted; gestures and thoughts excluded) */
  speech: Speech[];
  /** lines left out by the speech mode */
  hiddenSpeech: number;
  /**
   * Players shot for speaking (the Watcher's `caught` reasons include say or shout; killed or wounded): their line,
   * spoken from `at` and cut off by their shot at `cut`. Shown over their heads whatever the speech mode, since it is why they die.
   */
  lastWords: { id: string; type: "say" | "shout"; text: string; at: number; cut: number }[];
}

/** The chunk sung on a turn: `file` (manifest clip) starts at `at` (turn ms); a cut verse stops at `cutAt`. */
export interface ScriptSong {
  file: string;
  words: string;
  at: number;
  /** clip length, ms */
  dur: number;
  cutAt: number | null;
  final: boolean;
  /** turn ms the last word starts (final chunks with a known last_word_ms) */
  lastWordAt: number | null;
  /** the audio player's identity of this sounding (the turn it started on), so a chunk carried into the next turn
   * plays on without a restart */
  key?: string;
}

/** What buildTurnScript needs to time the song: the clip, and the head cues of this turn and the previous one. */
export interface SongIn {
  song: {
    file: string; words: string; dur: number; final: boolean; cut: boolean; lastWordMs: number | null;
    /**
     * The verse's whole take, played straight through across its turns: `file` (`dur` ms long), this chunk starts `at`
     * ms into it, and the next chunk `span` ms later (null for the last chunk). `key` names the verse's sounding.
     */
    full?: { file: string; at: number; span: number | null; dur: number; key: string };
  } | null;
  /** cues[n-1].head: the head turns sideways this turn (green) */
  headCue: boolean;
  /** cues[n-2].head on a green previous turn: she starts this turn with her head sideways */
  prevHeadCue: boolean;
  /** the next turn is red (a warning turn then ends on "bone") */
  nextRed?: boolean;
}

/** One spoken line: it pops into the chat panel at t0 (ms into the turn) and stays for the rest of the turn. */
export interface Speech {
  id: string; type: "say" | "whisper" | "shout"; text: string; to: string | null; t0: number;
  /** set on lines carried over from an earlier turn into the chat log (see chatFeed) */
  turn?: number;
}

/** lines from earlier turns kept in the chat log under the current turn's */
export const CHAT_KEEP = 14;

/**
 * The chat log at turn index `i` (0-based): the last CHAT_KEEP lines of the turns before it (marked with their turn and
 * already "in", t0 = -Infinity), then this turn's lines as they arrive. The panel draws from the bottom up.
 */
export function chatFeed(scripts: { n: number; speech: Speech[] }[], i: number): Speech[] {
  const old: Speech[] = [];
  for (let k = i - 1; k >= 0 && old.length < CHAT_KEEP; k--) {
    const sp = scripts[k].speech;
    for (let j = sp.length - 1; j >= 0 && old.length < CHAT_KEEP; j--) old.push({ ...sp[j], t0: -Infinity, turn: scripts[k].n });
  }
  return [...old.reverse(), ...(scripts[i]?.speech ?? [])];
}

/** Chat pacing: lines pop in STAGGER_MS apart, all within SPEECH_BUDGET_MS; the turn lasts READ_MS past the last one. */
export const STAGGER_MS = 400;
export const SPEECH_BUDGET_MS = 4000;
export const READ_MS = 2500;
/** A green turn with a sung chunk: the lines are spread over the song (all in before the chunk ends, SUNG_MIN_GAP_MS
 * to SUNG_MAX_GAP_MS apart), and the turn lasts SUNG_READ_MS past the last one. */
export const SUNG_MIN_GAP_MS = 150;
export const SUNG_MAX_GAP_MS = 900;
export const SUNG_END_MS = 400;
export const SUNG_READ_MS = 1500;
/** a turn's chat lines all arrive within this, CHAT_GAP_MS apart at most */
export const CHAT_BURST_MS = 1500;
export const CHAT_GAP_MS = 220;
/** the least a sung turn's last chat line stays up (with many lines the turn outlasts its chunk by this) */
export const SUNG_MIN_READ_MS = 700;

/** a victim's last words start this long into the turn's moves */
export const LAST_WORDS_LEAD_MS = 150;
/** typing pace of last words; the bubble stays up after the shot, then fades */
export const LAST_WORDS_CHAR_MS = 45;
export const LAST_WORDS_HOLD_MS = 700;
export const LAST_WORDS_FADE_MS = 600;

export type SpeechMode = "all" | "highlights" | "off";

const spokenComm = (t: Turn, id: string) => {
  const c = t.players[id]?.verdict?.comm;
  return c && c.text && (c.type === "say" || c.type === "whisper" || c.type === "shout") ? c : null;
};

/**
 * Lines worth showing in "highlights" mode, as "turn:player": every shout and whisper, each player's first line of
 * the game, and any line that names another player's number.
 */
export function speechHighlights(ep: Episode): Set<string> {
  const out = new Set<string>();
  const spoke = new Set<string>();
  for (const t of ep.turns) {
    for (const p of t.start) {
      const c = spokenComm(t, p.id);
      if (!c) continue;
      const names = ep.playerIds.some((o) => o !== p.id && new RegExp(`\\b${o}\\b`).test(c.text!));
      if (c.type !== "say" || !spoke.has(p.id) || names) out.add(`${t.n}:${p.id}`);
      spoke.add(p.id);
    }
  }
  return out;
}

/** one move (a step, a run, a push): long enough to read as a person moving, not a jump between cells */
export const MOVE_MS = 1100;
/** leg cycles slowed to the move's pace, so feet don't skate */
const WALK_RATE = 0.75;
const RUN_RATE = 0.85;
export const HOLD_MS = 400;
export const BODY_MS = 600;

/*
 * Red-light pacing (ms at pace 1; ?pace=0.5 halves every beat). Order on a red turn:
 *   moves (MOVE_MS, while the doll starts turning, head first) -> the doll's slow turn -> her stare across the crowd
 *   -> frozen faces (reverse shot) -> the kills, one victim at a time (the first in slow motion; past `soloMax` victims
 *   the first `soloLead` are shown alone and the rest together, staggered) -> shock reaction -> pull back.
 */
export const CINE = {
  /** the doll's turning frames play this many times slower */
  dollTurnSlow: 3,
  /** after a warning (her head already sideways on "bone") she swings round at this rate instead: no slow turn */
  dollSnapRate: 1.25,
  /** the red turn after a warning starts this long after "bone" begins (the word rings on into it) */
  boneTurnMs: 120,
  stareMs: 900,
  /** red turns without eliminations: shorter stare and frozen beats (~3 s in all) */
  stareQuietMs: 700,
  frozenMs: 1100,
  frozenQuietMs: 500,
  /** the camera cuts to a victim this long before the shot lands */
  killLeadMs: 350,
  firstKillMs: 1450,
  killMs: 950,
  soloMax: 3,
  soloLead: 2,
  groupMs: 1150,
  /** group victims are shot one after another this far apart, so every shot is heard on its own */
  groupStaggerMs: 330,
  /** the kill beats are squeezed to fit this, but the shots in a group never come closer than minStaggerMs */
  killCapMs: 4000,
  minStaggerMs: 260,
  /** the first victim's fall plays at this rate */
  slowMo: 0.5,
  reactMs: 1300,
  pullMs: 800,
  /** red turns with kills end on a short beat of the doll still staring */
  endStareMs: 600,
  /** green after red: the doll's turn_back frames play this many times slower, then the song starts and the players
   * hold still this long before they move */
  turnBackSlow: 2,
  songLeadMs: 450,
  /** a green turn lasts at least the sung chunk plus this, so the song is never cut by the turn ending */
  songTailMs: 80,
  /** a cut verse (unwarned red) stops this far through its chunk, with a short fade */
  songCutFrac: 0.65,
  songCutFadeMs: 30,
  /** a warning turn without a timed last word: the head turns sideways this long after the song starts */
  sidewaysMs: 600,
  /** living players within this many cells (Chebyshev) of a victim flinch at the shot */
  flinchCells: 2,
};

/** `?pace=` -> pace multiplier for the red-light beats (1 = default; clamped to 0.25..3). */
export function parsePace(q: string | null | undefined): number {
  const v = Number(q);
  return q && Number.isFinite(v) && v > 0 ? Math.min(3, Math.max(0.25, v)) : 1;
}

/** What the turn script needs from the Watcher sheet, and the replay's pace (1 = default, 0.5 = twice as fast). */
export interface DollTiming { turning: number; gunOpen: number; pace: number; /** length of the turn_back tag (0 = none) */ turnBack?: number }

const DIR_VEC: Record<string, XY> = {
  N: [0, 1], NE: [1, 1], E: [1, 0], SE: [1, -1], S: [0, -1], SW: [-1, -1], W: [-1, 0], NW: [-1, 1],
};
export const dirVec = (d: string): XY => DIR_VEC[d] ?? [0, 0];

const FALLS = [
  { fall: "fall_back", body: "body_back", fade: "fade_back" },
  { fall: "fall_forward", body: "body_forward", fade: "fade_forward" },
  { fall: "crumple", body: "body_crumple", fade: "fade_crumple" },
  { fall: "fall_forward_bv", body: "body_forward_bv", fade: "fade_forward_bv" },
];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Deterministic fall style from the player and turn (the log's fall line index isn't in the reduced model). */
export function pickFall(id: string, n: number, anims: Anims) {
  const ok = FALLS.filter((f) => anims.has("fall", f.fall));
  if (!ok.length) return null;
  return ok[hash(`${id}:${n}`) % ok.length];
}

/** 8-way facing of every player at the start of each turn (index 0 = turn 1). Players start facing N (the Watcher). */
export function dirsByTurn(ep: Episode): Record<string, Dir8>[] {
  const cur: Record<string, Dir8> = {};
  for (const id of ep.playerIds) cur[id] = "n";
  const out: Record<string, Dir8>[] = [];
  for (const t of ep.turns) {
    out.push({ ...cur });
    const r = t.resolution;
    if (!r) continue;
    for (const m of r.moves) if (m.moved > 0 || m.bumped) cur[m.player] = dir8FromDir(m.dir, cur[m.player] ?? "n");
    for (const p of r.pushes) cur[p.pusher] = dir8FromDir(p.dir, cur[p.pusher] ?? "n");
  }
  return out;
}

/*
 * Push outcomes -> animations (pilot spec section 10, step 2; statuses from resolve.py: applied, partial, blocked,
 * conflict, cancelled).
 *   pusher:  applied/partial -> push; blocked/conflict (wall, fixed body, chain too long, mixed directions) ->
 *            push_blocked; cancelled because it was pushed itself -> push_cancel; two players pushing each other
 *            (both cancelled) -> push_lock.
 *   bodies:  the target moved 2 cells -> pushed_far; moved 1 cell driving a ripple chain -> pushed_through; else
 *            pushed. Later chain members -> jostled. A target whose push was blocked doesn't move -> bump.
 */
export interface PushRoles {
  /** pusher id -> its animation and the push direction */
  act: Map<string, { anim: string; dir: string; status: string }>;
  /** pushed / jostled / bumped body id -> its animation */
  hit: Map<string, string>;
}

export function pushRoles(res: Resolution | null | undefined): PushRoles {
  const act: PushRoles["act"] = new Map();
  const hit: PushRoles["hit"] = new Map();
  if (!res) return { act, hit };
  const pushes = res.pushes ?? [];
  const displaced = res.displaced ?? {};
  for (const p of pushes) {
    let anim: string;
    if (p.status === "cancelled") {
      const mutual = pushes.some((q) => q.pusher === p.target && q.target === p.pusher && q.status === "cancelled");
      anim = mutual ? "push_lock" : "push_cancel";
    } else anim = (p.cells_moved ?? 0) > 0 ? "push" : "push_blocked";
    act.set(p.pusher, { anim, dir: p.dir, status: p.status });
  }
  for (const p of pushes) for (const chain of p.chains ?? []) chain.forEach((id, i) => { if (i > 0 && displaced[id]) hit.set(id, "jostled"); });
  for (const p of pushes) {
    const d = displaced[p.target];
    if ((p.cells_moved ?? 0) > 0 && d) {
      const dist = Math.max(Math.abs(d.to[0] - d.from[0]), Math.abs(d.to[1] - d.from[1]));
      const through = (p.chains ?? []).some((c) => c.length > 1);
      hit.set(p.target, dist >= 2 || p.cells_moved >= 2 ? "pushed_far" : through ? "pushed_through" : "pushed");
    } else if (!d && (p.status === "blocked" || p.status === "conflict") && !hit.has(p.target)) hit.set(p.target, "bump");
  }
  for (const id of Object.keys(displaced)) if (!hit.has(id)) hit.set(id, "pushed");
  return { act, hit };
}

/** Facing of every player at the start of each turn (index 0 = turn 1). Players start facing N (towards the Watcher). */
export function facingByTurn(ep: Episode): Record<string, Facing>[] {
  const cur: Record<string, Facing> = {};
  for (const id of ep.playerIds) cur[id] = "back";
  const out: Record<string, Facing>[] = [];
  for (const t of ep.turns) {
    out.push({ ...cur });
    const r = t.resolution;
    if (!r) continue;
    for (const m of r.moves) if (m.moved > 0 || m.bumped) cur[m.player] = facingFromDir(m.dir, cur[m.player] ?? "back");
    for (const p of r.pushes) cur[p.pusher] = facingFromDir(p.dir, cur[p.pusher] ?? "back");
  }
  return out;
}

const seg = (s: Partial<Seg> & Pick<Seg, "t0" | "t1" | "from" | "to" | "kind" | "tag">): Seg => ({
  loop: false, alpha0: 1, alpha1: 1, ...s,
});

/**
 * The red-light beats and the staggered kills of one turn (pure timing, see CINE). `turned` = the light changed to red
 * this turn (the doll turns round); victims are shot nearest the line first.
 */
export function redTimeline(
  light: Light, turned: boolean, victims: { id: string; pos: XY }[], doll: DollTiming, snap = false,
): { beats: RedBeats | null; kills: Kill[] } {
  const p = Math.max(0.1, doll.pace);
  const order = [...victims].sort((a, b) => b.pos[1] - a.pos[1] || a.pos[0] - b.pos[0] || a.id.localeCompare(b.id));
  if (light !== "red") {
    // (no shots on green in Freeze; if one ever happens it fires right after the moves, staggered)
    const kills = order.map((v, i) => ({ id: v.id, pos: v.pos, at: MOVE_MS + i * CINE.groupStaggerMs * p, cut: MOVE_MS, group: true }));
    return { beats: null, kills };
  }
  // a warned red (her head turned sideways on "bone") snaps round; an unwarned one turns slowly for the drama
  const turnRate = snap ? CINE.dollSnapRate / p : 1 / (CINE.dollTurnSlow * p);
  const turnEnd = Math.max(MOVE_MS, turned ? doll.turning / turnRate : 0);
  const quiet = !order.length;
  const stareEnd = turnEnd + (quiet ? CINE.stareQuietMs : CINE.stareMs) * p;
  // a figure with a belly gun needs it open before the first shot
  const frozenEnd = Math.max(stareEnd + (quiet ? CINE.frozenQuietMs : CINE.frozenMs) * p, turnEnd + doll.gunOpen);
  const n = order.length;
  const solo = n <= CINE.soloMax ? n : CINE.soloLead;
  // beat lengths: solo victims, then one group beat whose shots are staggered
  const lens = order.slice(0, solo).map((_, i) => (i === 0 ? CINE.firstKillMs : CINE.killMs));
  const groupN = n - solo;
  if (groupN > 0) lens.push(CINE.groupMs + (groupN - 1) * CINE.groupStaggerMs);
  const sum = lens.reduce((a, b) => a + b, 0);
  const squeeze = sum > CINE.killCapMs ? CINE.killCapMs / sum : 1;
  const kills: Kill[] = [];
  let cut = frozenEnd;
  const lead = CINE.killLeadMs * p;
  lens.forEach((len, i) => {
    if (i < solo) kills.push({ id: order[i].id, pos: order[i].pos, cut, at: cut + lead, group: false });
    else {
      const gap = Math.max(CINE.minStaggerMs, CINE.groupStaggerMs * squeeze) * p;
      order.slice(solo).forEach((v, j) => kills.push({ id: v.id, pos: v.pos, cut, at: cut + lead + j * gap, group: true }));
      cut += Math.max(len * squeeze, CINE.groupMs * squeeze + (groupN - 1) * gap / p) * p;
      return;
    }
    cut += len * squeeze * p;
  });
  const killEnd = cut;
  const reactEnd = n ? killEnd + CINE.reactMs * p : killEnd;
  return { beats: { turnEnd, stareEnd, frozenEnd, killEnd, reactEnd, turnRate, turned }, kills };
}

/**
 * The sprite actions for one turn. `facing` = 8-way facings at the start of the turn (from dirsByTurn).
 * `doll` = the Watcher's turning / gun-open lengths and the pace; red turns follow the beats of redTimeline.
 * `prevLight` = the previous turn's light (the doll only turns round when it changes).
 */
export function buildTurnScript(
  ep: Episode, turn: Turn, facing: Record<string, Dir8>, anims: Anims, doll: DollTiming = { turning: 0, gunOpen: 0, pace: 1 },
  corpses: Corpse[] = [], speechMode: SpeechMode = "all", highlights: Set<string> | null = null, prevLight: Light = turn.light,
  songIn: SongIn = { song: null, headCue: false, prevHeadCue: false },
): TurnScript {
  const res = turn.resolution;
  const light = turn.light;
  const edge = ep.field.finish === "edge";
  const moves = new Map((res?.moves ?? []).map((m) => [m.player, m]));
  const displaced = res?.displaced ?? {};
  const roles = pushRoles(res);
  const elim = new Map((res?.eliminations ?? []).map((e) => [e.player, e]));
  const crossed = new Set((res?.crossings ?? []).map((c) => c.player));
  const standKind = "idle_frozen";
  // standing is the plain idle pose on red too: frozen players stop dead, arms down (the sheet's frozen pose has the
  // hands up, which read as a surrender)
  const standTag = (f: Dir8) => `idle_${f}`;
  const walkKind = (cells: number) => (cells >= 2 && anims.has("run", "run_s") ? "run" : "walk");
  const tagOf = (anim: string, f: Dir8) => `${anim}_${f}`;

  const actors: Record<string, Seg[]> = {};
  // Players shot in earlier turns lie where they fell (inserted first so they draw under the living on the same row).
  for (const c of corpses) actors[c.id] = [seg({ t0: 0, t1: 1e9, from: c.pos, to: c.pos, kind: "fall", tag: c.tag, loop: true })];
  // 1. The red-light beats and each victim's shot time; the elimination timeline sets `total`.
  const warned = songIn.prevHeadCue && prevLight === "green";
  const { beats, kills } = redTimeline(light, prevLight !== light, [...elim.values()].map((e) => ({ id: e.player, pos: e.pos as XY })), doll, warned);
  const killAt = new Map(kills.map((k) => [k.id, k]));
  let total = MOVE_MS + HOLD_MS;
  if (beats) total = Math.max(total, kills.length ? beats.reactEnd + (CINE.pullMs + CINE.endStareMs) * doll.pace : beats.frozenEnd);
  const shotAt: number | null = kills.length ? Math.min(...kills.map((k) => k.at)) : null;
  const falls = new Map<string, { f: (typeof FALLS)[number]; rate: number }>();
  for (const [id] of elim) {
    const f = pickFall(id, turn.n, anims);
    if (!f) continue;
    // the first victim falls in slow motion (red turns)
    const rate = beats && kills[0]?.id === id ? CINE.slowMo : 1;
    falls.set(id, { f, rate });
    total = Math.max(total, killAt.get(id)!.at + anims.dur("fall", f.fall) / rate + BODY_MS + 150);
  }
  /** an in-place one-shot plays out in full (push_blocked is longer than a move), but a victim must be standing at its shot */
  const holdEnd = (id: string, d: number) => {
    const e = Math.max(MOVE_MS, d);
    const k = killAt.get(id);
    return k ? Math.min(e, k.at) : Math.min(e, total);
  };

  for (const s of turn.start) {
    if (s.status !== "on_field") continue;
    const id = s.id;
    const f0 = facing[id] ?? "n";
    const m = moves.get(id);
    const act = roles.act.get(id);
    const hitAnim = roles.hit.get(id);
    const disp = displaced[id];
    const segs: Seg[] = [];
    let at: XY = s.pos;
    let f: Dir8 = f0;
    let t = 0;
    const steps = (mv: typeof m) => Boolean(mv && mv.moved > 0 && (mv.from[0] !== mv.to[0] || mv.from[1] !== mv.to[1]));

    if (disp && !steps(m)) {
      // pushed (or carried by a ripple): the anim jolts in place while the sprite slides to the new cell
      const to = disp.to as XY;
      let kind = "pushed", anim = hitAnim ?? "pushed";
      if (act?.anim === "push_cancel" || act?.anim === "push_lock") { kind = "push"; anim = "push_cancel"; f = dir8FromDir(act.dir, f0); }
      const ok = anims.has(kind, tagOf(anim, f));
      segs.push(seg({ t0: 0, t1: MOVE_MS, from: at, to, kind: ok ? kind : standKind, tag: ok ? tagOf(anim, f) : standTag(f), loop: !ok, ease: "out" }));
      at = to; t = MOVE_MS;
    } else if (act) {
      f = dir8FromDir(act.dir, f0);
      const tag = tagOf(act.anim, f);
      const ok = anims.has("push", tag);
      const lock = act.anim === "push_lock";
      if (steps(m)) {
        // push-through: shove, then step into the target's old cell while the target slides on
        const half = MOVE_MS / 2;
        segs.push(seg({ t0: 0, t1: half, from: at, to: at, kind: ok ? "push" : standKind, tag: ok ? tag : standTag(f), loop: !ok, lunge: ok ? undefined : dirVec(act.dir) }));
        segs.push(seg({ t0: half, t1: MOVE_MS, from: m!.from, to: m!.to, kind: "walk", tag: tagOf("walk", f), loop: true, ease: "inout", rate: WALK_RATE }));
        at = m!.to; t = MOVE_MS;
      } else {
        const end = ok ? holdEnd(id, anims.dur("push", tag) * (lock ? 2 : 1)) : MOVE_MS;
        segs.push(seg({
          t0: 0, t1: end, from: at, to: at,
          kind: ok ? "push" : standKind, tag: ok ? tag : standTag(f), loop: !ok || lock,
          lunge: ok ? undefined : dirVec(act.dir),
        }));
        t = end;
      }
    } else if (m && steps(m)) {
      f = dir8FromDir(m.dir, f0);
      const kind = walkKind(m.cells);
      const k = anims.has(kind, tagOf(kind, f)) ? kind : "walk";
      const leaving = crossed.has(id) && edge;
      segs.push(seg({ t0: 0, t1: MOVE_MS, from: m.from, to: m.to, kind: k, tag: tagOf(k, f), loop: true, alpha1: leaving ? 0.0 : 1, ease: "inout", rate: k === "run" ? RUN_RATE : WALK_RATE }));
      at = m.to; t = MOVE_MS;
    } else if ((m && m.bumped) || hitAnim === "bump") {
      // walked into something, or shoved by a push that couldn't move it (own facing)
      if (m && m.bumped) f = dir8FromDir(m.dir, f0);
      const has = anims.has("bump", tagOf("bump", f));
      const end = has ? holdEnd(id, anims.dur("bump", tagOf("bump", f))) : MOVE_MS;
      segs.push(seg({
        t0: 0, t1: end, from: at, to: at,
        kind: has ? "bump" : standKind, tag: has ? tagOf("bump", f) : standTag(f), loop: !has,
        lunge: has || !m ? undefined : dirVec(m.dir),
      }));
      t = end;
    }

    const fall = falls.get(id);
    const shot = killAt.get(id)?.at ?? 0;
    if (fall) {
      const pos = elim.get(id)!.pos;
      if (t < shot) { segs.push(seg({ t0: t, t1: shot, from: at, to: at, kind: standKind, tag: standTag(f), loop: true })); t = shot; }
      const fd = anims.dur("fall", fall.f.fall) / fall.rate;
      segs.push(seg({ t0: t, t1: t + fd, from: pos, to: pos, kind: "fall", tag: fall.f.fall, rate: fall.rate }));
      segs.push(seg({ t0: t + fd, t1: total, from: pos, to: pos, kind: "fall", tag: fall.f.body, loop: true }));
    } else if (elim.has(id)) {
      // no fall sheet: stand frozen, then vanish
      segs.push(seg({ t0: t, t1: shot + 300, from: at, to: at, kind: standKind, tag: standTag(f), loop: true }));
      segs.push(seg({ t0: shot + 300, t1: total, from: at, to: at, kind: "none", tag: "" }));
    } else if (crossed.has(id) && edge) {
      segs.push(seg({ t0: t, t1: total, from: at, to: at, kind: "none", tag: "" }));
    } else {
      segs.push(seg({ t0: t, t1: total, from: at, to: at, kind: standKind, tag: standTag(f), loop: true }));
    }
    actors[id] = segs.filter((x) => x.t1 > x.t0 || x.kind === "none");
  }

  // wounds land with the first shot (or, without kills, after the stare)
  const woundAt = shotAt ?? (beats ? beats.stareEnd : MOVE_MS);
  const wounded = (res?.hits ?? []).filter((h) => h.after > 0).map((h) => ({ id: h.player, at: woundAt }));
  // living players next to a victim flinch at its shot (victims still standing count too)
  const flinch: { id: string; at: number }[] = [];
  for (const k of kills) {
    for (const s of turn.start) {
      if (s.status !== "on_field" || s.id === k.id || (killAt.has(s.id) && killAt.get(s.id)!.at <= k.at)) continue;
      const end = actors[s.id]?.length ? actors[s.id][actors[s.id].length - 1].to : s.pos;
      if (Math.max(Math.abs(end[0] - k.pos[0]), Math.abs(end[1] - k.pos[1])) <= CINE.flinchCells) flinch.push({ id: s.id, at: k.at });
    }
  }
  // 2. Speech pops into the chat panel while the moves play; the turn stays up long enough to read the last line.
  const speech: Speech[] = [];
  let hiddenSpeech = 0;
  const lines = turn.start.map((p) => ({ id: p.id, c: spokenComm(turn, p.id) })).filter((x) => x.c);
  const keep = lines.filter((x) => speechMode === "all" || (speechMode === "highlights" && highlights?.has(`${turn.n}:${x.id}`)));
  hiddenSpeech = lines.length - keep.length;
  // on a sung green turn the chat keeps time with the song: every line is in before the chunk ends
  // (a chunk the take carries on from lasts exactly until the next chunk starts: its span, natural pause included)
  const sungMs = light === "green" && songIn.song ? songIn.song.full?.span ?? songIn.song.dur : null;
  // (on the warning turn the lines are all in before "bone")
  const boneMs = sungMs !== null && songIn.song?.final && songIn.song.lastWordMs ? songIn.song.lastWordMs : null;
  // (sung: the last line lands early enough to be read before the chunk ends, so the turn need not outlast the song)
  const budget = sungMs !== null
    ? Math.max(0, Math.min(sungMs - SUNG_READ_MS, (boneMs ?? Infinity) - SUNG_END_MS))
    : SPEECH_BUDGET_MS;
  // lines arrive as a quick burst with the moves (CHAT_BURST_MS), not one by one; the chat panel keeps them up into
  // the turns that follow, so nobody has to wait for them
  const burst = Math.min(budget, CHAT_BURST_MS);
  const gap = keep.length < 2 ? 0 : Math.min(CHAT_GAP_MS, burst / (keep.length - 1));
  keep.forEach(({ id, c }, i) => {
    speech.push({ id, type: c!.type as Speech["type"], text: c!.text!, to: c!.type === "whisper" ? (c!.to_id ?? c!.to ?? null) : null, t0: Math.round(i * gap) });
  });
  // (the turn is never held open for reading: the chat log carries the lines on)
  // 3. Green after red: everyone holds still (frozen, in their starting facing) while the doll turns her back and the
  //    song starts; the whole move timeline above then runs from songAt.
  //    A cut verse (unwarned red) does the same with the doll's song: everyone holds while she sings part of a chunk,
  //    then the song stops and the red beats run from there (redLead).
  const sg = songIn.song;
  const shiftAll = (by: number, holdTag: (id: string) => string) => {
    const dead = new Set(corpses.map((c) => c.id));
    for (const [id, segs] of Object.entries(actors)) {
      if (dead.has(id) || !segs.length) continue;
      const hold = seg({ t0: 0, t1: by, from: segs[0].from, to: segs[0].from, kind: standKind, tag: holdTag(id), loop: true });
      actors[id] = [hold, ...segs.map((x) => ({ ...x, t0: x.t0 + by, t1: x.t1 + by }))];
    }
    for (const k of kills) { k.at += by; k.cut += by; }
    for (const w of wounded) w.at += by;
    for (const f of flinch) f.at += by;
    for (const l of speech) l.t0 += by;
    total += by;
  };
  let turnBack: TurnScript["turnBack"] = null;
  let songAt = 0;
  let redLead = 0;
  if (light === "green" && prevLight === "red" && (doll.turnBack ?? 0) > 0) {
    const p = Math.max(0.1, doll.pace);
    const rate = 1 / (CINE.turnBackSlow * p);
    const end = doll.turnBack! / rate;
    songAt = Math.round(end + CINE.songLeadMs * p);
    turnBack = { end, songAt, rate };
    shiftAll(songAt, (id) => `idle_${facing[id] ?? "n"}`);
  }
  let shiftedBeats = beats;
  if (light === "red" && sg?.cut && prevLight !== "red") {
    redLead = Math.round(sg.dur * CINE.songCutFrac);
    shiftAll(redLead, (id) => `idle_${facing[id] ?? "n"}`);
    if (beats) {
      shiftedBeats = { ...beats, turnEnd: beats.turnEnd + redLead, stareEnd: beats.stareEnd + redLead, frozenEnd: beats.frozenEnd + redLead, killEnd: beats.killEnd + redLead, reactEnd: beats.reactEnd + redLead };
    }
  }
  // 4. The song: the chunk starts at songAt (after any turn back), or at 0 on a cut red turn. A green turn lasts until
  //    the chunk has been sung; on the warning turn the head snaps sideways on the last word.
  let song: ScriptSong | null = null;
  if (sg && (light === "green" || (sg.cut && prevLight !== "red"))) {
    const at = light === "green" ? songAt : 0;
    const cutAt = light === "red" ? at + redLead : null;
    const lastWordAt = sg.final && sg.lastWordMs !== null && sg.lastWordMs > 0 ? at + sg.lastWordMs : null;
    const f = sg.full;
    // the whole take: the clip started before this turn (at the verse's first chunk) and plays on into the next turn
    song = f
      ? { file: f.file, words: sg.words, at: at - f.at, dur: f.dur, cutAt, final: sg.final, lastWordAt, key: f.key }
      : { file: sg.file, words: sg.words, at, dur: sg.dur, cutAt, final: sg.final, lastWordAt };
    // in the middle of a take the turn is exactly as long as its part of the song, so the song never waits
    if (light === "green" && f && f.span !== null) total = at + f.span;
    else if (light === "green") total = Math.max(total, at + sg.dur + CINE.songTailMs);
  }
  let sideways: number | null = null;
  if (light === "green" && songIn.headCue) {
    sideways = song?.lastWordAt ?? Math.round(songAt + CINE.sidewaysMs * Math.max(0.1, doll.pace));
    // red next: the turn ends right on "bone" and she swings round at the start of the red turn (carrySongs lets the
    // word ring on); a false alarm holds sideways a moment
    if (songIn.nextRed) total = Math.max(sideways + CINE.boneTurnMs, songAt + MOVE_MS + HOLD_MS);
    else total = Math.max(total, sideways + HOLD_MS);
  }
  const fromSideways = songIn.prevHeadCue && prevLight === "green";
  const firstShot = kills.length ? Math.min(...kills.map((k) => k.at)) : null;
  const lastWords: TurnScript["lastWords"] = [];
  // the shot (a kill, or a wound the player survives) that cuts each speaker off
  const shotOf = new Map<string, number>([...wounded.map((w) => [w.id, w.at] as const), ...kills.map((k) => [k.id, k.at] as const)]);
  for (const [id, cut] of shotOf) {
    const why = res?.caught?.[id] ?? [];
    const c = spokenComm(turn, id);
    if (!c || (c.type !== "say" && c.type !== "shout") || !why.some((x) => x === "say" || x === "shout")) continue;
    // spoken as the turn's moves play (after any cut verse), so it is in the air while the doll turns and stares
    lastWords.push({ id, type: c.type, text: c.text!, at: redLead + LAST_WORDS_LEAD_MS, cut });
  }
  // 5. Wounds (the `hit` sheet): a player wounded on an earlier turn of this episode, and still below full health,
  //    stands hunched (the hit's held last frame); a player wounded now plays the hit at its shot and holds the hunch to
  //    the end of the turn. Sheets without the tags fall back to the plain standing pose (alt) and the red flash.
  const healthMax = ep.field.healthMax;
  const startHp = new Map(turn.start.map((p) => [p.id, p.health]));
  const hurtBefore = new Set<string>();
  if (healthMax !== null && healthMax !== undefined) {
    for (const t2 of ep.turns) {
      if (t2.n >= turn.n) break;
      for (const h of t2.resolution?.hits ?? []) if (h.after > 0) hurtBefore.add(h.player);
    }
    for (const id of [...hurtBefore]) {
      const hp = startHp.get(id);
      if (hp === null || hp === undefined || hp >= healthMax) hurtBefore.delete(id);
    }
  }
  const hitTag = (tag: string) => {
    const sp = splitDirTag(tag);
    return sp ? `hit_${sp.dir}` : null;
  };
  for (const id of hurtBefore) {
    const segs = actors[id];
    if (!segs) continue;
    actors[id] = segs.map((x) => {
      const h = x.kind === standKind && x.from[0] === x.to[0] && x.from[1] === x.to[1] ? hitTag(x.tag) : null;
      return h && anims.has("hit", h) ? { ...x, kind: "hit", tag: h, loop: false, last: true, alt: { kind: x.kind, tag: x.tag } } : x;
    });
  }
  for (const w of wounded) {
    const segs = actors[w.id];
    const cur = segs ? segAt(segs, w.at) : null;
    if (!segs || !cur || cur.t0 > w.at || cur.from[0] !== cur.to[0] || cur.from[1] !== cur.to[1]) continue;
    if (cur.kind !== standKind && !(cur.kind === "hit" && cur.last)) continue;
    const base = cur.alt ?? { kind: cur.kind, tag: cur.tag };
    const h = hitTag(base.tag);
    if (!h || !anims.has("hit", h)) continue;
    const keep = segs.filter((x) => x !== cur && x.t1 <= w.at).concat(cur.t0 < w.at ? [{ ...cur, t1: w.at }] : []);
    keep.push(seg({ t0: w.at, t1: Math.max(total, cur.t1), from: cur.to, to: cur.to, kind: "hit", tag: h, alt: base }));
    actors[w.id] = keep;
  }
  return {
    n: turn.n, light, total, actors, wounded, shotAt: firstShot ?? shotAt, shots: kills, flinch, beats: shiftedBeats, turnBack, songAt,
    song, sideways, fromSideways, redLead, speech, hiddenSpeech, lastWords,
  };
}

/**
 * A warning turn ends on "bone" (see buildTurnScript): the rest of the chunk rings on into the red turn that follows,
 * as the same sounding (`key`), at a negative start. Mutates and returns the scripts.
 */
export function carrySongs(scripts: TurnScript[]): TurnScript[] {
  scripts.forEach((a, i) => {
    const b = scripts[i + 1];
    if (!a.song || a.light !== "green" || a.sideways === null || !b || b.light !== "red" || b.song) return;
    if (a.song.at + a.song.dur <= a.total) return;
    a.song.key ??= String(a.n);
    b.song = { ...a.song, at: a.song.at - a.total, cutAt: null, lastWordAt: null, key: a.song.key };
  });
  return scripts;
}

export interface Corpse { id: string; pos: XY; tag: string }

/** Bodies on the field at the start of each turn (index 0 = turn 1): everyone shot in an earlier turn, in fall order. */
export function corpsesByTurn(ep: Episode, anims: Anims): Corpse[][] {
  const cur: Corpse[] = [];
  const out: Corpse[][] = [];
  for (const t of ep.turns) {
    out.push([...cur]);
    for (const e of t.resolution?.eliminations ?? []) {
      const f = pickFall(e.player, t.n, anims);
      if (f) cur.push({ id: e.player, pos: e.pos, tag: f.body });
    }
  }
  return out;
}

/** The segment active at time t (the last one if t is past the end). */
export function segAt(segs: Seg[], t: number): Seg | null {
  if (!segs.length) return null;
  for (const s of segs) if (t >= s.t0 && t < s.t1) return s;
  return segs[segs.length - 1];
}

/** Pose of an actor at time t: cell position (fractional), alpha, and the segment. */
export function poseAt(segs: Seg[], t: number) {
  const s = segAt(segs, t);
  if (!s) return null;
  const u = s.t1 > s.t0 ? Math.min(1, Math.max(0, (t - s.t0) / (s.t1 - s.t0))) : 1;
  // half linear, half smoothstep: soft start and stop without a standstill at either end
  const e = s.ease === "inout" ? 0.5 * u + 0.5 * u * u * (3 - 2 * u) : s.ease === "out" ? 1 - (1 - u) * (1 - u) : u;
  return {
    seg: s,
    u,
    x: s.from[0] + (s.to[0] - s.from[0]) * e,
    y: s.from[1] + (s.to[1] - s.from[1]) * e,
    alpha: s.alpha0 + (s.alpha1 - s.alpha0) * u,
    elapsed: (t - s.t0) * (s.rate ?? 1),
  };
}

/** Frame index within a tag at `elapsed` ms. Looping tags repeat; one-shots hold their last frame. */
export function frameAt(durs: number[], elapsed: number, loop: boolean): number {
  const total = durs.reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;
  let e = loop ? elapsed % total : Math.min(elapsed, total - 1);
  if (e < 0) e = 0;
  for (let i = 0; i < durs.length; i++) {
    if (e < durs[i]) return i;
    e -= durs[i];
  }
  return durs.length - 1;
}

/**
 * Which Watcher animation plays at time t of a turn (the watcher_* sheet: away, turning, facing, turn_back, fire).
 * With a sheet that has gun_open/gun_fire/gun_close (the doll), the belly gun opens before the shot so that the
 * first gun_fire frame lands exactly at shotAt. `turnRate` slows her turn: script.beats.turnRate on red,
 * script.turnBack.rate on green after red (see turnRateOf).
 */
export function watcherAt(
  light: Light, prevLight: Light, t: number, shotAt: number | null, durOf: (tag: string) => number, turnRate = 1,
  head: { sideways?: number | null; fromSideways?: boolean; redLead?: number } = {},
): { tag: string; elapsed: number; loop: boolean } {
  const rest = light === "red" ? "facing" : "away";
  // the head's sideways look is the first frame of `turning` (head round, body still away)
  const sidewaysPose = { tag: "turning", elapsed: 0, loop: false };
  if (light === "green") {
    if (head.sideways != null && t >= head.sideways && durOf("turning") > 0) return sidewaysPose;
    // false alarm: she was sideways at the end of the last turn and turns back (the turn_back frames from the side)
    if (head.fromSideways && prevLight === "green" && durOf("turn_back") > 0) {
      const d = durOf("turn_back"), from = d / 3;
      if (from + t < d) return { tag: "turn_back", elapsed: from + t, loop: false };
      return { tag: rest, elapsed: t, loop: true };
    }
  }
  // a cut verse: she sings facing away until the song stops, then swings round (the red beats are shifted to match)
  const lead = light === "red" ? head.redLead ?? 0 : 0;
  if (lead > 0 && t < lead) return { tag: "away", elapsed: t, loop: true };
  if (shotAt !== null && durOf("gun_fire") > 0) {
    const open = durOf("gun_open"), fire = durOf("gun_fire"), close = durOf("gun_close");
    if (t >= shotAt - open && t < shotAt) return { tag: "gun_open", elapsed: t - (shotAt - open), loop: false };
    if (t >= shotAt && t < shotAt + fire) return { tag: "gun_fire", elapsed: t - shotAt, loop: false };
    if (t >= shotAt + fire && t < shotAt + fire + close) return { tag: "gun_close", elapsed: t - shotAt - fire, loop: false };
  } else if (shotAt !== null && t >= shotAt) {
    const d = durOf("fire");
    return t < shotAt + d ? { tag: "fire", elapsed: t - shotAt, loop: false } : { tag: "facing", elapsed: t, loop: true };
  }
  if (prevLight !== light) {
    const tag = light === "red" ? "turning" : "turn_back";
    const rate = turnRate;
    const u = t - lead;
    if (u * rate < durOf(tag)) return { tag, elapsed: u * rate, loop: false };
  }
  return { tag: rest, elapsed: t, loop: true };
}

/** The head cue options of watcherAt for a turn script. */
export const headOf = (script: TurnScript | undefined) =>
  ({ sideways: script?.sideways ?? null, fromSideways: script?.fromSideways ?? false, redLead: script?.redLead ?? 0 });

/** The doll's turn playback rate for a turn script (red: the slow turn; green after red: the slow turn back). */
export const turnRateOf = (script: TurnScript | undefined) => script?.beats?.turnRate ?? script?.turnBack?.rate ?? 1;

/*
 * Camera direction. Each turn gets a shot list; every change of shot is a hard cut, and within a shot the zoom
 * moves from z0 to z1 (a slow push-in or pull-back). `beat` names the red-light beat (the 3D stage frames each one
 * its own way; the 2D replay only uses view, zoom and focus).
 *   green: wide, slow drift
 *   red:   moves (wide) -> push in on the doll as she turns -> her stare -> frozen faces (reverse shot, lateral dolly)
 *          -> each victim in turn (the rest as a group) -> the living nearest the victims -> pull back wide
 */
export type View = "wide" | "reverse";
export type Focus = "watcher" | "center" | XY;
export type Beat = "wide" | "turnaway" | "moves" | "doll" | "stare" | "frozen" | "kill" | "group" | "react" | "pull" | "endstare";
export interface Shot {
  t0: number; t1: number; view: View; z0: number; z1: number; focus: Focus;
  beat?: Beat;
  /** the players this shot is about (victims of a kill / group beat, the living of the reaction) */
  ids?: string[];
}

const centroid = (pts: XY[]): XY => [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
const spreadOf = (pts: XY[], c: XY) => Math.max(0, ...pts.map((p) => Math.max(Math.abs(p[0] - c[0]), Math.abs(p[1] - c[1]))));

/** The living players to show reacting: those who flinched (most flinches first), else the nearest to the victims. */
export function reactors(script: TurnScript, max = 3): string[] {
  const end = (id: string) => script.actors[id]?.[script.actors[id].length - 1];
  const living = Object.keys(script.actors).filter((id) => { const s = end(id); return s && s.kind !== "fall" && s.kind !== "none"; });
  const vic = script.shots.map((k) => k.pos);
  if (!vic.length || !living.length) return [];
  const d = (id: string) => Math.min(...vic.map((v) => Math.max(Math.abs(end(id)!.to[0] - v[0]), Math.abs(end(id)!.to[1] - v[1]))));
  const fl = (id: string) => script.flinch.filter((f) => f.id === id).length;
  return [...living].sort((a, b) => fl(b) - fl(a) || d(a) - d(b) || a.localeCompare(b)).slice(0, max);
}

export function planShots(script: TurnScript): Shot[] {
  const T = script.total;
  const b = script.beats;
  if (script.light !== "red" || !b) {
    // green after red: on the doll as she turns her back, then wide as the song starts and the players move
    const tb = script.turnBack;
    if (!tb) return [{ t0: 0, t1: T, view: "wide", z0: 1, z1: 1.06, focus: "center", beat: "wide" }];
    return [
      { t0: 0, t1: tb.end, view: "wide", z0: 2.1, z1: 1.5, focus: "watcher", beat: "turnaway" },
      { t0: tb.end, t1: T, view: "wide", z0: 1, z1: 1.06, focus: "center", beat: "wide" },
    ];
  }
  const shots: Shot[] = [];
  const push = (s: Shot) => { if (s.t1 - s.t0 > 1) shots.push(s); };
  // a cut verse: wide on the field while she still sings, then the usual beats
  const L = script.redLead;
  push({ t0: 0, t1: L, view: "wide", z0: 1, z1: 1.06, focus: "center", beat: "wide" });
  push({ t0: L, t1: Math.min(L + MOVE_MS, b.turnEnd), view: "wide", z0: 1, z1: 1.05, focus: "center", beat: "moves" });
  push({ t0: L + MOVE_MS, t1: b.turnEnd, view: "wide", z0: 1.7, z1: 2.6, focus: "watcher", beat: "doll" });
  push({ t0: b.turnEnd, t1: b.stareEnd, view: "wide", z0: 2.75, z1: 2.95, focus: "watcher", beat: "stare" });
  push({ t0: b.stareEnd, t1: b.frozenEnd, view: "reverse", z0: 1.0, z1: 1.06, focus: "center", beat: "frozen" });
  const kills = script.shots;
  if (!kills.length) {
    if (b.frozenEnd < T) push({ t0: b.frozenEnd, t1: T, view: "reverse", z0: 1.06, z1: 1.1, focus: "center", beat: "frozen" });
    return shots;
  }
  const solo = kills.filter((k) => !k.group);
  const group = kills.filter((k) => k.group);
  solo.forEach((k, i) => {
    const next = solo[i + 1]?.cut ?? group[0]?.cut ?? b.killEnd;
    push({ t0: k.cut, t1: next, view: "wide", z0: i === 0 ? 1.9 : 1.8, z1: i === 0 ? 2.25 : 1.95, focus: k.pos, beat: "kill", ids: [k.id] });
  });
  if (group.length) {
    const pts = group.map((k) => k.pos);
    const c = centroid(pts);
    const sp = spreadOf(pts, c);
    const z = sp <= 1 ? 1.7 : sp <= 3 ? 1.35 : 1.1;
    push({ t0: group[0].cut, t1: b.killEnd, view: "wide", z0: z, z1: z * 1.06, focus: c, beat: "group", ids: group.map((k) => k.id) });
  }
  const who = reactors(script);
  if (who.length) {
    const pts = who.map((id) => script.actors[id][script.actors[id].length - 1].to);
    push({ t0: b.killEnd, t1: b.reactEnd, view: "wide", z0: 1.85, z1: 2.0, focus: centroid(pts), beat: "react", ids: who });
  } else push({ t0: b.killEnd, t1: b.reactEnd, view: "wide", z0: 1.3, z1: 1.2, focus: "center", beat: "react" });
  // pull back wide, then end on the doll still staring (the next green turn opens with her turning away)
  const endStare = b.reactEnd + (T - b.reactEnd) * (CINE.pullMs / (CINE.pullMs + CINE.endStareMs));
  push({ t0: b.reactEnd, t1: endStare, view: "wide", z0: 1.2, z1: 0.95, focus: "center", beat: "pull" });
  push({ t0: endStare, t1: T, view: "wide", z0: 2.3, z1: 2.4, focus: "watcher", beat: "endstare" });
  return shots;
}

/** The shot at time t and how far into it we are (0..1, eased). */
export function shotAt(shots: Shot[], t: number): { shot: Shot; zoom: number } | null {
  const s = shots.find((x) => t >= x.t0 && t < x.t1) ?? shots[shots.length - 1];
  if (!s) return null;
  const u = Math.min(1, Math.max(0, (t - s.t0) / Math.max(1, s.t1 - s.t0)));
  const e = u * u * (3 - 2 * u);
  return { shot: s, zoom: s.z0 + (s.z1 - s.z0) * e };
}

/** Sprite tag as seen from the reverse camera: every 8-way view turns 180 degrees (n <-> s, ne <-> sw, ...). */
export function reverseTag(tag: string): string {
  if (tag.startsWith("fall_forward") || tag.startsWith("body_forward") || tag.startsWith("fade_forward")) {
    return tag.endsWith("_bv") ? tag.slice(0, -3) : `${tag}_bv`;
  }
  if (/^(fall|body|fade|crumple)/.test(tag)) return tag; // other falls are directions, not views
  const sp = splitDirTag(tag);
  return sp ? `${sp.anim}_${oppositeDir(sp.dir)}` : tag;
}

/** Watcher tag as seen from behind it: what faces the field shows its back (the away frames), and vice versa. */
export function reverseWatcherTag(tag: string): string {
  return ({ away: "facing", facing: "away", turning: "turn_back", turn_back: "turning" } as Record<string, string>)[tag] ?? "away";
}
