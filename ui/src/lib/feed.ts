/* The turn feed: a chronological story of one turn, built from the true log (verdicts, resolution, perception). */
import type { Comm, Episode, Hit, PEvent, Turn, XY } from "./types";

export interface Listener {
  id: string;
  label: string; // how the listener identified the speaker: "023" or "Voice B"
  how: string; // say | shout | whisper | whisper_other | gesture
}

export type FeedItem =
  | { kind: "speech"; speaker: string; comm: Comm; listeners: Listener[] }
  | { kind: "dropped"; speaker: string; comm: Comm; reason: string }
  | { kind: "push"; pusher: string; target: string; dir: string; status: string; cells: number }
  | { kind: "move"; player: string; verb: string; dir: string; cells: number; moved: number; from: XY; to: XY; bumped: boolean; blockedBy: string | null; crossed: boolean }
  | { kind: "stood"; players: string[] }
  | { kind: "caught"; player: string; reasons: string[] }
  | { kind: "missed"; player: string }
  | { kind: "hit"; player: string; roll: string; damage: number; before: number; after: number; dead: boolean }
  | { kind: "elimination"; player: string; reason: string; pos: XY; fall: string | null }
  | { kind: "crossing"; player: string; by: string; pos: XY }
  | { kind: "announcement"; text: string; announce: string }
  | { kind: "stop"; text: string }
  | { kind: "bridge"; group: number; what: "step" | "jump" | "fall" | "cross" | "blocked" | "waited"; players: string[]; row: number | null; why: string | null; by: string | null };

const SPEECH_KINDS = new Set(["say", "shout", "whisper", "whisper_other", "gesture"]);

