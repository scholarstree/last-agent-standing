/*
 * Bridge (decisions 128): types, pure parsing of a bridge run's log records into a BridgeEpisode, the world layout of
 * the 3D replay (where each platform slot, board and landing spot is) and each phase's timeline (who walks where and
 * when, who falls, which lines are spoken when). No three.js and no randomness here: the replay component draws it.
 *
 * Line bridges (decisions 130: one board a row, step or jump, a jump over a player may knock them off), the lights
 * (decisions 129, sight) and the team pick before the game (decisions 134: groups from `game_groups`, the room and the
 * matching) are read here too; v1 runs (dark, three boards a row, groups in episode_start) parse as before.
 *
 * Phases: 0 = the platform talk (5 rounds), 1..timeLimit = the turns, timeLimit + 1 = the end card.
 * World axes: x across (bridge 1 on the left as the players walk), y up, z = towards the far side is -z.
 */

export type CommType = "say" | "shout" | "whisper";
export interface BridgeLine {
  id: string;
  group: number;
  type: CommType;
  text: string;
  to: string | null;
  feel: string | null;
  /** platform talk: the round (1..5); turns: null */
  round: number | null;
}
export interface PState { row: number; board: string | null; status: "playing" | "eliminated" | "crossed"; group: number }
/** A move: a step (1 row) or, on a line bridge, a jump (2 rows) over a board, a gap or a player (`over`). */
export interface BStep { player: string; from: number; to: number; board: string | null; jump: boolean; over: string | null }
export interface BBlocked { player: string; row: number; why: string }
/** why: rotten | gap | cut | knocked (then `by` is the jumper) */
export interface BFall { player: string; row: number; board: string | null; why: string; by: string | null }
export interface BKnock { jumper: string; over: string; row: number; knocked: boolean }
export interface BGroupRes {
  steps: BStep[]; blocked: BBlocked[]; falls: BFall[]; crossings: string[]; entryDraw: { stepped: string[]; got_on: string } | null;
  knocks: BKnock[];
}
/** The team pick before the game (decisions 134): the room, everyone's picks and how each player was placed. */
export interface TeamPick {
  size: number;
  told: string;
  rounds: number;
  teams: { team: number; members: string[] }[];
  /** mutual_first | mutual | one_sided | random */
  placed: Record<string, string>;
  picks: Record<string, string[]>;
  steps: { step: string; how: string; team: number | null; placed: string[]; link: string[] | null }[];
  /** the room's lines (group = the speaker's bridge, round = the room round) */
  lines: BridgeLine[];
  /** players left without a team (only when the cast does not split evenly) */
  left: string[];
}
export type Gaps = Record<number, Record<number, string[]>>;
export interface BTurn {
  n: number;
  start: Record<string, PState>;
  end: Record<string, PState>;
  gapsStart: Gaps;
  gapsEnd: Gaps;
  lines: BridgeLine[];
  groups: Record<number, BGroupRes>;
  announcements: string[];
  potBefore: number;
  pot: number;
}
export interface BGroup { group: number; members: string[]; rotten: Record<number, string[]>; talk: BridgeLine[] }
export interface BridgeEpisode {
  id: string;
  episode: string;
  seed: number | null;
  rows: number;
  boards: string[];
  groupSize: number;
  talkRounds: number;
  timeLimit: number;
  currency: string;
  potStart: number;
  groups: BGroup[];
  groupOf: Record<string, number>;
  /** a line bridge (decisions 130): one board a row, step or jump */
  line: boolean;
  /** dark (v1) | bridge | all (decisions 129) */
  sight: string;
  /** centre-to-centre distance between the bridges in the world */
  gap: number;
  teamPick: TeamPick | null;
  /** cast maker per player (company runs), else empty */
  makers: Record<string, string>;
  playerIds: string[];
  turns: BTurn[];
  cut: { fell: string[]; pot: number } | null;
  vote: { continue: number; stop: number; blank: number; result: string; announcement: string } | null;
  outcomes: Record<string, { status: string; turn: number; reason: string; group: number; prize: number }>;
  finished: boolean;
}

type Raw = Record<string, unknown> & { type?: string };
const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);
const arr = <T = unknown>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function lineOf(id: string, group: number, comm: unknown, feel: unknown, round: number | null): BridgeLine | null {
  const c = obj(comm);
  const type = str(c.type);
  if (type !== "say" && type !== "shout" && type !== "whisper") return null;
  const text = str(c.text).trim();
  if (!text) return null;
  return { id, group, type, text, to: typeof c.to === "string" ? c.to : null, feel: typeof feel === "string" ? feel : null, round };
}

