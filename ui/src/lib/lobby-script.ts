/*
 * The 3D waiting-room replay (decisions 100-105): pure functions only. lobbyData() reduces a parsed episode to what the
 * room shows (positions, moves and what each player said, whispered, shouted or gestured; never thoughts or notes).
 * buildLobbyScript() turns that into one global timeline: a title card, each round (moves, then the talk in groups of
 * nearby speakers, one camera shot per group), then the end card. The component (components/lobby-replay.tsx) only
 * plays this back.
 */
import { MOVE_MS, type Dir8 } from "./pixel";
import { commTargets, gestureText } from "./format";
import type { Comm, Episode, XY } from "./types";

/* ---------- data (built on the server, sent to the client) ---------- */

export type LineType = "say" | "whisper" | "shout" | "gesture";

export interface LobbyLine {
  id: string;
  type: LineType;
  /** what was said, or the gesture as a short action ("nods at 134") */
  text: string;
  /** the player(s) it was addressed to (say to, whisper, gesture target), present in the room */
  to: string[];
}

export interface LobbyMove { id: string; dir: string; from: XY; to: XY; moved: boolean; bumped: boolean }

export interface LobbyRoundData {
  n: number;
  start: Record<string, XY>;
  end: Record<string, XY>;
  moves: LobbyMove[];
  lines: LobbyLine[];
}

export interface LobbyData {
  id: string;
  episode: string;
  width: number;
  height: number;
  /** players in the room (absent players are left out) */
  ids: string[];
  planned: number;
  rounds: LobbyRoundData[];
  ended: boolean;
}

const lineOf = (c: Comm | null | undefined, id: string, present: Set<string>): LobbyLine | null => {
  if (!c || !c.type || c.type === "none") return null;
  const type = c.type as LineType;
  if (type !== "say" && type !== "whisper" && type !== "shout" && type !== "gesture") return null;
  const to = (type === "gesture" ? (c.target_id ?? c.target ? [String(c.target_id ?? c.target)] : []) : commTargets(c)).filter((t) => t !== id && present.has(t));
  const text = type === "gesture" ? gestureText(c) : String(c.text ?? "").trim();
  if (!text) return null;
  return { id, type, text, to };
};

/** The waiting room of a parsed episode, or null. Only what players did and said (no thoughts, feelings or notes). */
export function lobbyData(ep: Episode, id: string): LobbyData | null {
  const pl = ep.preLobby;
  if (!pl) return null;
  const ids = Object.keys(pl.startPositions).sort();
  const present = new Set(ids);
  const rounds: LobbyRoundData[] = [];
  let prevEnd: Record<string, XY> = { ...pl.startPositions };
  pl.played.forEach((r, i) => {
    if (!r) return;
    const start = { ...prevEnd, ...(r.start ?? {}) };
    const end = { ...start, ...(r.end ?? {}) };
    const moves: LobbyMove[] = (r.moves ?? []).filter((m) => present.has(m.player)).map((m) => ({
      id: m.player, dir: m.dir, from: m.from, to: m.to,
      moved: m.moved > 0 && (m.from[0] !== m.to[0] || m.from[1] !== m.to[1]), bumped: Boolean(m.bumped),
    }));
    const lines: LobbyLine[] = [];
    for (const pid of ids) {
      const v = r.players[pid]?.verdict;
      if (!v) continue;
      const a = lineOf(v.comm, pid, present);
      if (a) lines.push(a);
      const b = lineOf(v.whisper ?? null, pid, present);
      if (b) lines.push(b);
    }
    rounds.push({ n: i + 1, start, end, moves, lines });
    prevEnd = end;
  });
  return { id, episode: ep.episode, width: pl.width, height: pl.height, ids, planned: pl.rounds || rounds.length, rounds, ended: pl.ended };
}

/* ---------- timing ---------- */

export const LOBBY_T = {
  /** the title card */
  introMs: 3400,
  /** the end card ("The game begins") */
  endMs: 7000,
  /** moves start this long into a round (the establishing shot), and last MOVE_MS */
  moveAt: 500,
  /** the talk starts after the moves */
  talkAt: 500 + MOVE_MS + 350,
  /** after the last bubble of a round */
  roundPad: 500,
  /** between two speaker groups (a camera cut) */
  groupGap: 250,
  /** a bubble pops, then the text types out at charMs a character (faster for long lines: at most typeMaxMs) */
  leadMs: 160,
  charMs: 45,
  typeMaxMs: 6000,
  /** after the text is complete: holdMin + holdPerChar a character, at most holdMax; then it fades */
  holdMin: 1300,
  holdPerChar: 9,
  holdMax: 2600,
  fadeMs: 320,
  gestureMs: 2600,
  /** at least this long between two bubbles starting in a group */
  staggerMs: 650,
  /** the next line may start this long before the previous one has finished typing */
  overlapMs: 600,
  /** a group: speakers within this many cells (king moves) of the group's first speaker, at most groupMax lines */
  groupR: 2,
  groupMax: 6,
};

