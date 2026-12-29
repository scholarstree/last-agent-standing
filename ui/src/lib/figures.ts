/*
 * Shared rules for the new figures in both replays (pure functions, no drawing):
 *   - per-player character sheets (char_<player id>_<kind>) with the chibi cast as fallback,
 *   - the doll Watcher ("dolly") and her eye tracking (look_l / look_c / look_r),
 *   - the armed Wardens on posts around the field, who do the shooting in the 2D replay (the 3D yard's gun ports
 *     use the same shot assignment and firing rhythm).
 */
import { pickTag, type Anims, type Seg, type TurnScript } from "./pixel";

/* ---------- player sheets ---------- */

/**
 * Frame geometry of the per-player character sheets, from the sheets' `meta.character` block (art/characters/SHEETS.md).
 * v3 sheets: standing 64x88, fall 112x88, feet centre x 31.5, soles on row 84, figure ~72 px.
 */
export interface CharGeom {
  /** standing frame */
  w: number; h: number;
  /** fall frame */
  fallW: number; fallH: number;
  /** feet centre x and soles row inside a standing frame (falls share the soles row) */
  feetX: number; feetY: number;
  /** figure height in px, soles to the top of the head */
  figH: number;
}
/** Fallback when a sheet carries no meta.character (the v3 numbers). */
export const CHAR_GEOM: CharGeom = { w: 64, h: 88, fallW: 112, fallH: 88, feetX: 31.5, feetY: 84, figH: 72 };

/** The `meta.character` block of a char_* sheet JSON (only the fields used here). */
export interface CharMeta { frame?: { w: number; h: number }; feet?: { x: number; y: number }; soles_row?: number; figure_height?: number }

/** Geometry from any char_<id>_<kind> sheet's meta (standing kinds) and a char_<id>_fall sheet's meta. */
export function charGeom(sheets: Record<string, { character?: CharMeta | null }>): CharGeom {
  const names = Object.keys(sheets).filter(isCharSheet).sort();
  const stand = names.map((n) => sheets[n].character).find((c, i) => c?.frame && !names[i].endsWith("_fall"));
  const fall = names.map((n) => sheets[n].character).find((c, i) => c?.frame && names[i].endsWith("_fall"));
  const g = { ...CHAR_GEOM };
  if (stand?.frame) {
    g.w = stand.frame.w; g.h = stand.frame.h;
    g.feetX = stand.feet?.x ?? (g.w - 1) / 2;
    g.feetY = stand.soles_row ?? stand.feet?.y ?? g.feetY;
    g.figH = stand.figure_height ?? g.figH;
  }
  if (fall?.frame) { g.fallW = fall.frame.w; g.fallH = fall.frame.h; }
  return g;
}

/** Chat portrait crop (head and shoulders) inside a standing char frame: [x, y, size]. */
export function charPortrait(g: CharGeom): [number, number, number] {
  const size = Math.round(g.figH * 0.39); // ~28 px for a 72 px figure
  return [Math.round(g.feetX + 0.5 - size / 2), Math.max(0, g.feetY - g.figH - 2), size];
}
/** Chibi frames (32x40, fall 48x40): feet on row 35. */
export const CHIBI_FEET = 35;

export const isCharSheet = (name: string) => name.startsWith("char_");

/** Player ids that have their own character sheets (char_<id>_idle_frozen exists). */
export function charIds(sheetNames: string[]): Set<string> {
  return new Set(sheetNames.map((n) => /^char_([^_]+)_idle_frozen$/.exec(n)?.[1]).filter((c): c is string => Boolean(c)));
}

/**
 * Stand-ins for players without their own sheets: each borrows a drawn character's sheets (cycling through them in
 * id order), so a big test cast can be seen before every persona has a character. Their bibs show the borrowed number.
 */
export function charDoubles(playerIds: string[], own: Set<string>): Record<string, string> {
  const drawn = [...own].sort();
  const out: Record<string, string> = {};
  if (!drawn.length) return out;
  [...playerIds].sort().filter((id) => !own.has(id)).forEach((id, i) => (out[id] = drawn[i % drawn.length]));
  return out;
}

/** Sheet name for a player's animation kind: their own char_<id>_<kind>, a borrowed one, else the chibi cast's. */
export function playerSheet(
  has: (name: string) => boolean, cast: Record<string, string>, id: string, kind: string, doubles: Record<string, string> = {},
): string {
  const own = `char_${id}_${kind}`;
  if (has(own)) return own;
  const twin = doubles[id] ? `char_${doubles[id]}_${kind}` : "";
  return twin && has(twin) ? twin : `chibi_${cast[id]}_${kind}`;
}