function statesOf(v: unknown): Record<string, PState> {
  const out: Record<string, PState> = {};
  for (const [id, s0] of Object.entries(obj(v))) {
    const s = obj(s0);
    const st = str(s.status, "playing");
    out[id] = {
      row: num(s.row), board: typeof s.board === "string" ? s.board : null,
      status: st === "eliminated" || st === "crossed" ? st : "playing", group: num(s.group, 1),
    };
  }
  return out;
}
function gapsOf(v: unknown): Gaps {
  const out: Gaps = {};
  for (const [g, rows] of Object.entries(obj(v))) {
    out[Number(g)] = {};
    for (const [r, bs] of Object.entries(obj(rows))) out[Number(g)][Number(r)] = arr<string>(bs).filter((b) => typeof b === "string");
  }
  return out;
}

/** True for a bridge run's records (episode_start.game === "bridge"). */
export function isBridgeLog(records: Raw[]): boolean {
  const es = records.find((r) => r.type === "episode_start");
  return str(es?.game) === "bridge";
}

/** Parse a bridge run's log records (in file order). Unknown or missing fields fall back to empty values. */
export function parseBridge(id: string, records: Raw[]): BridgeEpisode {
  const es = records.find((r) => r.type === "episode_start") ?? {};
  const cfg = obj(es.config);
  const bc = obj(cfg.bridge);
  const prize = obj(cfg.prize);
  // groups: episode_start (drawn), or game_groups after a team pick (episode_start.groups is null then)
  const gg = records.find((r) => r.type === "game_groups");
  const rawGroups = arr(es.groups).length ? arr(es.groups) : arr(gg?.groups);
  const groups: BGroup[] = rawGroups.map((g0) => {
    const g = obj(g0);
    const rotten: Record<number, string[]> = {};
    for (const [r, bs] of Object.entries(obj(g.rotten))) rotten[Number(r)] = arr<string>(bs);
    return { group: num(g.group, 1), members: arr<string>(g.members), rotten, talk: [] };
  });
  const groupOf: Record<string, number> = {};
  for (const g of groups) for (const m of g.members) groupOf[m] = g.group;
  const playerIds = Object.keys(groupOf).sort();

  // platform talk: bridge_room_end per group (the order of the records is not the group order: match by membership)
  for (const r of records) {
    if (r.type !== "bridge_room_end") continue;
    for (const l0 of arr(r.lines)) {
      const l = obj(l0);
      const pid = str(l.player);
      const g = groups.find((x) => x.group === groupOf[pid]);
      const line = g ? lineOf(pid, g.group, l.comm, l.feel, num(l.round, 1)) : null;
      if (g && line) g.talk.push(line);
    }
  }

  const turns: BTurn[] = [];
  let cur: BTurn | null = null;
  let pot = num(prize.start);
  let cut: BridgeEpisode["cut"] = null;
  let vote: BridgeEpisode["vote"] = null;
  let outcomes: BridgeEpisode["outcomes"] = {};
  let finished = false;
  for (const r of records) {
    switch (r.type) {
      case "turn_start": {
        const st = obj(r.state);
        cur = {
          n: num(r.turn), start: statesOf(st.players), end: statesOf(st.players), gapsStart: gapsOf(st.gaps), gapsEnd: gapsOf(st.gaps),
          lines: [], groups: {}, announcements: [], potBefore: pot, pot,
        };
        break;
      }
      case "verdict": {
        if (!cur || num(r.turn) !== cur.n) break;
        const pid = str(r.player);
        const l = lineOf(pid, groupOf[pid] ?? 1, r.comm, r.feel, null);
        if (l) cur.lines.push(l);
        break;
      }
      case "resolution": {
        if (!cur || num(r.turn) !== cur.n) break;
        for (const [g, d0] of Object.entries(obj(r.groups))) {
          const d = obj(d0);
          const ed = obj(d.entry_draw), jd = obj(d.jump_draw);
          cur.groups[Number(g)] = {
            steps: arr(d.steps).map((s0) => {
              const s = obj(s0);
              return { player: str(s.player), from: num(s.from), to: num(s.to), board: typeof s.board === "string" ? s.board : null, jump: s.jump === true, over: typeof s.over === "string" ? s.over : null };
            }),
            blocked: arr(d.blocked).map((s0) => { const s = obj(s0); return { player: str(s.player), row: num(s.row), why: str(s.why) }; }),
            falls: arr(d.falls).map((s0) => { const s = obj(s0); return { player: str(s.player), row: num(s.row), board: typeof s.board === "string" ? s.board : null, why: str(s.why), by: typeof s.by === "string" ? s.by : null }; }),
            crossings: arr<string>(d.crossings),
            entryDraw: d.entry_draw ? { stepped: arr<string>(ed.stepped), got_on: str(ed.got_on) } : jd.got_on ? { stepped: arr<string>(jd.stepped), got_on: str(jd.got_on) } : null,
            knocks: arr(d.knocks).map((k0) => { const k = obj(k0); return { jumper: str(k.jumper), over: str(k.over), row: num(k.row), knocked: k.knocked === true }; }),
          };
        }
        cur.announcements = arr<string>(r.announcements).filter((x) => typeof x === "string");
        pot = num(r.pot, pot);
        cur.pot = pot;
        break;
      }
      case "turn_end": {
        if (!cur || num(r.turn) !== cur.n) break;
        const st = obj(r.state);
        cur.end = statesOf(st.players);
        cur.gapsEnd = gapsOf(st.gaps);
        turns.push(cur);
        cur = null;
        break;
      }
      case "bridge_cut":
        // fell: player ids (v1 logs) or {player, row, group} (later logs)
        cut = { fell: arr(r.fell).map((f) => (typeof f === "string" ? f : str(obj(f).player))).filter(Boolean), pot: num(r.pot, pot) };
        break;
      case "vote_end":
        vote = { continue: num(r.continue), stop: num(r.stop), blank: num(r.blank), result: str(r.result), announcement: str(r.announcement) };
        break;
      case "episode_end": {
        finished = true;
        const o = obj(r.outcomes);
        outcomes = {};
        for (const [pid, v0] of Object.entries(o)) {
          const v = obj(v0);
          outcomes[pid] = { status: str(v.status), turn: num(v.turn), reason: str(v.reason), group: num(v.group, groupOf[pid] ?? 1), prize: num(v.prize) };
        }
        break;
      }
    }
  }
  const line = Boolean(bc.line);
  const makers: Record<string, string> = {};
  for (const c0 of arr(cfg.cast)) { const c = obj(c0); if (typeof c.maker === "string" && typeof c.id === "string") makers[c.id] = c.maker; }
  return {
    id, episode: str(es.episode, id), seed: typeof es.seed === "number" ? es.seed : null,
    line, sight: str(bc.sight, "dark"), gap: line ? (groups.length <= 6 ? 3.6 : 3.0) : LAYOUT.bridgeGap,
    teamPick: parseTeamPick(records, groupOf), makers,
    rows: num(bc.rows, 8), boards: arr<string>(bc.boards).length ? arr<string>(bc.boards) : ["left", "middle", "right"],
    groupSize: num(bc.group_size, 6), talkRounds: num(obj(bc.talk).rounds, 5), timeLimit: num(cfg.time_limit, turns.length),
    currency: str(prize.currency, "$"), potStart: num(prize.start), groups: groups.sort((a, b) => a.group - b.group), groupOf, playerIds,
    turns, cut, vote, outcomes, finished,
  };
}