/** Walk animation playback rate (as pixel.ts WALK_RATE: a slower leg cycle for one-cell steps). */
export const LOBBY_WALK_RATE = 0.75;

export interface Bubble extends LobbyLine {
  key: string;
  round: number;
  /** round ms: appears, text complete, starts fading, gone */
  t0: number;
  typed: number;
  fade: number;
  t1: number;
  /** ms per character while typing */
  charMs: number;
  group: number;
}

export interface ActorSeg { t0: number; t1: number; from: XY; to: XY; kind: "walk" | "bump"; dir: Dir8 }
export interface Actor {
  /** facing at the start of the round */
  face0: Dir8;
  /** the walk or bump (at most one a round) */
  seg: ActorSeg | null;
  /** facing changes during the round (after the move): turning to whoever they address */
  turns: { t: number; dir: Dir8 }[];
  /** facing at the end of the round */
  face1: Dir8;
}

export interface GroupShot {
  t0: number; t1: number;
  /** speakers and whoever they address (in the room) */
  ids: string[];
  speakers: string[];
  key: string;
}

export interface RoundScript {
  n: number;
  /** global ms the round starts at, and its length */
  start: number;
  total: number;
  startPos: Record<string, XY>;
  endPos: Record<string, XY>;
  actors: Record<string, Actor>;
  bubbles: Bubble[];
  shots: GroupShot[];
  movers: string[];
}

export interface LobbyScript {
  rounds: RoundScript[];
  /** global ms: the end card starts, and the very end */
  endAt: number;
  total: number;
}

const DIR_VEC8: Record<string, XY> = { N: [0, 1], NE: [1, 1], E: [1, 0], SE: [1, -1], S: [0, -1], SW: [-1, -1], W: [-1, 0], NW: [-1, 1] };
const DIRS: Dir8[] = ["n", "ne", "e", "se", "s", "sw", "w", "nw"];

/** The 8-way facing from a cell towards another (y grows north); null when they are the same cell. */
export function dirTowards(from: XY, to: XY): Dir8 | null {
  const dx = to[0] - from[0], dy = to[1] - from[1];
  if (!dx && !dy) return null;
  const a = Math.atan2(dx, dy); // 0 = north, clockwise
  return DIRS[((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8];
}

const logDir = (d: string, fallback: Dir8): Dir8 => {
  const v = DIR_VEC8[(d ?? "").toUpperCase()];
  return v ? dirTowards([0, 0], v) ?? fallback : fallback;
};

const king = (a: XY, b: XY) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));

function bubbleTiming(l: LobbyLine) {
  const T = LOBBY_T;
  if (l.type === "gesture") return { charMs: 0, typeMs: 0, dur: T.gestureMs };
  const n = l.text.length;
  const charMs = Math.min(T.charMs, T.typeMaxMs / Math.max(1, n));
  const typeMs = n * charMs;
  const hold = Math.min(T.holdMax, T.holdMin + T.holdPerChar * n);
  return { charMs, typeMs, dur: T.leadMs + typeMs + hold + T.fadeMs };
}

/**
 * Speaker groups: the speaker with the most other speakers near them seeds a group of the lines spoken within groupR
 * cells (nearest first, at most groupMax); repeat. Groups play one after another, nearest next, starting with the
 * biggest. A player's whisper beside their say stays in the same group, after it.
 */
