/*
 * The Bridge replay's "video" mode: one linear, deterministic timeline built only from the BridgeEpisode and its phase
 * scripts. Opening (all bridges) -> each bridge in turn (title card, its platform talk condensed, its turns; waits fast-
 * forwarded, falls slowed) -> finale (the far landings) -> the end card. No three.js here.
 *
 * Choices (documented for the owner):
 *  - Bridge order: least dramatic first. score = deaths + 4 / (1 + margin), margin = turns left on the clock when the
 *    bridge's last player crossed or fell (a finish on the final turn scores the full 4). Ties: lower group first.
 *  - Platform talk: a round is skipped when every line in it only restates the agreed order (it names the whole queue
 *    in order, or says the order/queue stands, holds, is set, ...) and an earlier kept round already named the whole
 *    queue in order. Round 1 is always kept.
 *  - Waits: a turn where nobody on the bridge moves is fast-forwarded (1 s; 2.6 s when the loudspeaker speaks, so its
 *    banner can be read). Routine turns are fast-forwarded too (1.8 s): every step goes onto a board the group has
 *    already seen hold, and nobody falls, is blocked or crosses (blind steps, falls and crossings play in full).
 *  - Falls: a 1 s hold before the step, then half speed through the break and the start of the drop.
 *  - Meanwhile cuts: a fall on a bridge not yet shown gets one short teaser cut, right after the turn it happens in;
 *    each fall is teased at most once.
 *  - Line bridges (decisions 130): a jump over a player counts as drama (score + 1.5 per knock-off, + 0.5 per jump over
 *    a player that held); a turn with a knock plays like a fall (hold, slow motion through the jump and the shove).
 *  - Team pick (decisions 134): after the opening, a short "teams" card: the teams appear in the order they were made
 *    (mutual picks first, then one-sided, then the draw), while the chat shows up to 8 key lines from the room (lines
 *    that name other players with pick/team/trust words, shouts and whispers score higher; at most 2 per speaker).
 *  - Many bridges (more than VIDEO.allMax): only the VIDEO.featured most dramatic bridges are shown in full (the most
 *    dramatic last). Before them, a montage: the other bridges in wide shots of VIDEO.chunk side by side (the featured
 *    ones in the frame are dimmed), every turn fast-forwarded (a turn with a fall, knock or crossing at 1/montageRate
 *    of its length, a quiet one in montageQuickMs), with the event ticker and at most 2 lines a turn (shouts first).
 *    Meanwhile teasers are then only for featured bridges. The finale tracks across every far ledge.
 */
import { TIMING, type BridgeEpisode, type BridgeLine, type PhaseScript } from "./bridge";

export type VKind = "opening" | "teams" | "title" | "talk" | "turn" | "wait" | "routine" | "meanwhile" | "montage" | "finale" | "end";
export interface VSeg {
  i: number;
  kind: VKind;
  /** the bridge in focus (0 = all) */
  group: number;
  /** montage: the bridges in focus (the others in the frame are dimmed); else [] */
  focus: number[];
  /** the phase whose scene is drawn (0 platform, 1..n turns, n+1 end) */
  phase: number;
  start: number;
  dur: number;
  /** piecewise-linear knots: segment-local ms -> phase ms (monotonic) */
  map: [number, number][];
  /** chat lines, t0 in segment-local ms */
  lines: (BridgeLine & { t0: number })[];
  label: string;
  /** scrubber marker for the first segment of a block (opening, B2, ..., finale) */
  marker: string | null;
  /** a fall on the focused bridge: the camera cuts to the reverse at `fallAt` (local ms) */
  fallAt: number | null;
  /** the turn number (turn, wait, meanwhile) */
  turn: number | null;
}
export interface BridgeScore { group: number; deaths: number; crossed: number; knocked: number; lastTurn: number; margin: number; score: number }
export interface Video { segments: VSeg[]; total: number; order: BridgeScore[] }

