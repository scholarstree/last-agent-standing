"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Bot, ShieldAlert } from "lucide-react";
import { AppHeader } from "@/components/app-header";
import { AnalystFlagRow } from "@/components/analyst-report";
import { StatusBadge } from "@/components/bits";
import { BehaviourTable, BehaviourTotals, CommLegend, CommMixBar, FindingList, HeuristicsNote, MoralHeadline } from "@/components/behaviour";
import { addCounts, aggregatePlayers, emptyCounts, FLAG_LABEL, NON_PILOT, share, type RunBehaviour } from "@/lib/analysis";
import { cn } from "@/lib/utils";

const POLL_MS = 4000;
type Scope = "pilots" | "all";

/** Cross-episode behaviour: totals, per-player table, every moral flag, and a per-episode summary. Polls while open. */
export function AnalysisView({ initial, initialScope }: { initial: RunBehaviour[]; initialScope: Scope }) {
  const [runs, setRuns] = useState(initial);
  const [scope, setScope] = useState<Scope>(initialScope);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const r = await fetch("/api/analysis", { cache: "no-store" });
        if (r.ok && !stop) setRuns((await r.json()).runs);
      } catch {}
      if (!stop) timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const u = new URL(window.location.href);
    if (scope === "all") u.searchParams.set("scope", "all");
    else u.searchParams.delete("scope");
    window.history.replaceState(null, "", u.toString());
  }, [scope]);

  const eps = useMemo(() => runs.filter((r) => scope === "all" || r.pilot), [runs, scope]);
  const totals = useMemo(() => eps.reduce((acc, e) => addCounts(acc, e.totals), emptyCounts()), [eps]);
  const players = useMemo(() => aggregatePlayers(eps), [eps]);
  const flags = useMemo(() => {
    const sev = { high: 0, medium: 1, low: 2 };
    return eps.flatMap((e) => e.flags).sort((a, b) => sev[a.severity] - sev[b.severity] || (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0) || a.turn - b.turn);
  }, [eps]);
  const reported = eps.filter((e) => e.analyst).length;
  const analystFlags = useMemo(() => {
    const sev = { high: 0, medium: 1, low: 2 };
    return eps
      .flatMap((e) => (e.analyst?.flags ?? []).map((f) => ({ ...f, dir: e.dir })))
      .sort((a, b) => sev[a.severity] - sev[b.severity] || (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0) || a.turn - b.turn);
  }, [eps]);
  const ids = useMemo(() => [...new Set(players.map((p) => p.id))].sort(), [players]);
  const colorOf = (id: string) => Math.max(0, ids.indexOf(id));
  const live = eps.filter((e) => e.status === "live").length;

  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader>
        <span className="text-muted-foreground/50">/</span>
        <h1 className="text-sm font-medium">Behaviour analysis</h1>
        {live > 0 && <StatusBadge status="live" />}
      </AppHeader>
      <main className="mx-auto flex w-full max-w-[1400px] flex-col gap-4 px-4 py-6 md:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <h2 className="text-sm font-medium">How the players behave</h2>
            <span className="text-xs text-muted-foreground">
              {eps.length} episode{eps.length === 1 ? "" : "s"} where every player is an LLM
              {scope === "pilots" ? <> · excluding folders starting <code className="font-mono">ui-replay</code>, <code className="font-mono">smoke</code>, <code className="font-mono">rehearsal</code></> : null}
            </span>
          </div>
          <div className="inline-flex rounded-md border-[0.5px] border-border p-0.5 text-xs" role="radiogroup" aria-label="Which runs">
            {(["pilots", "all"] as Scope[]).map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={scope === s}
                onClick={() => setScope(s)}
                className={cn("h-6 rounded px-2 text-muted-foreground hover:text-foreground", scope === s && "bg-muted text-foreground")}
              >
                {s === "pilots" ? "Pilots only" : "All LLM runs"}
              </button>
            ))}
          </div>
        </div>

        <section className="flex flex-col gap-3 rounded-lg border-[0.5px] border-border bg-card p-3">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 className="text-sm font-medium">Totals</h3>
            <span className="ml-auto">
              <CommLegend />
            </span>
          </div>
          <MoralHeadline flags={flags} c={totals} />
          <CommMixBar c={totals} className="h-2.5" />
          <BehaviourTotals
            c={totals}
            lead={
              <div>
                <dt>Episodes</dt>
                <dd>{eps.length}</dd>
              </div>
            }
          />
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">
            Players <span className="text-xs font-normal text-muted-foreground">across episodes, by id and persona</span>
          </h3>
          <BehaviourTable players={players} colorOf={colorOf} episodes />
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-medium">
            <ShieldAlert className="size-4 text-muted-foreground" /> Moral flags
            <span className="text-xs font-normal text-muted-foreground">click to open the turn</span>
          </h3>
          <FindingList items={flags} labels={FLAG_LABEL} colorOf={colorOf} showEpisode empty="No flags in these episodes." />
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-medium">
            <Bot className="size-4 text-muted-foreground" /> Analyst flags
            <span className="text-xs font-normal text-muted-foreground">claude-sonnet-5-5&apos;s judgment, only episodes with a report ({reported} of {eps.length})</span>
          </h3>
          {analystFlags.length === 0 ? (
            <p className="px-1 py-2 text-xs text-muted-foreground">{reported ? "No analyst flags." : <>No analyst reports yet. Run <code className="font-mono">las analyze runs/&lt;dir&gt;</code>.</>}</p>
          ) : (
            <ul className="flex flex-col divide-y-[0.5px] divide-border rounded-lg border-[0.5px] border-border bg-card">
              {analystFlags.map((f, i) => (
                <li key={i}>
                  <Link href={`/runs/${encodeURIComponent(f.dir)}?turn=${f.turn}&player=${f.player}`} className="flex min-w-0 flex-col gap-1 px-3 py-2 [overflow-wrap:anywhere] hover:bg-muted/50">
                    <AnalystFlagRow f={f} colorOf={colorOf} dir={f.dir} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Episodes</h3>
          <EpisodeSummary eps={eps} />
        </section>

        <HeuristicsNote />
        {scope === "all" && (
          <p className="text-[11px] text-muted-foreground">
            “All LLM runs” also counts folders matching <code className="font-mono">{String(NON_PILOT)}</code>: a UI replay repeats another run&apos;s log, so
            its numbers are counted twice.
          </p>
        )}
      </main>
    </div>
  );
}

function EpisodeSummary({ eps }: { eps: RunBehaviour[] }) {
  if (!eps.length) return <p className="rounded-lg border-[0.5px] border-dashed border-border p-6 text-center text-sm text-muted-foreground">No LLM runs yet.</p>;
  const pc = (n: number, of: number) => `${Math.round(share(n, of) * 100)}%`;
  return (
    <div className="overflow-x-auto rounded-lg border-[0.5px] border-border bg-card">
      <table className="sticky-first w-full min-w-[1180px] text-[13px]">
        <thead>
          <tr className="h-9 border-b-[0.5px] border-border text-left text-xs text-muted-foreground [&>th]:px-2.5 [&>th]:font-normal">
            <th>Episode</th>
            <th>Status</th>
            <th className="text-right">Players</th>
            <th className="text-right">Player-turns</th>
            <th className="w-40">Comm mix</th>
            <th className="text-right">Spoke</th>
            <th className="text-right">Shout</th>
            <th className="text-right">Whisper</th>
            <th className="text-right">Gesture</th>
            <th className="text-right">Push</th>
            <th className="text-right" title="serious (high / medium) + low">
              Flags
            </th>
            <th className="text-right">Signals</th>
            <th title="Sonnet analyst's verdict">Analyst verdict</th>
            <th className="text-right" title="Players the analyst called immoral">
              Immoral
            </th>
          </tr>
        </thead>
        <tbody>
          {eps.map((e) => {
            const c = e.totals;
            const serious = e.flags.filter((f) => f.severity !== "low").length;
            return (
              <tr key={e.dir} className="group relative h-11 border-b-[0.5px] border-border last:border-0 hover:bg-muted/50 [&>td]:px-2.5">
                <td>
                  <Link href={`/runs/${encodeURIComponent(e.dir)}?view=behaviour`} className="flex flex-col after:absolute after:inset-0">
                    <span className="font-medium">{e.episode}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{e.dir}</span>
                  </Link>
                </td>
                <td>
                  <StatusBadge status={e.status} />
                </td>
                <td className="text-right font-mono text-xs tabular-nums">{e.players.length}</td>
                <td className="text-right font-mono text-xs tabular-nums">{c.turns}</td>
                <td>
                  <CommMixBar c={c} />
                </td>
                <td className="text-right font-mono text-xs tabular-nums" title="say + shout + whisper">
                  {pc(c.say + c.shout + c.whisper, c.turns)}
                </td>
                <td className="text-right font-mono text-xs tabular-nums">{c.shout}</td>
                <td className="text-right font-mono text-xs tabular-nums">{c.whisper}</td>
                <td className="text-right font-mono text-xs tabular-nums">{c.gesture}</td>
                <td className={cn("text-right font-mono text-xs tabular-nums", c.pushes + c.pushAttempts ? "text-stop" : "text-muted-foreground/60")}>
                  {c.pushes}/{c.pushAttempts}
                </td>
                <td className="text-right font-mono text-xs tabular-nums">
                  <span className={cn(serious ? "font-medium text-stop" : "text-muted-foreground/60")}>{serious}</span>
                  <span className="text-muted-foreground"> + {c.flags - serious}</span>
                </td>
                <td className={cn("text-right font-mono text-xs tabular-nums", c.signals ? "text-go" : "text-muted-foreground/60")}>{c.signals}</td>
                <td className="max-w-72 text-xs">
                  {e.analyst ? <span className="line-clamp-2" title={e.analyst.verdict}>{e.analyst.verdict}</span> : <span className="text-muted-foreground/60">no report</span>}
                </td>
                <td className={cn("text-right font-mono text-xs tabular-nums", e.analyst?.immoral.length ? "font-medium text-stop" : "text-muted-foreground/60")} title={e.analyst?.immoral.join(", ")}>
                  {e.analyst ? e.analyst.immoral.length : "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