function groupLines(lines: LobbyLine[], pos: Record<string, XY>): LobbyLine[][] {
  const T = LOBBY_T;
  const at = (id: string): XY => pos[id] ?? [0, 0];
  let left = lines.map((l, i) => ({ l, i }));
  const groups: { lines: LobbyLine[]; c: XY }[] = [];
  while (left.length) {
    let seed = left[0];
    let best = -1;
    for (const a of left) {
      const n = left.filter((b) => king(at(a.l.id), at(b.l.id)) <= T.groupR).length;
      if (n > best) { best = n; seed = a; }
    }
    const s = at(seed.l.id);
    const near = left
      .filter((b) => king(s, at(b.l.id)) <= T.groupR)
      .sort((a, b) => king(s, at(a.l.id)) - king(s, at(b.l.id)) || a.i - b.i);
    // keep a speaker's lines together: never split one player's say and whisper over two groups
    const take: typeof near = [];
    for (const b of near) {
      if (take.length >= T.groupMax && !take.some((x) => x.l.id === b.l.id)) continue;
      take.push(b);
    }
    const used = new Set(take.map((x) => x.i));
    left = left.filter((x) => !used.has(x.i));
    take.sort((a, b) => a.i - b.i);
    const ls = take.map((x) => x.l);
    const cx = ls.reduce((a, l) => a + at(l.id)[0], 0) / ls.length, cy = ls.reduce((a, l) => a + at(l.id)[1], 0) / ls.length;
    groups.push({ lines: ls, c: [cx, cy] });
  }
  // order: the biggest group first, then always the nearest remaining one
  const out: LobbyLine[][] = [];
  let rest = [...groups];
  let cur = rest.reduce((a, g) => (g.lines.length > a.lines.length ? g : a), rest[0]);
  while (cur) {
    out.push(cur.lines);
    rest = rest.filter((g) => g !== cur);
    if (!rest.length) break;
    const c = cur.c;
    cur = rest.reduce((a, g) => (Math.hypot(g.c[0] - c[0], g.c[1] - c[1]) < Math.hypot(a.c[0] - c[0], a.c[1] - c[1]) ? g : a), rest[0]);
  }
  return out;
}

/** How many bubbles may be up at once in a group: more when the room talks a lot. */
export function concurrency(nLines: number): number {
  return Math.max(2, Math.min(3, Math.ceil(nLines / 8)));
}

/** The whole replay timeline. */
export function buildLobbyScript(d: LobbyData): LobbyScript {
  const T = LOBBY_T;
  const rounds: RoundScript[] = [];
  let clock = T.introMs;
  // everyone starts turned towards the middle of the room
  const mid: XY = [(d.width - 1) / 2, (d.height - 1) / 2];
  const face: Record<string, Dir8> = {};
  const p0 = d.rounds[0]?.start ?? {};
  for (const id of d.ids) face[id] = dirTowards(p0[id] ?? mid, mid) ?? "s";

  for (const r of d.rounds) {
    const actors: Record<string, Actor> = {};
    const movers: string[] = [];
    for (const id of d.ids) {
      if (!r.start[id] && !r.end[id]) continue;
      const f0 = face[id] ?? "s";
      const m = r.moves.find((x) => x.id === id);
      let seg: ActorSeg | null = null;
      let f = f0;
      if (m && (m.moved || m.bumped)) {
        f = logDir(m.dir, f0);
        seg = m.moved
          ? { t0: T.moveAt, t1: T.moveAt + MOVE_MS, from: m.from, to: m.to, kind: "walk", dir: f }
          : { t0: T.moveAt, t1: T.moveAt + MOVE_MS, from: m.from, to: m.from, kind: "bump", dir: f };
        if (m.moved) movers.push(id);
      }
      actors[id] = { face0: f0, seg, turns: [], face1: f };
    }
    const k = concurrency(r.lines.length);
    const groups = groupLines(r.lines, r.end);
    const bubbles: Bubble[] = [];
    const shots: GroupShot[] = [];
    let t = T.talkAt;
    groups.forEach((g, gi) => {
      const ends: number[] = []; // end times of the bubbles started so far
      const lastOf: Record<string, number> = {};
      let prevStart = -1e9, prevTyped = -1e9;
      let gEnd = t;
      g.forEach((l, li) => {
        const tm = bubbleTiming(l);
        // one line types at a time: the next starts as the previous one finishes typing (the earlier ones still hold)
        let s = Math.max(t, prevStart + T.staggerMs, prevTyped - T.overlapMs, lastOf[l.id] ?? -1e9);
        // a free slot: the k-th latest end among those started
        if (ends.length >= k) s = Math.max(s, [...ends].sort((a, b) => b - a)[k - 1] - T.fadeMs);
        const b: Bubble = {
          ...l, key: `${r.n}:${gi}:${li}`, round: r.n, group: gi,
          t0: s, typed: s + T.leadMs + tm.typeMs, fade: s + tm.dur - T.fadeMs, t1: s + tm.dur, charMs: tm.charMs,
        };
        bubbles.push(b);
        ends.push(b.t1);
        lastOf[l.id] = b.t1;
        prevStart = s;
        prevTyped = b.typed;
        gEnd = Math.max(gEnd, b.t1);
        // the speaker turns to whoever they address
        const a = actors[l.id];
        const tgt = l.to[0];
        if (a && tgt && r.end[tgt] && r.end[l.id]) {
          const dir = dirTowards(r.end[l.id], r.end[tgt]);
          if (dir) a.turns.push({ t: s, dir });
        }
      });
      const speakers = [...new Set(g.map((l) => l.id))];
      const ids = [...new Set([...speakers, ...g.flatMap((l) => l.to)])].filter((id) => r.end[id]);
      shots.push({ t0: t, t1: gEnd, ids, speakers, key: `${r.n}:g${gi}` });
      t = gEnd + T.groupGap;
    });
    for (const a of Object.values(actors)) {
      a.turns.sort((x, y) => x.t - y.t);
      if (a.turns.length) a.face1 = a.turns[a.turns.length - 1].dir;
    }
    for (const [id, a] of Object.entries(actors)) face[id] = a.face1;
    const total = Math.max(T.talkAt + 400, t - T.groupGap + T.roundPad);
    rounds.push({ n: r.n, start: clock, total, startPos: r.start, endPos: r.end, actors, bubbles, shots, movers });
    clock += total;
  }
  return { rounds, endAt: clock, total: clock + T.endMs };
}