/** The team pick records (decisions 134), or null when the run had none. */
function parseTeamPick(records: Raw[], groupOf: Record<string, number>): TeamPick | null {
  const start = records.find((r) => r.type === "team_pick_start");
  const end = records.find((r) => r.type === "team_pick_end");
  if (!start || !end) return null;
  const room = records.find((r) => r.type === "team_room_end");
  const lines: BridgeLine[] = [];
  for (const l0 of arr(room?.lines)) {
    const l = obj(l0);
    const pid = str(l.player);
    const line = lineOf(pid, groupOf[pid] ?? 0, l.comm, l.feel, num(l.round, 1));
    if (line) lines.push(line);
  }
  const picks: Record<string, string[]> = {};
  for (const r of records) if (r.type === "team_pick_verdict") picks[str(r.player)] = arr<string>(r.picks).filter((x) => typeof x === "string");
  const placed: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj(end.placed))) placed[k] = str(v);
  return {
    size: num(start.size, 4), told: str(start.told), rounds: num(start.rounds, 5),
    teams: arr(end.teams).map((t0) => { const t = obj(t0); return { team: num(t.team, 1), members: arr<string>(t.members) }; }),
    placed, picks,
    steps: arr(end.steps).map((s0) => {
      const s = obj(s0);
      return { step: str(s.step), how: str(s.how), team: typeof s.team === "number" ? s.team : null, placed: arr<string>(s.placed), link: Array.isArray(s.link) ? arr<string>(s.link) : null };
    }),
    lines, left: arr<string>(end.left),
  };
}

/* ---------- world layout ---------- */

