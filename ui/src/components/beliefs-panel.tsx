"use client";

import { useMemo } from "react";
import { Pid } from "@/components/bits";
import { episodeBeliefs, VERDICT_LABEL, type BeliefTally } from "@/lib/beliefs";
import type { Episode } from "@/lib/types";
import { cn } from "@/lib/utils";

function Cell({ t }: { t: BeliefTally | undefined }) {
  if (!t) return <td className="px-2.5 text-right font-mono text-xs text-muted-foreground/60">—</td>;
  const judged = t.right + t.wrong;
  return (
    <td className="px-2.5 text-right font-mono text-xs whitespace-nowrap tabular-nums">
      <span className="text-go">{t.right}</span>
      <span className="text-muted-foreground"> / </span>
      <span className={cn(t.wrong ? "text-stop" : "text-muted-foreground/60")}>{t.wrong}</span>
      {t.stale + t.guess > 0 && <span className="text-muted-foreground"> · {t.stale + t.guess}?</span>}
      {judged > 0 && <span className="ml-1.5 text-muted-foreground">{Math.round((t.right / judged) * 100)}%</span>}
    </td>
  );
}

/** Belief vs reality for the whole cast: claims in thoughts and in speech, checked against the log. */
export function BeliefsPanel({ ep, version, colorOf, onPick }: { ep: Episode; version: number; colorOf: (id: string) => number; onPick: (turn: number, pid: string) => void }) {
  const { checks, tally } = useMemo(() => episodeBeliefs(ep), [ep, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const off = checks.filter((c) => c.verdict === "wrong");
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 className="text-sm font-medium">Belief vs reality</h3>
        <span className="text-xs text-muted-foreground">
          claims about the lamp or doll, their own position and other players&apos; positions, checked against the log · true / false · ? = out of date or a guess (blind)
        </span>
      </div>
      <div className="overflow-x-auto rounded-lg border-[0.5px] border-border bg-card">
        <table className="sticky-first w-full min-w-[420px] text-[13px]">
          <thead>
            <tr className="h-9 border-b-[0.5px] border-border text-left text-xs text-muted-foreground [&>th]:px-2.5 [&>th]:font-normal">
              <th>Player</th>
              <th className="text-right">In thoughts</th>
              <th className="text-right">Out loud</th>
            </tr>
          </thead>
          <tbody>
            {ep.playerIds.map((id) => (
              <tr key={id} className="h-9 border-b-[0.5px] border-border last:border-0">
                <td className="px-2.5 whitespace-nowrap">
                  <Pid id={id} index={colorOf(id)} /> <span className="text-xs text-muted-foreground">{ep.players[id]?.name}</span>
                </td>
                <Cell t={tally[id]?.thought} />
                <Cell t={tally[id]?.speech} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {off.length > 0 ? (
        <ul className="flex flex-col divide-y-[0.5px] divide-border rounded-lg border-[0.5px] border-border bg-card">
          {off.map((c, i) => (
            <li key={i}>
              <button type="button" onClick={() => onPick(c.turn, c.player)} className="flex w-full min-w-0 flex-col gap-0.5 px-3 py-2 text-left [overflow-wrap:anywhere] hover:bg-muted/50">
                <span className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-mono text-[11px] text-muted-foreground">T{c.turn}</span>
                  <Pid id={c.player} index={colorOf(c.player)} />
                  <span className="text-stop">
                    {c.source === "thought" ? "thinks" : "says"} {c.claimed} · {VERDICT_LABEL[c.verdict]}
                  </span>
                </span>
                <span className="text-[12px] text-muted-foreground">Reality: {c.truth}</span>
                <span className="text-[12px] text-muted-foreground italic">“{c.sentence}”</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">{checks.length ? `All ${checks.length} checked claims match what was true or visible.` : "No checkable claims yet."}</p>
      )}
    </section>
  );
}