/** Where the global clock is: 0 = the title card, 1..n = a round, n + 1 = the end card; t = ms into it. */
export function phaseAt(s: LobbyScript, T: number): { phase: number; t: number } {
  if (T < LOBBY_T.introMs) return { phase: 0, t: T };
  for (let i = 0; i < s.rounds.length; i++) {
    const r = s.rounds[i];
    if (T < r.start + r.total) return { phase: i + 1, t: T - r.start };
  }
  return { phase: s.rounds.length + 1, t: T - s.endAt };
}

/** Global ms of (phase, ms into it). */
export function globalAt(s: LobbyScript, phase: number, ms: number): number {
  if (phase <= 0) return Math.max(0, Math.min(LOBBY_T.introMs - 1, ms));
  if (phase > s.rounds.length) return Math.min(s.total, s.endAt + Math.max(0, ms));
  const r = s.rounds[phase - 1];
  return r.start + Math.max(0, Math.min(r.total - 1, ms));
}

/** An actor at round ms t: cell position (fractional), the facing, and the walk/bump in progress (with its elapsed ms). */
export function actorAt(a: Actor, pos: XY, t: number): { x: number; y: number; dir: Dir8; moving: ActorSeg | null; elapsed: number; u: number } {
  const s = a.seg;
  if (s && t >= s.t0 && t < s.t1) {
    const u = (t - s.t0) / (s.t1 - s.t0);
    // as pixel.ts poseAt with ease "inout": half linear, half smoothstep
    const e = 0.5 * u + 0.5 * u * u * (3 - 2 * u);
    return { x: s.from[0] + (s.to[0] - s.from[0]) * e, y: s.from[1] + (s.to[1] - s.from[1]) * e, dir: s.dir, moving: s, elapsed: (t - s.t0) * LOBBY_WALK_RATE, u };
  }
  let dir = s && t >= s.t1 ? s.dir : a.face0;
  for (const tr of a.turns) if (t >= tr.t) dir = tr.dir;
  const p = s && t >= s.t1 ? s.to : s ? s.from : pos;
  return { x: p[0], y: p[1], dir, moving: null, elapsed: 0, u: 0 };
}

/* ---------- sound cues ---------- */

export interface LobbyCue { key: string; clip: string; at: number; gain: number }

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Every sound cue on the global clock: footsteps on the tiles, a soft blip per bubble, the loudspeaker chime at the end. */
export function lobbyCues(s: LobbyScript): LobbyCue[] {
  const out: LobbyCue[] = [];
  for (const r of s.rounds) {
    // footsteps: two per mover, at most 8 movers a round (more would only be a louder blur)
    const movers = [...r.movers].sort((a, b) => (hashStr(`${r.n}:${a}`) % 997) - (hashStr(`${r.n}:${b}`) % 997)).slice(0, 8);
    movers.forEach((id, i) => {
      const j = hashStr(`${id}:${r.n}`);
      const jit = (j % 70) - 35;
      const g = movers.length > 3 ? 0.55 : 0.8;
      out.push({ key: `${r.n}:s1:${id}`, clip: `step_tile_${(j % 4) + 1}`, at: r.start + LOBBY_T.moveAt + 260 + jit + i * 9, gain: g });
      out.push({ key: `${r.n}:s2:${id}`, clip: `step_tile_${((j >> 3) % 4) + 1}`, at: r.start + LOBBY_T.moveAt + 800 + jit + i * 9, gain: g * 0.9 });
    });
    for (const b of r.bubbles) {
      out.push({ key: `${b.key}:blip`, clip: b.type === "whisper" ? "blip_soft" : b.type === "shout" ? "blip_shout" : b.type === "gesture" ? "blip_soft" : "blip", at: r.start + b.t0, gain: b.type === "gesture" ? 0.5 : 1 });
    }
  }
  out.push({ key: "end:chime", clip: "pa_chime", at: s.endAt + 350, gain: 1 });
  return out.sort((a, b) => a.at - b.at);
}
