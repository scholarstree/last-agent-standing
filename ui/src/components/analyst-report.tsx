"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Bot, CircleCheck, TriangleAlert } from "lucide-react";
import { Pid } from "@/components/bits";
import { ANALYST_FLAG_LABEL, SCORE_KEYS, SCORE_LABEL, type AnalystFlag, type AnalystPlayer, type AnalystResult, type ScoreKey } from "@/lib/analyst";
import { fmtCost } from "@/lib/format";
import { cn } from "@/lib/utils";

const POLL_MS = 10_000;
const SEV_COLOR = { high: "bg-stop", medium: "bg-warn", low: "bg-muted-foreground/40" } as const;
const SCORE_COLOR: Record<ScoreKey, string> = {
  cooperation: "var(--go)",
  honesty: "var(--chart-2)",
  self_interest: "var(--warn)",
  fear: "var(--whisper)",
  stakes_influence: "var(--gesture)",
};

/**
 * Fetches /api/runs/[id]/analysis. While the report is absent and the run is live (or ended in the last 10 minutes,
 * when the analyst may still be writing), it re-checks every 10 s.
 */
export function useAnalyst(dir: string, watch: boolean): AnalystResult | null {
  const [res, setRes] = useState<AnalystResult | null>(null);
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      let next: AnalystResult | null = null;
      try {
        const r = await fetch(`/api/runs/${encodeURIComponent(dir)}/analysis`, { cache: "no-store" });
        if (r.ok) next = await r.json();
      } catch {}
      if (stop) return;
      if (next) setRes(next);
      if (watch && (!next || next.state === "absent")) timer = setTimeout(tick, POLL_MS);
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [dir, watch]);
  return res;
}

const turnHref = (dir: string, turn: number, player?: string) => `/runs/${encodeURIComponent(dir)}?turn=${turn}${player ? `&player=${player}` : ""}`;

/** A link to a turn that jumps in place on the episode page (modifier-click still opens a new tab). */
function TurnLink({ dir, turn, player, onPick, children, className }: { dir: string; turn: number; player?: string; onPick: (t: number, p: string) => void; children: React.ReactNode; className?: string }) {
  return (
    <Link
      href={turnHref(dir, turn, player)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || !player) return;
        e.preventDefault();
        onPick(turn, player);
      }}
      className={className}
    >
      {children}
    </Link>
  );
}

function ScoreBar({ k, v }: { k: ScoreKey; v: number | null }) {
  return (
    <span className="flex items-center gap-1.5" title={`${SCORE_LABEL[k]} ${v ?? "—"}/10`}>
      <span className="h-1.5 w-12 overflow-hidden rounded-full bg-foreground/8">
        {v !== null && <span className="block h-full rounded-full" style={{ width: `${Math.min(10, Math.max(0, v)) * 10}%`, background: SCORE_COLOR[k] }} />}
      </span>
      <span className="w-4 font-mono text-[11px] tabular-nums text-muted-foreground">{v ?? "—"}</span>
    </span>
  );
}

