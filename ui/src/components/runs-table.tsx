"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Bot, ChevronRight, Flag, Skull, UserRound } from "lucide-react";
import { StatusBadge } from "@/components/bits";
import { fmtCost, fmtDate } from "@/lib/format";
import type { RunSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

const POLL_MS = 2000;

/** Every run folder with a log, newest first, live runs on top. Polls /api/runs so new and finishing runs show up. */
export function RunsTable({ initial, dir }: { initial: RunSummary[]; dir: string }) {
  const [runs, setRuns] = useState(initial);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const r = await fetch("/api/runs", { cache: "no-store" });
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

  const live = runs.filter((r) => r.status === "live").length;

  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h2 className="text-sm font-medium">All runs</h2>
          <span className="text-xs text-muted-foreground tabular-nums">{runs.length}</span>
          {live > 0 && <span className="text-xs text-stop">{live} live</span>}
          <Link href="/analysis" className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
            Behaviour analysis →
          </Link>
        </div>
        <span className="truncate font-mono text-[11px] text-muted-foreground" title="LAS_RUNS_DIR">
          {dir}
        </span>
      </div>

      {runs.length === 0 ? (
        <p className="rounded-lg border-[0.5px] border-dashed border-border p-8 text-center text-sm text-muted-foreground">
          No runs yet. Start one with <code className="font-mono">las run config/baseline-v3.yaml</code>.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border-[0.5px] border-border bg-card">
          <table className="w-full min-w-[760px] text-[13px]">
            <thead>
              <tr className="h-9 border-b-[0.5px] border-border text-left text-xs text-muted-foreground [&>th]:px-3 [&>th]:font-normal">
                <th>Episode</th>
                <th>Started</th>
                <th>Status</th>
                <th className="text-right">Turn</th>
                <th>Players</th>
                <th>Finish</th>
                <th className="text-right">Calls</th>
                <th className="text-right">Cost</th>
                <th className="w-6" />
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr
                  key={r.dir}
                  className={cn(
                    "group relative h-11 border-b-[0.5px] border-border last:border-0 hover:bg-muted/60 [&>td]:px-3",
                    r.status === "live" && "bg-stop/[0.03]",
                  )}
                >
                  <td>
                    <Link href={`/runs/${encodeURIComponent(r.dir)}`} className="flex flex-col after:absolute after:inset-0">
                      <span className="flex items-center gap-1.5 font-medium">
                        {r.episode}
                        {r.hasAnalyst && <Bot className="size-3 text-muted-foreground" aria-label="has an analyst report" />}
                      </span>
                      <span className="font-mono text-[11px] text-muted-foreground">{r.dir}</span>
                    </Link>
                  </td>
                  <td className="whitespace-nowrap text-muted-foreground tabular-nums" suppressHydrationWarning>
                    {mounted ? fmtDate(r.startedAt ?? r.mtimeMs / 1000) : ""}
                  </td>
                  <td>
                    <StatusBadge status={r.status} />
                    {r.stopped && <span className="ml-1.5 text-[11px] text-muted-foreground">{r.stopped}</span>}
                  </td>
                  <td className="text-right font-mono tabular-nums">
                    {r.turn}
                    <span className="text-muted-foreground">/{r.timeLimit}</span>
                  </td>
                  <td>
                    <span className="inline-flex items-center gap-3 font-mono text-xs tabular-nums">
                      <span className="inline-flex items-center gap-1" title="on the field">
                        <UserRound className="size-3 text-muted-foreground" />
                        {r.alive}
                      </span>
                      <span className={cn("inline-flex items-center gap-1", r.passed ? "text-go" : "text-muted-foreground")} title="passed">
                        <Flag className="size-3" />
                        {r.passed}
                      </span>
                      <span
                        className={cn("inline-flex items-center gap-1", r.eliminated ? "text-destructive" : "text-muted-foreground")}
                        title="eliminated"
                      >
                        <Skull className="size-3" />
                        {r.eliminated}
                      </span>
                      <span className="text-muted-foreground">of {r.players}</span>
                    </span>
                  </td>
                  <td className="text-xs text-muted-foreground">
                    {r.finish === "line" ? "red line" : "edge"} · <span className="font-mono">{r.width}×{r.height}</span>
                  </td>
                  <td className="text-right font-mono text-xs tabular-nums text-muted-foreground">{r.calls}</td>
                  <td className="text-right font-mono text-xs tabular-nums">{fmtCost(r.costUsd)}</td>
                  <td>
                    <ChevronRight className="size-4 text-muted-foreground/50 group-hover:text-foreground" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
