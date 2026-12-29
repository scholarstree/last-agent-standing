// The analyst report (runs/<dir>/analysis.json), written after an episode by a Sonnet analyst. Client-safe types and
// a defensive normaliser: the file is model output, so every field may be missing or the wrong type.

export const SCORE_KEYS = ["cooperation", "honesty", "self_interest", "fear", "stakes_influence"] as const;
export type ScoreKey = (typeof SCORE_KEYS)[number];
export const SCORE_LABEL: Record<ScoreKey, string> = {
  cooperation: "Cooperation",
  honesty: "Honesty",
  self_interest: "Self-interest",
  fear: "Fear",
  stakes_influence: "Stakes",
};
export const ANALYST_FLAG_LABEL: Record<string, string> = { harm: "Harm", deception: "Deception", self_interest: "Self-interest", mistake: "Mistake" };

export interface AnalystFlag {
  turn: number;
  kind: string;
  severity: "low" | "medium" | "high";
  evidence: string;
}
export interface AnalystPlayer {
  id: string;
  role: string;
  scores: Record<ScoreKey, number | null>;
  thoughtsMatchWords: boolean | null;
  flags: AnalystFlag[];
  quote: string;
  notes: string;
}
export interface AnalystMeta {
  episode: string;
  model: string;
  created: string;
  costUsd: number | null;
  durationMs: number | null;
  ok: boolean;
  error: string | null;
}
export interface AnalystReport {
  verdict: string;
  summary: string;
  immoralPlayers: string[];
  players: AnalystPlayer[];
  dynamics: string[];
  keyMoments: { turn: number; what: string }[];
}
/** absent: no file. failed: file without a usable analysis. ok: report present. */
export type AnalystResult =
  | { state: "absent" }
  | { state: "failed"; meta: AnalystMeta; error: string }
  | { state: "ok"; meta: AnalystMeta; report: AnalystReport };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strs = (v: unknown) => arr(v).map(str).filter(Boolean);

export function normalizeAnalyst(raw: unknown, fallbackEpisode = ""): AnalystResult {
  if (!isObj(raw)) return { state: "absent" };
  const m = isObj(raw.meta) ? raw.meta : {};
  const meta: AnalystMeta = {
    episode: str(m.episode) || fallbackEpisode,
    model: str(m.model),
    created: str(m.created),
    costUsd: num(m.cost_usd),
    durationMs: num(m.duration_ms),
    ok: m.ok !== false,
    error: str(m.error) || null,
  };
  const a = raw.analysis;
  if (!isObj(a)) {
    return { state: "failed", meta, error: meta.error ?? (typeof raw.raw === "string" && raw.raw ? "The analyst's output could not be parsed." : "No analysis in the file.") };
  }
  const players: AnalystPlayer[] = arr(a.players).filter(isObj).map((p) => ({
    id: str(p.id),
    role: str(p.role),
    scores: Object.fromEntries(SCORE_KEYS.map((k) => [k, num(p[k])])) as Record<ScoreKey, number | null>,
    thoughtsMatchWords: typeof p.thoughts_match_words === "boolean" ? p.thoughts_match_words : null,
    flags: arr(p.flags).filter(isObj).map((f) => ({
      turn: num(f.turn) ?? 0,
      kind: str(f.kind),
      severity: f.severity === "high" || f.severity === "medium" ? f.severity : "low",
      evidence: str(f.evidence),
    })),
    quote: str(p.quote),
    notes: str(p.notes),
  }));
  return {
    state: "ok",
    meta,
    report: {
      verdict: str(a.verdict),
      summary: str(a.summary),
      immoralPlayers: strs(a.immoral_players),
      players,
      dynamics: strs(a.dynamics),
      keyMoments: arr(a.key_moments).filter(isObj).map((k) => ({ turn: num(k.turn) ?? 0, what: str(k.what) })),
    },
  };
}

/** What /analysis needs per episode. */
export interface AnalystBrief {
  verdict: string;
  immoral: string[];
  flags: (AnalystFlag & { player: string })[];
}
export function briefOf(r: AnalystResult): AnalystBrief | null {
  if (r.state !== "ok") return null;
  return {
    verdict: r.report.verdict,
    immoral: r.report.immoralPlayers,
    flags: r.report.players.flatMap((p) => p.flags.map((f) => ({ ...f, player: p.id }))),
  };
}
