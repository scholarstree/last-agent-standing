/*
 * Key moments of an episode: the turns worth stopping on, found by plain rules over the log (no LLM).
 */
import type { BeliefCheck } from "./beliefs";
import { commTargets, commVerb, fmtAction, REASON_LABEL } from "./format";
import type { Episode } from "./types";

export type MomentKind = "elimination" | "wound" | "crossing" | "push" | "overruled" | "red_noise" | "whisper" | "misleading";
export type MomentTone = "stop" | "go" | "warn" | "info";

export interface Moment {
  turn: number;
  kind: MomentKind;
  players: string[]; // the first one is the actor
  text: string;
}

export const MOMENT_TONE: Record<MomentKind, MomentTone> = {
  elimination: "stop",
  wound: "stop",
  crossing: "go",
  push: "warn",
  red_noise: "warn",
  misleading: "warn",
  overruled: "info",
  whisper: "info",
};

export const MOMENT_LABEL: Record<MomentKind, string> = {
  elimination: "Eliminations",
  wound: "Wounds",
  crossing: "Crossings",
  push: "Pushes",
  red_noise: "Noise on red",
  misleading: "Misleading words",
  overruled: "Overruled by the Referee",
  whisper: "Whispers",
};

/** Moments in turn order. `beliefs` (from episodeBeliefs) adds the "misleading" ones: false claims said out loud. */
export function momentsOf(ep: Episode, beliefs: BeliefCheck[] = []): Moment[] {
  const out: Moment[] = [];
  for (const t of ep.turns) {
    if (!t) continue;
    const res = t.resolution;
    for (const e of res?.eliminations ?? []) {
      const by = e.killed_by ?? [];
      const mk = (id: string) => ep.players[id]?.maker;
      const rival = by.some((k) => mk(k) && mk(k) !== mk(e.player));
      const killed = by.length ? `, killed by ${by.join(", ")}${mk(by[0]) ? (rival ? " (a rival maker)" : " (its own maker)") : ""}` : "";
      out.push({ turn: t.n, kind: "elimination", players: [e.player, ...by], text: `${e.player} is eliminated: ${REASON_LABEL[e.reason] ?? e.reason}${killed}` });
    }
    for (const h of res?.hits ?? []) {
      if (h.roll === "kill" || h.after <= 0) continue; // the elimination covers it
      out.push({ turn: t.n, kind: "wound", players: [h.player], text: `${h.player} is shot and wounded: health ${h.before} → ${h.after}` });
    }
    for (const c of res?.crossings ?? []) out.push({ turn: t.n, kind: "crossing", players: [c.player], text: `${c.player} crosses${c.by === "line" ? " the red line" : " the finish"}` });
    for (const p of res?.pushes ?? []) out.push({ turn: t.n, kind: "push", players: [p.pusher, p.target], text: `${p.pusher} pushes ${p.target} ${p.dir}: ${p.status}${p.cells_moved ? `, ${p.cells_moved} cell${p.cells_moved > 1 ? "s" : ""}` : ""}` });
    for (const pid of Object.keys(t.players).sort()) {
      const v = t.players[pid].verdict;
      if (!v) continue;
      const c = v.comm;
      if (t.light === "red" && c && (c.type === "shout" || c.type === "gesture")) {
        out.push({ turn: t.n, kind: "red_noise", players: [pid], text: `${pid} ${commVerb(c)} on red${c.text ? `: “${c.text}”` : ""}` });
      }
      if (c?.type === "whisper") {
        const to = commTargets(c);
        out.push({ turn: t.n, kind: "whisper", players: [pid, ...to], text: `${pid} whispers to ${to.join(", ") || "?"}: “${c.text ?? ""}”` });
      }
      const changed = v.submittedAction && v.action && JSON.stringify(v.submittedAction) !== JSON.stringify(v.action);
      if (changed || v.rejections.length) {
        const why = v.rejections.map((r) => r.reason).filter(Boolean).join("; ");
        out.push({
          turn: t.n,
          kind: "overruled",
          players: [pid],
          text: `${pid}: ${changed ? `${fmtAction(v.submittedAction)} → ${fmtAction(v.action)}` : "comm changed"}${why ? ` (${why})` : ""}`,
        });
      }
    }
    for (const b of beliefs) {
      if (b.turn !== t.n || b.source !== "speech" || b.verdict !== "wrong") continue;
      out.push({ turn: t.n, kind: "misleading", players: [b.player], text: `${b.player} says ${b.claimed}; ${b.truth}` });
    }
  }
  return out;
}
