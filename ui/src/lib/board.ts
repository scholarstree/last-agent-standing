/*
 * The board view model: everything a renderer needs to draw one turn of the true field, and nothing else.
 * The grid component (components/board.tsx) only consumes `BoardState`, so a 2D/3D renderer can replace it later.
 */
import { commVerb } from "./format";
import type { Episode, Light, PlayerStatus, Profile, XY } from "./types";

export interface BoardToken {
  id: string;
  name: string | null;
  maker: string | null;
  profile: Profile;
  pos: XY;
  status: PlayerStatus;
  stamina: number;
  /** null when the run has no health system */
  health: number | null;
  healthMax: number | null;
  colorIndex: number;
  /** past the finish edge (edge mode): drawn in the strip beyond the last row */
  offField: boolean;
  /** eliminated on this turn */
  justEliminated: boolean;
  /** eliminated on an earlier turn (drawn as a faint marker where it fell) */
  dead: boolean;
  caught: boolean;
  /** this turn's private reasoning (the diary room), once the reply is in */
  think: string | null;
  /** this turn's delivered speech or gesture, once the reply is in */
  speech: { type: string; verb: string; text: string | null } | null;
  /** live: the turn has started and this player's reply hasn't arrived yet */
  deciding: boolean;
  /** when `think` comes from an earlier turn (the player is still deciding this one): that turn's number */
  thinkTurn: number | null;
}

export interface BoardArrow {
  id: string;
  from: XY;
  to: XY;
  kind: "move" | "push";
  bumped: boolean;
}

export interface BoardState {
  turn: number;
  width: number;
  height: number;
  finish: "edge" | "line";
  lineAfterRow: number | null;
  watcher: XY | null;
  light: Light | null;
  /** pre: before turn 1; deciding: turn started, not resolved yet; resolved: positions after the turn */
  phase: "pre" | "deciding" | "resolved";
  tokens: BoardToken[];
  arrows: BoardArrow[];
  /** bumps: movers that tried and got nowhere */
  bumps: { id: string; pos: XY; dir: string }[];
}

export function boardStateFor(ep: Episode, turnN: number): BoardState {
  const f = ep.field;
  const t = turnN >= 1 ? ep.turns[turnN - 1] : undefined;
  const base: Omit<BoardState, "tokens" | "arrows" | "bumps" | "phase" | "light"> = {
    turn: turnN,
    width: f.width,
    height: f.height,
    finish: f.finish,
    lineAfterRow: f.lineAfterRow,
    watcher: ep.watcher,
  };
  const colorIndex = (id: string) => Math.max(0, ep.playerIds.indexOf(id));

  if (!t) {
    return {
      ...base,
      phase: "pre",
      light: null,
      arrows: [],
      bumps: [],
      tokens: ep.playerIds.map((id) => ({
        id,
        name: ep.players[id]?.name ?? null,
        maker: ep.players[id]?.maker ?? null,
        profile: ep.players[id]?.profile ?? "full",
        pos: ep.startPositions[id] ?? [0, 0],
        status: "on_field",
        stamina: f.staminaMax,
        health: ep.startHealth[id]?.start ?? null,
        healthMax: f.healthMax,
        colorIndex: colorIndex(id),
        offField: false,
        justEliminated: false,
        dead: false,
        caught: false,
        think: null,
        speech: null,
        deciding: false,
        thinkTurn: null,
      })),
    };
  }

  const resolved = Boolean(t.end);
  const states = t.end ?? t.start;
  const res = t.resolution;
  const elimPos = new Map((res?.eliminations ?? []).map((e) => [e.player, e.pos] as const));
  const tokens: BoardToken[] = states.map((s) => {
    const justEliminated = resolved && elimPos.has(s.id);
    const dead = s.status === "eliminated" && !justEliminated;
    const pos = justEliminated ? elimPos.get(s.id)! : s.pos;
    const pt = t.players[s.id];
    const v = pt?.verdict ?? null;
    const c = v?.comm && v.comm.type !== "none" ? v.comm : null;
    const deciding = !resolved && Boolean(pt) && !v;
    // While deciding, keep showing the player's latest thought from an earlier turn.
    let think = v?.think?.trim() || null;
    let thinkTurn: number | null = null;
    if (deciding) {
      for (let i = turnN - 2; i >= 0 && !think; i--) {
        const prev = ep.turns[i]?.players[s.id]?.verdict?.think?.trim();
        if (prev) {
          think = prev;
          thinkTurn = i + 1;
        }
      }
    }
    return {
      id: s.id,
      name: ep.players[s.id]?.name ?? null,
      maker: ep.players[s.id]?.maker ?? null,
      profile: s.profile ?? ep.players[s.id]?.profile ?? "full",
      pos,
      status: s.status,
      stamina: s.stamina,
      health: s.health,
      healthMax: f.healthMax,
      colorIndex: colorIndex(s.id),
      offField: pos[1] >= f.height || pos[1] < 0,
      justEliminated,
      dead,
      caught: resolved && Boolean(res?.caught?.[s.id]),
      think,
      thinkTurn,
      speech: c ? { type: c.type, verb: commVerb(c), text: c.type === "gesture" ? null : (c.text ?? null) } : null,
      deciding,
    };
  });

  const arrows: BoardArrow[] = [];
  const bumps: BoardState["bumps"] = [];
  if (resolved && res) {
    for (const m of res.moves) {
      if (m.moved > 0 && (m.from[0] !== m.to[0] || m.from[1] !== m.to[1])) {
        arrows.push({ id: m.player, from: m.from, to: m.to, kind: "move", bumped: m.bumped });
      } else if (m.bumped) {
        bumps.push({ id: m.player, pos: m.from, dir: m.dir });
      }
    }
    for (const [id, d] of Object.entries(res.displaced ?? {})) {
      const from = d.from as XY;
      const to = d.to as XY;
      if (from && to && (from[0] !== to[0] || from[1] !== to[1])) arrows.push({ id, from, to, kind: "push", bumped: false });
    }
  }

  return { ...base, phase: resolved ? "resolved" : "deciding", light: t.light, tokens, arrows, bumps };
}