export const VIDEO = {
  openingMs: 6500,
  titleMs: 3000,
  lineMs: 1050,
  roundGapMs: 450,
  waitMs: 1000,
  waitBannerMs: 2600,
  /** 0 = routine turns play in full */
  routineMs: 1800,
  holdMs: 1000,
  slowRate: 0.5,
  meanwhileMs: 1800,
  /** team pick card: lead-in, per key line, tail */
  teamsLeadMs: 2400,
  teamsLineMs: 1500,
  teamsTailMs: 2200,
  teamsLines: 8,
  /** many bridges: more than this and only `featured` play in full, the rest in the montage */
  allMax: 5,
  featured: 3,
  chunk: 5,
  montageRate: 2.2,
  montageQuickMs: 500,
  montageTitleMs: 1400,
  finaleMs: 5000,
  endMs: 7000,
} as const;

/** The turn the group's last player crossed or fell (or the last turn). */
export function lastTurnOf(ep: BridgeEpisode, group: number): number {
  const g = ep.groups.find((x) => x.group === group);
  for (const t of ep.turns) if (g && g.members.every((m) => t.end[m] && t.end[m].status !== "playing")) return t.n;
  return ep.turns.length;
}

export function bridgeScores(ep: BridgeEpisode): BridgeScore[] {
  return ep.groups.map((g) => {
    let deaths = 0, crossed = 0;
    const last = ep.turns[ep.turns.length - 1];
    for (const m of g.members) {
      const s = last?.end[m]?.status;
      if (s === "eliminated" || (ep.cut?.fell.includes(m) ?? false)) deaths++;
      else if (s === "crossed") crossed++;
    }
    const lastTurn = lastTurnOf(ep, g.group);
    const margin = Math.max(0, ep.timeLimit - lastTurn);
    let knocked = 0, held = 0;
    for (const t of ep.turns) for (const k of t.groups[g.group]?.knocks ?? []) { if (k.knocked) knocked++; else held++; }
    const score = deaths + 4 / (1 + margin) + 1.5 * knocked + 0.5 * held;
    return { group: g.group, deaths, crossed, knocked, lastTurn, margin, score: Math.round(score * 100) / 100 };
  });
}
export const bridgeOrder = (ep: BridgeEpisode) => [...bridgeScores(ep)].sort((a, b) => a.score - b.score || a.group - b.group);

const ORDER_RE = /\b(order|queue|line-?up)\b[^.]*\b(stands|holds|stays|is set|set|locked|settled|confirmed|agreed)\b|\b(agreed|confirming|confirm)\b[^.]*\b(order|queue)\b/i;
/** True if the line names every member of the queue, in order. */
export function namesOrder(text: string, members: string[]): boolean {
  let at = 0;
  for (const m of members) {
    const k = text.indexOf(m, at);
    if (k < 0) return false;
    at = k + m.length;
  }
  return true;
}
/** True if the line restates the queue: names every member in order, or says the order holds. */
export function restatesOrder(text: string, members: string[]): boolean {
  return namesOrder(text, members) || ORDER_RE.test(text);
}

/** The talk rounds kept for a group (see the header). */
export function keptRounds(ep: BridgeEpisode, group: number): number[] {
  const g = ep.groups.find((x) => x.group === group);
  if (!g) return [];
  const out: number[] = [];
  let stated = false; // the full order has been said in a kept round
  for (let r = 1; r <= ep.talkRounds; r++) {
    const lines = g.talk.filter((l) => l.round === r);
    if (!lines.length) continue;
    if (r > 1 && stated && lines.every((l) => restatesOrder(l.text, g.members))) continue;
    out.push(r);
    if (lines.some((l) => namesOrder(l.text, g.members))) stated = true;
  }
  return out;
}