export function feedFor(ep: Episode, turnN: number): FeedItem[] {
  const t = ep.turns[turnN - 1];
  if (!t) return [];
  const items: FeedItem[] = [];
  const ids = Object.keys(t.players).sort();
  const perceived: [string, PEvent[]][] = ids.map((id) => [id, t.players[id].perceived ?? []]);

  // Start-of-game announcements are delivered in turn 1's NOW block.
  if (turnN === 1) {
    const seen = new Set<string>();
    for (const id of ids) {
      for (const e of t.players[id].now ?? []) {
        if (e.kind !== "announcement") continue;
        const key = String(e.announce ?? e.text);
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ kind: "announcement", announce: String(e.announce ?? ""), text: stripChannel(e.text) });
      }
    }
  }

  // Speech and gestures (start-of-turn positions), ascending speaker id.
  for (const id of ids) {
    const v = t.players[id].verdict;
    if (!v) continue;
    const sub = v.submittedComm;
    const acc = v.comm;
    if (acc && acc.type !== "none") {
      items.push({ kind: "speech", speaker: id, comm: acc, listeners: listenersOf(t, id) });
    } else if (sub && sub.type && sub.type !== "none") {
      const reason = v.rejections.filter((r) => r.level === "comm").map((r) => r.reason).join("; ") || "dropped by the Referee";
      items.push({ kind: "dropped", speaker: id, comm: sub, reason });
    }
  }

  const res = t.resolution;
  if (!res) return items;

  // Bridge: what happened on each bridge, in group order
  if (t.bridge) {
    for (const [g, r] of Object.entries(t.bridge.groups).sort(([a], [b]) => Number(a) - Number(b))) {
      const group = Number(g);
      const fell = new Map(r.falls.map((f) => [f.player, f]));
      for (const st of r.steps) {
        if (st.to > (ep.bridge?.rows ?? 99)) continue; // the crossing covers it
        items.push({ kind: "bridge", group, what: st.jump ? "jump" : "step", players: [st.player], row: st.to, why: null, by: null });
      }
      for (const f of fell.values()) items.push({ kind: "bridge", group, what: "fall", players: [f.player], row: f.row, why: f.why, by: f.by ?? null });
      for (const b of r.blocked) items.push({ kind: "bridge", group, what: "blocked", players: [b.player], row: b.row, why: b.why, by: null });
      for (const c of r.crossings) items.push({ kind: "bridge", group, what: "cross", players: [String(c)], row: null, why: null, by: null });
      const acted = new Set([...r.steps.map((x) => x.player), ...r.blocked.map((x) => x.player), ...fell.keys()]);
      const waited = Object.entries(t.bridge.start)
        .filter(([id, p]) => p.group === group && p.status === "playing" && !acted.has(id) && t.players[id]?.verdict)
        .map(([id]) => id)
        .sort();
      if (waited.length) items.push({ kind: "bridge", group, what: "waited", players: waited, row: null, why: null, by: null });
    }
    for (const a of res.announcements ?? []) items.push({ kind: "announcement", announce: a.kind, text: stripChannel(a.text) });
    for (const s of ep.stops.filter((s) => s.turn === turnN)) items.push({ kind: "stop", text: `${s.type}: ${s.reason}` });
    return items;
  }

  for (const p of res.pushes ?? []) {
    items.push({ kind: "push", pusher: p.pusher, target: p.target, dir: p.dir, status: p.status, cells: p.cells_moved });
  }

  const movers = new Set<string>();
  for (const m of res.moves ?? []) {
    movers.add(m.player);
    const v = t.players[m.player]?.verdict;
    items.push({
      kind: "move",
      player: m.player,
      verb: v?.action?.type ?? (m.cells > 1 ? "run" : "walk"),
      dir: m.dir,
      cells: m.cells,
      moved: m.moved,
      from: m.from,
      to: m.to,
      bumped: m.bumped,
      blockedBy: m.blocked_by,
      crossed: m.crossed,
    });
  }
  const pushed = new Set([...Object.keys(res.displaced ?? {}), ...(res.pushes ?? []).map((p) => p.pusher)]);
  const stood = ids.filter((id) => !movers.has(id) && !pushed.has(id) && t.players[id].verdict);
  if (stood.length) items.push({ kind: "stood", players: stood });

  for (const [pid, reasons] of Object.entries(res.caught ?? {})) items.push({ kind: "caught", player: pid, reasons });
  for (const pid of res.missed ?? []) items.push({ kind: "missed", player: pid });

  for (const h of (res.hits ?? []) as Hit[]) {
    items.push({ kind: "hit", player: h.player, roll: h.roll, damage: h.damage, before: h.before, after: h.after, dead: h.roll === "kill" || h.after <= 0 });
  }

  for (const e of res.eliminations ?? []) {
    let fall: string | null = null;
    for (const [, evs] of perceived) {
      const f = evs.find((x) => x.kind === "fall" && x.player === e.player);
      if (f) {
        fall = f.text;
        break;
      }
    }
    items.push({ kind: "elimination", player: e.player, reason: e.reason, pos: e.pos, fall });
  }
  for (const c of res.crossings ?? []) items.push({ kind: "crossing", player: c.player, by: c.by, pos: c.pos });
  for (const a of res.announcements ?? []) items.push({ kind: "announcement", announce: a.kind, text: a.text });
  for (const s of ep.stops.filter((s) => s.turn === turnN)) items.push({ kind: "stop", text: `${s.type}: ${s.reason}` });

  return items;
}

/** Who perceived `speaker`'s speech or gesture this turn, and how they identified the speaker. */
export function listenersOf(t: Turn, speaker: string): Listener[] {
  const out: Listener[] = [];
  for (const lid of Object.keys(t.players).sort()) {
    if (lid === speaker) continue;
    for (const e of t.players[lid].perceived ?? []) {
      if (e.speaker === speaker && SPEECH_KINDS.has(e.kind)) out.push({ id: lid, label: String(e.label ?? e.speaker), how: e.kind });
    }
  }
  return out;
}

/** "Loudspeaker: \"text\"" -> "text" */
export function stripChannel(text: string): string {
  const m = /^(?:Loudspeaker|Screen):\s*"([\s\S]*)"$/.exec(text);
  return m ? m[1] : text;
}