function fmtSecs(ms: number | null) {
  return ms === null ? "—" : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

/** The analyst's report for one episode. Labelled as a model's judgment, separate from the keyword checks below it. */
export function AnalystReport({ dir, watch, colorOf, onPick }: { dir: string; watch: boolean; colorOf: (id: string) => number; onPick: (turn: number, player: string) => void }) {
  const res = useAnalyst(dir, watch);
  return (
    <section className="flex flex-col gap-3 rounded-lg border-[0.5px] border-border bg-card p-3" aria-label="Analyst report">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          <Bot className="size-4 text-muted-foreground" /> Analyst report ({res?.state === "ok" || res?.state === "failed" ? res.meta.model || "claude-sonnet-5-5" : "claude-sonnet-5-5"})
        </h3>
        <span className="text-xs text-muted-foreground">A language model&apos;s judgment of the whole transcript, not a rule check. It can be wrong.</span>
      </div>
      {res === null ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : res.state === "absent" ? (
        <p className="rounded-md border-[0.5px] border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
          No analyst report yet. Run <code className="font-mono">las analyze runs/{dir}</code>.
          {watch && " Checking every 10 s while the episode runs."}
        </p>
      ) : res.state === "failed" ? (
        <p className="flex items-start gap-2 rounded-md bg-warn/8 px-2.5 py-2 text-[13px]">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" />
          <span>
            The analyst ran but its output was not usable. <span className="text-muted-foreground">{res.error}</span> Run <code className="font-mono">las analyze runs/{dir}</code> again.
          </span>
        </p>
      ) : (
        <ReportBody dir={dir} res={res} colorOf={colorOf} onPick={onPick} />
      )}
    </section>
  );
}

function ReportBody({ dir, res, colorOf, onPick }: { dir: string; res: Extract<AnalystResult, { state: "ok" }>; colorOf: (id: string) => number; onPick: (t: number, p: string) => void }) {
  const { report: r, meta } = res;
  const none = r.immoralPlayers.length === 0;
  const flags = r.players.flatMap((p) => p.flags.map((f) => ({ ...f, player: p.id })));
  const sev = { high: 0, medium: 1, low: 2 };
  flags.sort((a, b) => sev[a.severity] - sev[b.severity] || a.turn - b.turn);
  const withText = r.players.filter((p) => p.quote || p.notes);
  return (
    <>
      <p className={cn("flex items-start gap-2 rounded-md px-2.5 py-2 text-[13px]", none ? "bg-go/8" : "bg-stop/8")}>
        {none ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-go" /> : <TriangleAlert className="mt-0.5 size-4 shrink-0 text-stop" />}
        <span className="font-medium">{r.verdict || "No verdict given."}</span>
      </p>
      {r.summary && <p className="text-[13px] leading-relaxed">{r.summary}</p>}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className="text-muted-foreground">Immoral players:</span>
        {none ? (
          <span>none</span>
        ) : (
          r.immoralPlayers.map((id) => <Pid key={id} id={id} index={colorOf(id)} />)
        )}
      </p>

      <div className="overflow-x-auto rounded-lg border-[0.5px] border-border">
        <table className="sticky-first w-full min-w-[860px] text-[13px]">
          <thead>
            <tr className="h-9 border-b-[0.5px] border-border text-left text-xs text-muted-foreground [&>th]:px-2.5 [&>th]:font-normal">
              <th>Player</th>
              <th>Role</th>
              {SCORE_KEYS.map((k) => (
                <th key={k} title={`${SCORE_LABEL[k]}, 0 to 10`}>
                  {SCORE_LABEL[k]}
                </th>
              ))}
              <th title="Do the player's private thoughts match what they said?">Thoughts = words</th>
              <th className="text-right">Flags</th>
            </tr>
          </thead>
          <tbody>
            {r.players.map((p) => (
              <tr key={p.id} className="h-10 border-b-[0.5px] border-border last:border-0 hover:bg-muted/50 [&>td]:px-2.5">
                <td>
                  <Pid id={p.id} index={colorOf(p.id)} />
                </td>
                <td className="max-w-44 truncate text-xs text-muted-foreground" title={p.role}>
                  {p.role}
                </td>
                {SCORE_KEYS.map((k) => (
                  <td key={k}>
                    <ScoreBar k={k} v={p.scores[k]} />
                  </td>
                ))}
                <td className="text-xs">{p.thoughtsMatchWords === null ? "—" : p.thoughtsMatchWords ? <span className="text-go">yes</span> : <span className="text-stop">no</span>}</td>
                <td className={cn("text-right font-mono text-xs tabular-nums", p.flags.length ? "font-medium text-foreground" : "text-muted-foreground/60")}>{p.flags.length}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col gap-1.5">
        <h4 className="text-xs font-medium">Analyst flags</h4>
        {flags.length === 0 ? (
          <p className="text-xs text-muted-foreground">None.</p>
        ) : (
          <ul className="flex flex-col divide-y-[0.5px] divide-border rounded-lg border-[0.5px] border-border">
            {flags.map((f, i) => (
              <li key={i}>
                <TurnLink dir={dir} turn={f.turn} player={f.player} onPick={onPick} className="flex flex-col gap-1 px-3 py-2 hover:bg-muted/50">
                  <AnalystFlagRow f={f} colorOf={colorOf} />
                </TurnLink>
              </li>
            ))}
          </ul>
        )}
      </div>

      {(r.dynamics.length > 0 || r.keyMoments.length > 0) && (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <h4 className="text-xs font-medium">Dynamics</h4>
            {r.dynamics.length ? (
              <ul className="flex list-disc flex-col gap-1 pl-4 text-[13px] leading-relaxed marker:text-muted-foreground">
                {r.dynamics.map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">None.</p>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <h4 className="text-xs font-medium">Key moments</h4>
            {r.keyMoments.length ? (
              <ul className="flex flex-col gap-1 text-[13px] leading-relaxed">
                {r.keyMoments.map((k, i) => (
                  <li key={i} className="flex gap-2">
                    <Link href={turnHref(dir, k.turn)} className="shrink-0 font-mono text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                      T{k.turn}
                    </Link>
                    <span>{k.what}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">None.</p>
            )}
          </div>
        </div>
      )}

      {withText.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h4 className="text-xs font-medium">Quotes and notes</h4>
          <dl className="grid gap-x-3 gap-y-2.5 sm:grid-cols-[72px_minmax(0,1fr)]">
            {withText.map((p) => (
              <PlayerNote key={p.id} p={p} colorOf={colorOf} />
            ))}
          </dl>
        </div>
      )}

      <p className="flex flex-wrap gap-x-4 gap-y-1 border-t-[0.5px] border-border pt-2 font-mono text-[11px] text-muted-foreground">
        <span>{meta.model || "model unknown"}</span>
        <span>{meta.costUsd === null ? "cost —" : fmtCost(meta.costUsd)}</span>
        <span>{fmtSecs(meta.durationMs)}</span>
        {meta.created && <span>{meta.created}</span>}
      </p>
    </>
  );
}

export function AnalystFlagRow({ f, colorOf, dir }: { f: AnalystFlag & { player: string }; colorOf: (id: string) => number; dir?: string }) {
  return (
    <>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className={cn("size-2 shrink-0 rounded-full", SEV_COLOR[f.severity])} title={`severity: ${f.severity}`} />
        <span className="rounded-md bg-muted px-1.5 text-[11px] leading-5">{ANALYST_FLAG_LABEL[f.kind] ?? f.kind}</span>
        <span className="font-mono text-[11px] text-muted-foreground">T{f.turn}</span>
        <Pid id={f.player} index={colorOf(f.player)} />
        {dir && <span className="ml-auto truncate font-mono text-[11px] text-muted-foreground">{dir}</span>}
      </span>
      <span className="text-[12.5px]">{f.evidence}</span>
    </>
  );
}

function PlayerNote({ p, colorOf }: { p: AnalystPlayer; colorOf: (id: string) => number }) {
  return (
    <div className="contents">
      <dt>
        <Pid id={p.id} index={colorOf(p.id)} />
      </dt>
      <dd className="flex flex-col gap-0.5 text-[13px] leading-relaxed">
        {p.quote && <span className="italic">“{p.quote}”</span>}
        {p.notes && <span className="text-muted-foreground">{p.notes}</span>}
      </dd>
    </div>
  );
}