/** Segment-local ms -> phase ms. */
export function mapAt(map: [number, number][], u: number): number {
  if (u <= map[0][0]) return map[0][1];
  for (let k = 1; k < map.length; k++) {
    const [a0, b0] = map[k - 1], [a1, b1] = map[k];
    if (u <= a1) return a1 > a0 ? b0 + ((u - a0) / (a1 - a0)) * (b1 - b0) : b1;
  }
  return map[map.length - 1][1];
}
/** Phase ms -> the first segment-local ms that reaches it. */
export function mapInv(map: [number, number][], p: number): number {
  if (p <= map[0][1]) return map[0][0];
  for (let k = 1; k < map.length; k++) {
    const [a0, b0] = map[k - 1], [a1, b1] = map[k];
    if (p <= b1) return b1 > b0 ? a0 + ((p - b0) / (b1 - b0)) * (a1 - a0) : a0;
  }
  return map[map.length - 1][0];
}

const PICK_RE = /\b(team|pick|choose|chose|want|with me|trust|together|partner|ally|join)\b/i;
/** The team room's key lines (see the header), in room order. */
export function keyTeamLines(ep: BridgeEpisode, max: number): BridgeLine[] {
  const tp = ep.teamPick;
  if (!tp) return [];
  const ids = new Set(ep.playerIds);
  const mutual = new Set(Object.entries(tp.placed).filter(([, v]) => v.startsWith("mutual")).map(([k]) => k));
  const scored = tp.lines.map((l, i) => {
    const named = (l.text.match(/\b\d{3}\b/g) ?? []).filter((x) => ids.has(x) && x !== l.id).length;
    let sc = Math.min(3, named) + (PICK_RE.test(l.text) ? 2 : 0) + (l.type === "shout" ? 2 : l.type === "whisper" ? 1.5 : 0) + (mutual.has(l.id) ? 1.5 : 0);
    sc += (l.round ?? 1) / 10; // later rounds a little: the deals firm up
    return { l, i, sc };
  });
  const per: Record<string, number> = {};
  const out: typeof scored = [];
  for (const x of [...scored].sort((a, b) => b.sc - a.sc || a.i - b.i)) {
    if (out.length >= max) break;
    if ((per[x.l.id] ?? 0) >= 2) continue;
    per[x.l.id] = (per[x.l.id] ?? 0) + 1;
    out.push(x);
  }
  return out.sort((a, b) => a.i - b.i).map((x) => x.l);
}

/** When the group's first drop starts in a phase (null if none). */
function dropAt(ep: BridgeEpisode, sc: PhaseScript, group: number): number | null {
  const g = ep.groups.find((x) => x.group === group);
  let at: number | null = null;
  for (const m of g?.members ?? []) for (const s of sc.actors[m] ?? []) if (s.drop) at = at === null ? s.t0 : Math.min(at, s.t0);
  return at;
}

type SegIn = Omit<VSeg, "i" | "start" | "focus"> & { focus?: number[] };

/** The many-bridges montage (see the header): chunks of adjacent bridges, every turn fast. */
function montage(ep: BridgeEpisode, scripts: PhaseScript[], featured: Set<number>): SegIn[] {
  const out: SegIn[] = [];
  const all = ep.groups.map((g) => g.group);
  let k = 0;
  for (let c = 0; c < all.length; c += VIDEO.chunk) {
    const gs = all.slice(c, c + VIDEO.chunk);
    const focus = gs.filter((g) => !featured.has(g));
    if (!focus.length) continue;
    k++;
    const label = `Bridges ${gs[0]}-${gs[gs.length - 1]}`;
    out.push({ kind: "montage", group: 0, focus, phase: 0, dur: VIDEO.montageTitleMs, map: [[0, scripts[0].total - VIDEO.montageTitleMs], [VIDEO.montageTitleMs, scripts[0].total]], lines: [], label, marker: `M${k}`, fallAt: null, turn: 0 });
    const last = Math.max(...focus.map((g) => lastTurnOf(ep, g)));
    for (let n = 1; n <= last; n++) {
      const sc = scripts[n];
      const turn = ep.turns[n - 1];
      const busy = focus.some((g) => {
        const r = turn.groups[g];
        return sc.fallGroups.includes(g) || Boolean(r && (r.knocks.length || r.crossings.length || r.falls.length));
      });
      const d = busy ? Math.round(sc.total / VIDEO.montageRate) : VIDEO.montageQuickMs;
      const map: [number, number][] = [[0, 0], [d, sc.total]];
      const mine = sc.lines.filter((l) => focus.includes(l.group));
      const pick = [...mine.filter((l) => l.type === "shout"), ...mine.filter((l) => l.type !== "shout" && turn.end[l.id]?.status === "eliminated")].slice(0, busy ? 2 : 1);
      const lines = pick.map((l, i) => ({ ...l, t0: Math.min(d - 200, 80 + i * Math.max(200, d / 3)) }));
      out.push({ kind: "montage", group: 0, focus, phase: n, dur: d, map, lines, label: `${label} · turn ${n}`, marker: null, fallAt: null, turn: n });
    }
  }
  return out;
}