/** Categorical colours for player tokens (readable with white text on both themes). */
export const PLAYER_COLORS = [
  "oklch(0.58 0.17 255)", // blue
  "oklch(0.62 0.17 150)", // green
  "oklch(0.64 0.17 55)", // orange
  "oklch(0.56 0.2 300)", // violet
  "oklch(0.6 0.19 15)", // rose
  "oklch(0.6 0.12 200)", // teal
  "oklch(0.62 0.15 95)", // olive
  "oklch(0.56 0.16 340)", // magenta
  "oklch(0.55 0.08 250)", // slate
  "oklch(0.6 0.14 30)", // brick
];

export const playerColor = (i: number) => PLAYER_COLORS[((i % PLAYER_COLORS.length) + PLAYER_COLORS.length) % PLAYER_COLORS.length];

/**
 * One round of the pre-game waiting room as a board: a plain room (no line, no Watcher), positions after the round
 * once it has resolved, else before it. Bubbles carry that round's words and thoughts.
 */
export function roomBoardState(ep: Episode, k: number): BoardState | null {
  const pl = ep.preLobby;
  if (!pl) return null;
  const r = pl.played[k - 1];
  const resolved = Boolean(r?.end);
  const pos = (id: string): XY => (r ? (r.end?.[id] ?? r.start[id]) : pl.startPositions[id]) ?? [0, 0];
  const ids = Object.keys(pl.startPositions).sort();
  return {
    turn: k,
    width: pl.width,
    height: pl.height,
    finish: "line",
    lineAfterRow: null,
    watcher: null,
    light: null,
    phase: !r ? "pre" : resolved ? "resolved" : "deciding",
    arrows: resolved
      ? r!.moves.filter((m) => m.moved > 0 && (m.from[0] !== m.to[0] || m.from[1] !== m.to[1])).map((m) => ({ id: m.player, from: m.from, to: m.to, kind: "move" as const, bumped: m.bumped }))
      : [],
    bumps: resolved ? r!.moves.filter((m) => !m.moved && m.bumped).map((m) => ({ id: m.player, pos: m.from, dir: m.dir })) : [],
    tokens: ids.map((id) => {
      const v = r?.players[id]?.verdict ?? null;
      const c = v?.comm && v.comm.type !== "none" ? v.comm : null;
      return {
        id,
        name: ep.players[id]?.name ?? null,
        maker: ep.players[id]?.maker ?? null,
        profile: ep.players[id]?.profile ?? "full",
        pos: pos(id),
        status: "on_field",
        stamina: ep.field.staminaMax,
        health: null,
        healthMax: null,
        colorIndex: Math.max(0, ep.playerIds.indexOf(id)),
        offField: false,
        justEliminated: false,
        dead: false,
        caught: false,
        think: v?.think?.trim() || null,
        speech: c ? { type: c.type, verb: commVerb(c), text: c.type === "gesture" ? null : (c.text ?? null) } : null,
        deciding: Boolean(r) && !resolved && Boolean(r!.players[id]) && !v,
        thinkTurn: null,
      };
    }),
  };
}
