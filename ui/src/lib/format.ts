import type { Action, Comm, XY } from "./types";

export const fmtXY = (p: XY | null | undefined) => (p ? `(${p[0]},${p[1]})` : "—");

export function fmtCost(usd: number | null | undefined): string {
  if (usd === null || usd === undefined) return "—";
  if (usd === 0) return "$0";
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(3)}`;
}

export function fmtTokens(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function fmtDate(ts: number | null | undefined): string {
  if (!ts) return "—";
  const d = new Date(ts * 1000);
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function fmtAgo(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

export function fmtDuration(sec: number): string {
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${s.toString().padStart(2, "0")}s`;
}

export function fmtAction(a: Action | null | undefined): string {
  if (!a) return "—";
  switch (a.type) {
    case "stand":
      return "stand";
    case "walk":
      return `walk ${a.dir ?? "?"}`;
    case "run":
      return `run ${a.dir ?? "?"} ×${a.cells ?? "?"}`;
    case "push":
      return `push ${a.target_id ?? a.target ?? "?"} ${a.dir ?? ""}${a.cells && a.cells > 1 ? ` ×${a.cells}` : ""}`.trim();
    default:
      return a.type;
  }
}

/** A whisper's targets: `to_id`/`to` is one id, or a list in the waiting room's second whisper (decisions 138). */
export function commTargets(c: Comm): string[] {
  const t: unknown = c.to_id ?? c.to;
  return Array.isArray(t) ? t.map(String) : t != null && t !== "" ? [String(t)] : [];
}

export function commVerb(c: Comm): string {
  switch (c.type) {
    case "say":
      return "says";
    case "shout":
      return "shouts";
    case "whisper":
      return `whispers to ${commTargets(c).join(", ") || "?"}`;
    case "gesture":
      return gestureText(c);
    default:
      return c.type;
  }
}

export function gestureText(c: Comm): string {
  const kind = c.kind ?? "gesture";
  if (c.dir) return `${kind.replace(/_/g, " ")} ${c.dir}`;
  if (c.target) return `${kind.replace(/_/g, " ")} at ${c.target}`;
  return kind.replace(/_/g, " ");
}

export const STATUS_LABEL: Record<string, string> = {
  on_field: "on field",
  crossed: "passed",
  eliminated: "eliminated",
};

export const REASON_LABEL: Record<string, string> = {
  watcher: "caught by the Watcher",
  time_limit: "out of time",
  passed_line: "past the line",
  crossed: "crossed the finish",
  drop: "fell off",
  // bridge
  fell_rotten: "fell through a rotten board",
  fell_gap: "stepped into a gap",
  fell_knocked: "knocked off",
  fell_cut: "fell when the bridge was cut",
};

export function fmtMoney(amount: number, currency: string): string {
  return `${currency}${amount.toLocaleString("en-US")}`;
}