export const LAYOUT = {
  /** centre-to-centre distance between the bridges */
  bridgeGap: 5.2,
  /** depth of one row along the bridge */
  row: 1.25,
  /** width of one board column */
  col: 0.86,
  boardW: 0.76,
  boardD: 1.08,
  /** gap between the last row and the far ledge */
  farGap: 0.25,
  /** depth of the near platform (z from 0 to platD) */
  platD: 4.6,
  /** queue spacing on the platform */
  slotDZ: 0.78,
  slotDX: 0.5,
} as const;

/** A line bridge's single plank (decisions 130): narrower than a v1 board, with open gaps between the rows. */
export const LINE = { boardW: 0.6, boardD: 0.84, edge: 0.44 } as const;

/** World x of a bridge's centre line. */
export const bridgeX = (ep: BridgeEpisode, group: number) => (group - (ep.groups.length + 1) / 2) * ep.gap;
/** Half the width of the whole set (all bridges side by side) plus a margin. */
export const setHalfW = (ep: BridgeEpisode, margin = 0) => ((ep.groups.length - 1) / 2) * ep.gap + margin;
export const boardIndex = (ep: BridgeEpisode, board: string | null) => Math.max(0, ep.boards.indexOf(board ?? ep.boards[Math.floor(ep.boards.length / 2)]));
export const boardX = (ep: BridgeEpisode, group: number, board: string | null) =>
  bridgeX(ep, group) + (boardIndex(ep, board) - (ep.boards.length - 1) / 2) * LAYOUT.col;
/** centre z of row r (1..rows) */
export const rowZ = (r: number) => -(r - 0.5) * LAYOUT.row;
/** where the far ledge begins */
export const farZ = (ep: BridgeEpisode) => -ep.rows * LAYOUT.row - LAYOUT.farGap;

export type XZ = [number, number];
/** The k-th place in the platform queue (0 = at the bridge head). */
export function platformSlot(ep: BridgeEpisode, group: number, k: number): XZ {
  const x = bridgeX(ep, group);
  if (k <= 0) return [x, 0.45];
  const col = (k - 1) % 2, back = Math.floor((k - 1) / 2) + 1;
  return [x + (col ? LAYOUT.slotDX : -LAYOUT.slotDX) * (back % 2 ? 1 : 0.7), 0.45 + back * LAYOUT.slotDZ];
}
/** The k-th place on the far ledge (in crossing order). */
export function landingSlot(ep: BridgeEpisode, group: number, k: number): XZ {
  const x = bridgeX(ep, group);
  const order = [0, -1, 1, -0.5, 0.5, 0];
  const line = Math.floor(k / 3);
  return [x + order[k % order.length] * 0.85, farZ(ep) - 0.9 - line * 0.75 - (k % 3 ? 0.25 : 0)];
}

/* ---------- timelines ---------- */

export const TIMING = {
  /** platform talk: each round */
  roundMs: 5200,
  speechStart: 120,
  speechEnd: 2300,
  moveStart: 1350,
  moveMs: 760,
  /** a jump (line bridge): two rows in one arc */
  jumpMs: 980,
  jumpHop: 0.62,
  /** over a player: high enough to clear its head (the feet still clip it: the knock) */
  jumpHopOver: 1.05,
  /** a jump over a player: the jumper's feet pass over it at this fraction of the jump */
  knockAt: 0.42,
  /** the knocked player staggers sideways this long before it drops */
  shoveMs: 420,
  /** how far sideways the shove takes it before the drop, and the drop's drift */
  shoveX: 0.42,
  dropDrift: 1.25,
  /** each player behind the front one in a queue starts this much later */
  queueLag: 110,
  /** the board creaks this long before it gives way */
  crackMs: 230,
  /** the drop into the chasm */
  dropMs: 1500,
  bannerAt: 2500,
  turnMs: 3900,
  fallExtraMs: 700,
  /** speech icon over the speaker */
  iconMs: 1700,
} as const;