/**
 * The sheet, kind and tag to draw a segment with: normally playerSheet's; a segment with an `alt` (a wounded player's
 * `hit`) falls back to it when that sheet doesn't exist or lacks the tag (chibis, older char sheets).
 */
export function playerSeg(
  has: (name: string) => boolean, cast: Record<string, string>, id: string, seg: Pick<Seg, "kind" | "tag" | "alt">,
  doubles: Record<string, string>, tagsOf: (name: string) => Record<string, unknown> | undefined,
): { sheet: string; kind: string; tag: string; alt: boolean } {
  const sheet = playerSheet(has, cast, id, seg.kind, doubles);
  if (seg.alt && !(has(sheet) && pickTag(tagsOf(sheet), seg.tag))) {
    return { sheet: playerSheet(has, cast, id, seg.alt.kind, doubles), kind: seg.alt.kind, tag: seg.alt.tag, alt: true };
  }
  return { sheet, kind: seg.kind, tag: seg.tag, alt: false };
}

/**
 * Animation registry over every sheet a player may use (chars and chibis). Durations are the longest across sheets, so
 * the turn script leaves enough time for the slowest fall.
 */
export function animsOver(
  sheets: Record<string, { frames: { dur: number }[]; tags: Record<string, [number, number]> }>,
  prefixes: string[],
): Anims {
  const list = (kind: string) => prefixes.map((p) => sheets[`${p}_${kind}`]).filter(Boolean);
  return {
    has: (kind, tag) => list(kind).some((s) => pickTag(s.tags, tag) !== null),
    dur: (kind, tag) => Math.max(0, ...list(kind).map((s) => {
      const name = pickTag(s.tags, tag);
      const r = name ? s.tags[name] : undefined;
      return r ? s.frames.slice(r[0], r[1] + 1).reduce((a, f) => a + f.dur, 0) : 0;
    })),
  };
}

/* ---------- Watcher figure ---------- */

export type WatcherFigure = "dolly" | "watcher" | "doll";

/** `?watcher=` -> sheet name. dolly is the default; lantern = the old watcher sheet; doll = the old prototype. */
export function watcherFigure(param: string | null | undefined): WatcherFigure {
  if (param === "lantern" || param === "watcher") return "watcher";
  if (param === "doll") return "doll";
  return "dolly";
}

/** How long a look must hold before the eyes may move again. */
export const LOOK_HOLD_MS = 300;

export type Look = "look_l" | "look_c" | "look_r";

/** Screen-space horizontal offset (target minus Watcher) -> look tag; |dx| <= dead counts as centre. */
export function lookFor(dx: number, dead: number): Look {
  return dx < -dead ? "look_l" : dx > dead ? "look_r" : "look_c";
}

/** Keeps each look at least LOOK_HOLD_MS so the eyes don't jitter. Clock = any monotonic ms. */
export class LookHold {
  private cur: Look | null = null;
  private since = 0;
  update(want: Look, clock: number): Look {
    if (this.cur === null || clock < this.since) { this.cur = want; this.since = clock; }
    else if (want !== this.cur && clock - this.since >= LOOK_HOLD_MS) { this.cur = want; this.since = clock; }
    return this.cur;
  }
}

/** Victims of the turn's shots, in firing order, with their cell and shot time. */
export function victimsOf(script: TurnScript): { id: string; x: number; y: number; at: number }[] {
  return [...script.shots].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)).map((k) => ({ id: k.id, x: k.pos[0], y: k.pos[1], at: k.at }));
}

/**
 * The doll's stare (red turns, between her turn and the frozen-faces shot): her eyes sweep slowly across the crowd,
 * left, centre, right, as the field sees her. Null outside the stare.
 */
export function stareSweep(script: TurnScript, t: number): Look | null {
  const b = script.beats;
  if (!b || t < b.turnEnd || t >= b.stareEnd) return null;
  const u = (t - b.turnEnd) / Math.max(1, b.stareEnd - b.turnEnd);
  return u < 0.3 ? "look_l" : u < 0.62 ? "look_c" : "look_r";
}

/**
 * Who the doll looks at, at time t: from the first kill cut on, the victim being shot (the latest one whose cut has
 * come); otherwise the player who moved most recently this turn (latest started move, ties to the one nearest the
 * line); otherwise the player nearest the line. Returns the actor id or null.
 */