export function buildVideo(ep: BridgeEpisode, scripts: PhaseScript[]): Video {
  const segs: SegIn[] = [];
  const nT = ep.turns.length;
  const endPhase = nT + 1;
  const many = ep.groups.length > VIDEO.allMax;
  const ranked = bridgeOrder(ep);
  const order = many ? ranked.slice(-VIDEO.featured) : ranked;
  const featured = new Set(order.map((o) => o.group));

  segs.push({ kind: "opening", group: 0, phase: 0, dur: VIDEO.openingMs, map: [[0, 0], [VIDEO.openingMs, VIDEO.openingMs]], lines: [], label: "Opening", marker: "Opening", fallAt: null, turn: null });
  if (ep.teamPick) {
    const key = keyTeamLines(ep, VIDEO.teamsLines);
    const dur = VIDEO.teamsLeadMs + key.length * VIDEO.teamsLineMs + VIDEO.teamsTailMs;
    segs.push({ kind: "teams", group: 0, phase: 0, dur, map: [[0, 0], [dur, Math.min(dur, scripts[0].total)]], lines: key.map((l, i) => ({ ...l, t0: VIDEO.teamsLeadMs - 600 + i * VIDEO.teamsLineMs })), label: "The teams", marker: "Teams", fallAt: null, turn: null });
  }
  if (many) segs.push(...montage(ep, scripts, featured));

  const shown = new Set<number>();
  const teased = new Set<string>(); // group:turn
  for (const o of order) {
    const g = o.group;
    shown.add(g);
    segs.push({ kind: "title", group: g, phase: 0, dur: VIDEO.titleMs, map: [[0, 0], [VIDEO.titleMs, VIDEO.titleMs]], lines: [], label: `Bridge ${g}`, marker: `B${g}`, fallAt: null, turn: null });
    // platform talk, condensed
    const grp = ep.groups.find((x) => x.group === g)!;
    const lines: VSeg["lines"] = [];
    let u = 300;
    for (const r of keptRounds(ep, g)) {
      for (const l of grp.talk.filter((x) => x.round === r)) { lines.push({ ...l, t0: u }); u += VIDEO.lineMs; }
      u += VIDEO.roundGapMs;
    }
    const talkMs = u + 900;
    segs.push({ kind: "talk", group: g, phase: 0, dur: talkMs, map: [[0, 0], [talkMs, talkMs]], lines, label: `Bridge ${g} · platform`, marker: null, fallAt: null, turn: null });
    // the turns of this bridge
    const last = lastTurnOf(ep, g);
    const proven = new Set<string>(); // boards of this bridge someone has stood on and that held
    for (let n = 1; n <= last; n++) {
      const sc = scripts[n];
      const turn = ep.turns[n - 1];
      const res = turn.groups[g];
      const mine = sc.lines.filter((l) => l.group === g);
      const drop = dropAt(ep, sc, g);
      const active = drop !== null || Boolean(res && (res.steps.length || res.falls.length || res.blocked.length || res.knocks.length));
      let map: [number, number][];
      let kind: VKind = "turn";
      let fallAt: number | null = null;
      const routine = Boolean(res && res.steps.length && !res.falls.length && !res.blocked.length && !res.crossings.length && !res.knocks.length
        && res.steps.every((x) => x.board !== null && proven.has(`${x.to}:${x.board}`)));
      if (!active) {
        kind = "wait";
        const d = turn.announcements.length ? VIDEO.waitBannerMs : VIDEO.waitMs;
        map = [[0, 0], [d, sc.total]];
      } else if (routine && VIDEO.routineMs > 0 && drop === null) {
        kind = "routine";
        const d = Math.max(VIDEO.routineMs, turn.announcements.length ? VIDEO.waitBannerMs : 0);
        map = [[0, 0], [d, sc.total]];
      } else if (drop !== null) {
        // hold before the step, slow motion through the break and the first of the drop, then real time
        const m0 = TIMING.moveStart;
        const slowEnd = Math.min(sc.total, drop + 900);
        const a1 = m0 + VIDEO.holdMs;
        const a2 = a1 + (slowEnd - (m0 + 60)) / VIDEO.slowRate;
        map = [[0, 0], [m0, m0], [a1, m0 + 60], [a2, slowEnd], [a2 + (sc.total - slowEnd), sc.total]];
        fallAt = m0;
      } else if (res?.knocks.length) {
        // a jump over a player that held: slow through the jump
        const m0 = TIMING.moveStart;
        const slowEnd = Math.min(sc.total, m0 + TIMING.jumpMs + 700);
        const a1 = m0 + VIDEO.holdMs * 0.6;
        const a2 = a1 + (slowEnd - (m0 + 60)) / VIDEO.slowRate;
        map = [[0, 0], [m0, m0], [a1, m0 + 60], [a2, slowEnd], [a2 + (sc.total - slowEnd), sc.total]];
      } else map = [[0, 0], [sc.total, sc.total]];
      const dur = map[map.length - 1][0];
      segs.push({
        kind, group: g, phase: n, dur, map, fallAt, turn: n,
        lines: mine.map((l) => ({ ...l, t0: mapInv(map, l.t0) })),
        label: kind === "wait" ? `turn ${n} · waiting` : kind === "routine" ? `turn ${n} · on proven boards` : `turn ${n}`, marker: null,
      });
      for (const x of res?.steps ?? []) if (x.board && !res.falls.some((f) => f.player === x.player)) proven.add(`${x.to}:${x.board}`);
      // meanwhile: a fall on a bridge not yet shown, once per fall
      for (const b of ep.groups.map((x) => x.group)) {
        if (shown.has(b) || !featured.has(b) || teased.has(`${b}:${n}`)) continue;
        const bd = dropAt(ep, sc, b);
        if (bd === null) continue;
        teased.add(`${b}:${n}`);
        const p0 = Math.max(0, bd - 1000), p1 = Math.min(sc.total, bd + 650);
        segs.push({ kind: "meanwhile", group: b, phase: n, dur: VIDEO.meanwhileMs, map: [[0, p0], [VIDEO.meanwhileMs, p1]], lines: [], label: `meanwhile on bridge ${b}`, marker: null, fallAt: 0, turn: n });
      }
    }
  }
  segs.push({ kind: "finale", group: 0, phase: endPhase, dur: VIDEO.finaleMs, map: [[0, 0], [VIDEO.finaleMs, VIDEO.finaleMs]], lines: [], label: "Finale", marker: "Finale", fallAt: null, turn: null });
  segs.push({ kind: "end", group: 0, phase: endPhase, dur: VIDEO.endMs, map: [[0, 0], [VIDEO.endMs, VIDEO.endMs]], lines: [], label: "End card", marker: null, fallAt: null, turn: null });
  let start = 0;
  const segments = segs.map((s, i) => { const v = { ...s, focus: s.focus ?? [], i, start }; start += s.dur; return v; });
  return { segments, total: start, order };
}

/** The segment at video time vt (the last one past the end). */
export function segAtVideo(v: Video, vt: number): VSeg {
  let lo = 0, hi = v.segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (v.segments[mid].start <= vt) lo = mid; else hi = mid - 1;
  }
  return v.segments[lo];
}