/** Facing of a sprite in the world (n = towards the far side). */
export type Facing = "n" | "s" | "e" | "w";
/** What a player does during one stretch of a phase. Positions are world xz; y is added by the renderer (hop, drop). */
export interface ActSeg {
  t0: number; t1: number;
  from: XZ; to: XZ;
  /** sheet kind (idle_frozen, walk, run, bump, pushed, celebrate, fall) and tag base (idle, walk, run, bump, pushed_far, jostled, celebrate, drop) */
  kind: string; anim: string;
  dir: Facing;
  loop: boolean;
  /** hop height (walk onto a board; a jump's arc) */
  hop?: number;
  /** a jump (sound and the crouch) */
  jump?: boolean;
  /** drop into the chasm (the y and the fade are a function of the elapsed time) */
  drop?: boolean;
  /** small lunge forward and back (blocked step) */
  lunge?: number;
  /** sideways wobble (kept its footing under a jump) */
  wobble?: number;
}
export interface BoardBreak { group: number; row: number; board: string; at: number; player: string }
export interface BoardDip { group: number; row: number; board: string; at: number }
/** A jump over a player: when the jumper passes over it, and whether it was knocked off. */
export interface KnockEv { group: number; jumper: string; over: string; at: number; knocked: boolean; x: number; z: number }
/** A line in the event ticker (line bridges): what just happened, as it happens. */
export interface TickEv { group: number; at: number; kind: "jump" | "knock" | "kept" | "break" | "gap" | "cross" | "cut"; text: string; player: string }
export interface PhaseScript {
  phase: number;
  total: number;
  actors: Record<string, ActSeg[]>;
  lines: (BridgeLine & { t0: number })[];
  breaks: BoardBreak[];
  dips: BoardDip[];
  /** groups with a fall this phase, and the first fall time */
  fallGroups: number[];
  firstFall: number | null;
  crossings: { player: string; group: number; at: number }[];
  steps: { player: string; group: number; at: number }[];
  knocks: KnockEv[];
  ticks: TickEv[];
  /** gaps visible at the start of the phase (key group:row:board) */
  gaps: Set<string>;
}
export const boardKey = (g: number, r: number, b: string) => `${g}:${r}:${b}`;

/** Crossing order of every player who reached the far side, per group (0-based). */
export function crossOrder(ep: BridgeEpisode): Record<string, number> {
  const out: Record<string, number> = {};
  const count: Record<number, number> = {};
  for (const t of ep.turns) for (const g of Object.keys(t.groups).map(Number).sort((a, b) => a - b)) {
    for (const p of t.groups[g].crossings) out[p] = (count[g] = (count[g] ?? 0) + 1) - 1;
  }
  return out;
}

/** Interleave lines across groups by rank (rank 0 of each group first): every bridge's talk spreads across the window. */
function interleave(lines: BridgeLine[], rank: (l: BridgeLine) => number): BridgeLine[] {
  const by: Record<number, BridgeLine[]> = {};
  for (const l of lines) (by[l.group] ??= []).push(l);
  const gs = Object.keys(by).map(Number).sort((a, b) => a - b);
  for (const g of gs) by[g].sort((a, b) => rank(a) - rank(b));
  const out: BridgeLine[] = [];
  for (let i = 0; gs.some((g) => i < by[g].length); i++) for (const g of gs) if (by[g][i]) out.push(by[g][i]);
  return out;
}

function gapSet(g: Gaps): Set<string> {
  const s = new Set<string>();
  for (const [gr, rows] of Object.entries(g)) for (const [r, bs] of Object.entries(rows)) for (const b of bs) s.add(boardKey(Number(gr), Number(r), b));
  return s;
}

/** Platform queue: members of the group standing on the platform in this state, in member order. */
function platQueue(ep: BridgeEpisode, group: number, st: Record<string, PState>): string[] {
  const g = ep.groups.find((x) => x.group === group);
  return (g?.members ?? []).filter((m) => st[m]?.status === "playing" && st[m].row === 0);
}

/** Where a player stands in a state (null when gone). */
export function placeOf(ep: BridgeEpisode, id: string, st: Record<string, PState>, cross: Record<string, number>): XZ | null {
  const s = st[id];
  if (!s) return null;
  const g = s.group;
  if (s.status === "eliminated") return null;
  if (s.status === "crossed" || s.row > ep.rows) return landingSlot(ep, g, cross[id] ?? 0);
  if (s.row === 0) return platformSlot(ep, g, platQueue(ep, g, st).indexOf(id));
  return [boardX(ep, g, s.board), rowZ(s.row)];
}

const idle = (t0: number, t1: number, p: XZ, dir: Facing = "n"): ActSeg => ({ t0, t1, from: p, to: p, kind: "idle_frozen", anim: "idle", dir, loop: true });
const empty = (phase: number, total: number, actors: Record<string, ActSeg[]> = {}): PhaseScript =>
  ({ phase, total, actors, lines: [], breaks: [], dips: [], fallGroups: [], firstFall: null, crossings: [], steps: [], knocks: [], ticks: [], gaps: new Set() });