export function lookTarget(script: TurnScript, t: number): string | null {
  const live = script.shots.filter((k) => t >= Math.min(k.cut, k.at - WARDEN_AIM_MS));
  if (live.length) return live[live.length - 1].id;
  let best: { id: string; t0: number; y: number } | null = null;
  let front: { id: string; y: number } | null = null;
  for (const [id, segs] of Object.entries(script.actors)) {
    const cur = segs.find((s) => t >= s.t0 && t < s.t1) ?? segs[segs.length - 1];
    if (!cur || cur.kind === "none" || cur.kind === "fall") continue;
    const y = cur.to[1];
    if (!front || y > front.y) front = { id, y };
    for (const s of segs) {
      const moved = s.from[0] !== s.to[0] || s.from[1] !== s.to[1] || s.lunge || /^(walk|run|bump|push|pushed)$/.test(s.kind);
      if (!moved || s.t0 > t) continue;
      if (!best || s.t0 > best.t0 || (s.t0 === best.t0 && y > best.y)) best = { id, t0: s.t0, y };
    }
  }
  return best?.id ?? front?.id ?? null;
}

/* ---------- Wardens ---------- */

export interface WardenPost {
  /** position in field units: x across (0..W), y along (0 = start edge; row r spans r..r+1) */
  x: number;
  y: number;
  /** -1 = left edge (faces +x), +1 = right edge (faces -x) */
  side: -1 | 1;
  variant: string; // W1, W2
}

/** How far outside the field cells the Wardens stand (field units). */
export const WARDEN_OUT = 0.62;

/**
 * Six posts: both side edges at about 0.3 and 0.65 of the way to the finish, and one each side just past the finish
 * line (or the far edge). Variants alternate so neighbours differ.
 */
export function wardenPosts(W: number, H: number, line: number | null, variants: string[]): WardenPost[] {
  if (!variants.length) return [];
  const fin = line !== null ? line + 1 : H;
  const ys = [fin * 0.3, fin * 0.65, fin + 0.15];
  const out: WardenPost[] = [];
  ys.forEach((y, i) => {
    out.push({ x: -WARDEN_OUT, y, side: -1, variant: variants[i % variants.length] });
    out.push({ x: W + WARDEN_OUT, y, side: 1, variant: variants[(i + 1) % variants.length] });
  });
  return out;
}

/** Each victim goes to the nearest Warden; returns post index -> victims (in id order). */
export function assignShots<V extends { id: string; x: number; y: number }>(posts: WardenPost[], victims: V[]): Map<number, V[]> {
  const out = new Map<number, V[]>();
  if (!posts.length) return out;
  for (const v of victims) {
    const cx = v.x + 0.5, cy = v.y + 0.5;
    let bi = 0, bd = Infinity;
    posts.forEach((p, i) => {
      const d = Math.hypot(p.x - cx, p.y - cy);
      if (d < bd - 1e-9) { bd = d; bi = i; }
    });
    out.set(bi, [...(out.get(bi) ?? []), v]);
  }
  return out;
}

export const WARDEN_AIM_MS = 500; // raise and aim this long before the shot
export const WARDEN_FIRE_FRAME_MS = 80; // fire1, fire2: one burst per target
export const WARDEN_HOLD_MS = 450; // stay on aim after the last burst, then lower
export const TRACER_MS = 120; // the tracer shows through fire1 and into fire2

export interface WardenPose {
  view: "ease" | "aim" | "fire1" | "fire2";
  /** index into the warden's targets it is turned towards (aim/fire), or -1 */
  target: number;
  /** tracer visible this frame, towards `target` */
  tracer: boolean;
  /** 0..1 muzzle flash strength */
  flash: number;
}

/**
 * A shooter's pose at time t of the turn (a Warden in the 2D replay, a gun port in the 3D yard), given the shot times
 * of its targets in firing order: it aims WARDEN_AIM_MS before each shot (or swings straight over from the previous
 * target), fires one burst per target, holds on the last one, then lowers.
 */
export function wardenPoseAt(t: number, times: number[]): WardenPose {
  const idle: WardenPose = { view: "ease", target: -1, tracer: false, flash: 0 };
  const n = times.length;
  if (!n || t < times[0] - WARDEN_AIM_MS) return idle;
  const burst = 2 * WARDEN_FIRE_FRAME_MS;
  let k = -1;
  for (let i = 0; i < n; i++) if (t >= times[i]) k = i;
  if (k < 0) return { view: "aim", target: 0, tracer: false, flash: 0 };
  const e = t - times[k];
  if (e < burst) return { view: e < WARDEN_FIRE_FRAME_MS ? "fire1" : "fire2", target: k, tracer: e < TRACER_MS, flash: Math.max(0, 1 - e / burst) };
  if (k < n - 1) return { view: "aim", target: k + 1, tracer: false, flash: 0 };
  if (e < burst + WARDEN_HOLD_MS) return { view: "aim", target: k, tracer: false, flash: 0 };
  return idle;
}

/** Muzzle position inside a 40x64 warden view (where the fire frames draw the flash), from the top-left. */
export const WARDEN_MUZZLE = { x: 19, y: 15 };