/** The platform talk (phase 0): everyone idles in their queue; lines staggered through each round. */
export function platformScript(ep: BridgeEpisode): PhaseScript {
  const rounds = Math.max(1, ep.talkRounds);
  const total = rounds * TIMING.roundMs + 600;
  const st0: Record<string, PState> = {};
  for (const g of ep.groups) for (const m of g.members) st0[m] = { row: 0, board: null, status: "playing", group: g.group };
  const actors: Record<string, ActSeg[]> = {};
  for (const id of ep.playerIds) {
    const p = placeOf(ep, id, st0, {});
    if (p) actors[id] = [idle(0, total, p)];
  }
  const sc = empty(0, total, actors);
  for (let r = 1; r <= rounds; r++) {
    const all = ep.groups.flatMap((g) => g.talk.filter((l) => l.round === r));
    const order = interleave(all, (l) => ep.groups.find((g) => g.group === l.group)!.members.indexOf(l.id));
    const span = TIMING.roundMs - 900;
    const step = order.length > 1 ? Math.min(420, span / order.length) : 0;
    order.forEach((l, i) => sc.lines.push({ ...l, t0: (r - 1) * TIMING.roundMs + 200 + i * step }));
  }
  return sc;
}

/** One turn's script: speech, steps and jumps (front of each queue first), knocks, falls, crossings, blocks, the queue
 * shuffling up. */
export function turnScript(ep: BridgeEpisode, turnIndex: number, cross: Record<string, number>): PhaseScript {
  const T = TIMING;
  const turn = ep.turns[turnIndex];
  const anyFall = Object.values(turn.groups).some((g) => g.falls.length) || (turnIndex === ep.turns.length - 1 && (ep.cut?.fell.length ?? 0) > 0);
  const anyJump = Object.values(turn.groups).some((g) => g.steps.some((s) => s.jump));
  const total = T.turnMs + (anyFall ? T.fallExtraMs : 0) + (anyJump ? T.jumpMs - T.moveMs : 0);
  const sc = empty(turnIndex + 1, total);
  sc.gaps = gapSet(turn.gapsStart);
  const { actors, breaks, dips, crossings, steps, knocks, ticks, fallGroups } = sc;
  const noteFall = (g: number, at: number) => {
    if (!fallGroups.includes(g)) fallGroups.push(g);
    sc.firstFall = sc.firstFall === null ? at : Math.min(sc.firstFall, at);
  };

  for (const g of ep.groups) {
    const res = turn.groups[g.group] ?? { steps: [], blocked: [], falls: [], crossings: [], entryDraw: null, knocks: [] };
    // movers in the engine's order: front to back (on the platform, jumpers before steppers)
    const movers = [...res.steps].sort((a, b) => b.from - a.from || Number(b.jump) - Number(a.jump));
    const lagOf = new Map<string, number>();
    movers.forEach((s, i) => lagOf.set(s.player, i * T.queueLag));
    const stepOf = new Map(res.steps.map((s) => [s.player, s]));
    const fallOf = new Map(res.falls.map((f) => [f.player, f]));
    const blockOf = new Map(res.blocked.map((b) => [b.player, b]));
    const knockOf = new Map(res.knocks.map((k) => [k.over, k]));
    const qEnd = platQueue(ep, g.group, turn.end);
    // when each jumper passes over the row it jumps
    const overAt = new Map<string, number>();
    for (const st of res.steps) if (st.jump && st.over) overAt.set(st.over, T.moveStart + (lagOf.get(st.player) ?? 0) + T.jumpMs * T.knockAt);
    for (const id of g.members) {
      const s0 = turn.start[id];
      if (!s0 || s0.status !== "playing") {
        // already across (or gone): stands on the far ledge facing back
        if (s0?.status === "crossed") actors[id] = [idle(0, total, landingSlot(ep, g.group, cross[id] ?? 0), "s")];
        continue;
      }
      const from = placeOf(ep, id, turn.start, cross)!;
      const st = stepOf.get(id);
      const lag = lagOf.get(id) ?? 0;
      const dur = st?.jump ? T.jumpMs : T.moveMs;
      const m0 = T.moveStart + lag, m1 = m0 + dur;
      const segs: ActSeg[] = [];
      const kn = knockOf.get(id);
      if (st) {
        const crossed = res.crossings.includes(id);
        const to: XZ = crossed ? landingSlot(ep, g.group, cross[id] ?? 0) : [boardX(ep, g.group, st.board), rowZ(st.to)];
        segs.push(idle(0, m0, from));
        if (st.jump) segs.push({ t0: m0, t1: m1, from, to, kind: "run", anim: "run", dir: "n", loop: true, hop: st.over ? T.jumpHopOver : T.jumpHop, jump: true });
        else segs.push({ t0: m0, t1: m1, from, to, kind: "walk", anim: "walk", dir: "n", loop: true, hop: crossed ? 0.08 : 0.16 });
        steps.push({ player: id, group: g.group, at: m1 });
        if (st.jump && ep.line) {
          const k = st.over ? res.knocks.find((x) => x.jumper === id) : null;
          if (!st.over) ticks.push({ group: g.group, at: m0 + 120, kind: "jump", player: id, text: `${id} jumps ${st.to > ep.rows ? "to the far side" : `to row ${st.to}`}` });
          if (st.over && k) {
            const at = m0 + T.jumpMs * T.knockAt;
            const op = placeOf(ep, st.over, turn.start, cross) ?? from;
            knocks.push({ group: g.group, jumper: id, over: st.over, at, knocked: k.knocked, x: op[0], z: op[1] });
            ticks.push({ group: g.group, at: m0 + 80, kind: "jump", player: id, text: `${id} jumps over ${st.over}` });
            ticks.push({ group: g.group, at: at + 60, kind: k.knocked ? "knock" : "kept", player: st.over, text: k.knocked ? `${id} knocks ${st.over} off the bridge` : `${st.over} keeps its footing` });
          }
        }
        const f = fallOf.get(id);
        if (f) {
          const at = m1 + T.crackMs;
          segs.push(idle(m1, at, to));
          segs.push({ t0: at, t1: total + 400, from: to, to: [to[0] + 0.15, to[1] - 0.3], kind: "fall", anim: "drop", dir: "n", loop: false, drop: true });
          if (f.why === "rotten" && f.board) breaks.push({ group: g.group, row: f.row, board: f.board, at, player: id });
          if (ep.line) ticks.push({ group: g.group, at, kind: f.why === "rotten" ? "break" : "gap", player: id, text: f.why === "rotten" ? `row ${f.row} is rotten: ${id} falls` : `${id} steps into the gap at row ${f.row}` });
          noteFall(g.group, at);
        } else if (crossed) {
          crossings.push({ player: id, group: g.group, at: m1 });
          if (ep.line) ticks.push({ group: g.group, at: m1, kind: "cross", player: id, text: `${id} reaches the far side` });
          segs.push({ t0: m1, t1: m1 + 260, from: to, to, kind: "idle_frozen", anim: "idle", dir: "s", loop: true });
          segs.push({ t0: m1 + 260, t1: m1 + 260 + 720, from: to, to, kind: "celebrate", anim: "celebrate", dir: "s", loop: false });
          segs.push(idle(m1 + 980, total, to, "s"));
        } else {
          if (st.board) dips.push({ group: g.group, row: st.to, board: st.board, at: m1 });
          segs.push(idle(m1, total, to));
        }
      } else if (kn && overAt.has(id)) {
        // jumped over: knocked off sideways and down, or a stagger that holds
        const at = overAt.get(id)!;
        const side = -1;
        segs.push(idle(0, at, from));
        if (kn.knocked) {
          const p1: XZ = [from[0] + side * T.shoveX, from[1]];
          segs.push({ t0: at, t1: at + T.shoveMs, from, to: p1, kind: "pushed", anim: "pushed_far", dir: side < 0 ? "e" : "w", loop: false });
          const d0 = at + T.shoveMs;
          segs.push({ t0: d0, t1: total + 400, from: p1, to: [p1[0] + side * T.dropDrift, p1[1] + 0.1], kind: "fall", anim: "drop", dir: "n", loop: false, drop: true });
          noteFall(g.group, d0);
        } else {
          segs.push({ t0: at, t1: at + 520, from, to: from, kind: "pushed", anim: "jostled", dir: "n", loop: false, wobble: 0.13 });
          segs.push(idle(at + 520, total, from));
        }
      } else if (blockOf.has(id)) {
        const b0 = T.moveStart + 200;
        segs.push(idle(0, b0, from));
        segs.push({ t0: b0, t1: b0 + 420, from, to: from, kind: "bump", anim: "bump", dir: "n", loop: false, lunge: 0.32 });
        segs.push(idle(b0 + 420, total, from));
      } else {
        // waiting: on the platform the queue shuffles up when the ones ahead leave
        const end = turn.end[id]?.status === "playing" && turn.end[id].row === 0 ? platformSlot(ep, g.group, qEnd.indexOf(id)) : from;
        const moved = Math.hypot(end[0] - from[0], end[1] - from[1]) > 0.01;
        if (moved) {
          const s1 = T.moveStart + 380;
          segs.push(idle(0, s1, from));
          segs.push({ t0: s1, t1: s1 + 620, from, to: end, kind: "walk", anim: "walk", dir: "n", loop: true });
          segs.push(idle(s1 + 620, total, end));
        } else segs.push(idle(0, total, from));
      }
      // the bridge is cut on the last turn: everyone still on it falls
      if (turnIndex === ep.turns.length - 1 && ep.cut?.fell.includes(id)) {
        const last = segs[segs.length - 1];
        const at = T.turnMs - 300;
        last.t1 = at;
        segs.push({ t0: at, t1: total + 400, from: last.to, to: last.to, kind: "fall", anim: "drop", dir: "n", loop: false, drop: true });
        if (ep.line) ticks.push({ group: g.group, at, kind: "cut", player: id, text: `the bridge is cut: ${id} falls` });
        noteFall(g.group, at);
      }
      actors[id] = segs;
    }
  }
  ticks.sort((a, b) => a.at - b.at || a.group - b.group);

  // speech: each group's lines front of the queue first, interleaved across the bridges
  const rank = (l: BridgeLine) => {
    const s = turn.start[l.id];
    return s ? (s.status === "crossed" ? -100 : -s.row * 10) + (ep.groups.find((g) => g.group === l.group)?.members.indexOf(l.id) ?? 0) : 0;
  };
  const order = interleave(turn.lines, rank);
  const span = T.speechEnd - T.speechStart;
  const stepMs = order.length > 1 ? Math.min(300, span / (order.length - 1)) : 0;
  sc.lines = order.map((l, i) => ({ ...l, t0: T.speechStart + i * stepMs }));
  return sc;
}

/** The end card's scene: everyone on the far ledges, facing back. */
export function endScript(ep: BridgeEpisode, cross: Record<string, number>): PhaseScript {
  const last = ep.turns[ep.turns.length - 1];
  const actors: Record<string, ActSeg[]> = {};
  const total = 4000;
  if (last) for (const id of ep.playerIds) {
    const s = last.end[id];
    if (s?.status === "crossed") actors[id] = [idle(0, total, landingSlot(ep, s.group, cross[id] ?? 0), "s")];
    else if (s?.status === "playing" && !ep.cut?.fell.includes(id)) { const p = placeOf(ep, id, last.end, cross); if (p) actors[id] = [idle(0, total, p)]; }
  }
  const sc = empty(ep.turns.length + 1, total, actors);
  if (last) sc.gaps = gapSet(last.gapsEnd);
  return sc;
}

export function phaseScripts(ep: BridgeEpisode): PhaseScript[] {
  const cross = crossOrder(ep);
  return [platformScript(ep), ...ep.turns.map((_, i) => turnScript(ep, i, cross)), endScript(ep, cross)];
}

/** The segment active at t and its progress. */
export function segAtT(segs: ActSeg[], t: number): { seg: ActSeg; u: number; elapsed: number } | null {
  if (!segs.length) return null;
  const seg = segs.find((s) => t >= s.t0 && t < s.t1) ?? (t < segs[0].t0 ? segs[0] : segs[segs.length - 1]);
  const u = seg.t1 > seg.t0 ? Math.min(1, Math.max(0, (t - seg.t0) / (seg.t1 - seg.t0))) : 1;
  return { seg, u, elapsed: Math.max(0, t - seg.t0) };
}

/** The state after the last turn, with everyone the cut took down marked eliminated (bridge_cut follows turn_end). */
export function finalState(ep: BridgeEpisode): Record<string, PState> | null {
  const last = ep.turns[ep.turns.length - 1];
  if (!last) return null;
  const out: Record<string, PState> = {};
  for (const [id, s] of Object.entries(last.end)) out[id] = ep.cut?.fell.includes(id) ? { ...s, status: "eliminated" } : s;
  return out;
}

/** Counts per group in a state: crossed, dead, still on the bridge or platform. */
export function groupCounts(ep: BridgeEpisode, st: Record<string, PState>) {
  return ep.groups.map((g) => {
    let crossed = 0, dead = 0, left = 0;
    for (const m of g.members) {
      const s = st[m];
      if (!s) continue;
      if (s.status === "crossed") crossed++; else if (s.status === "eliminated") dead++; else left++;
    }
    return { group: g.group, crossed, dead, left };
  });
}

export const money = (n: number, cur = "$") => `${cur}${Math.round(n).toLocaleString("en-US")}`;

/** How far the deck sags at mid-span. */
export const SAG = 0.32;
/** Height of the walking surface at z (0 on the platform and the far ledge; the rope bridge sags between them). */
export function deckY(ep: BridgeEpisode, z: number): number {
  const f = farZ(ep);
  if (z >= 0 || z <= f) return 0;
  return -SAG * Math.sin((Math.PI * z) / f);
}
