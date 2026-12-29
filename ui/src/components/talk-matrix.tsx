"use client";

import { useMemo, useState } from "react";
import { Pid } from "@/components/bits";
import { commTargets } from "@/lib/format";
import type { Episode } from "@/lib/types";
import { cn } from "@/lib/utils";

type Mode = "heard" | "whisper" | "push" | "named";
const MODE_LABEL: Record<Mode, string> = { heard: "Heard", whisper: "Whispers", push: "Pushes", named: "Named" };
const MODE_HELP: Record<Mode, string> = {
  heard: "How often the column player heard or saw the row player's speech or gestures",
  whisper: "Whispers from the row player to the column player",
  push: "Pushes by the row player on the column player",
  named: "How often the row player named the column player (id or first name) out loud",
};
const SPEECH = new Set(["say", "shout", "whisper", "whisper_other", "gesture"]);

/** Who talks to whom over the whole episode: rows = actor, columns = the other player. */
export function TalkMatrix({ ep, version, colorOf }: { ep: Episode; version: number; colorOf: (id: string) => number }) {
  const [mode, setMode] = useState<Mode>("heard");
  const ids = ep.playerIds;
  const m = useMemo(() => {
    const grid: Record<Mode, Record<string, Record<string, number>>> = { heard: {}, whisper: {}, push: {}, named: {} };
    const add = (k: Mode, a: string, b: string) => {
      if (a === b) return;
      const row = (grid[k][a] ??= {});
      row[b] = (row[b] ?? 0) + 1;
    };
    const names = ids.map((id) => [id, ep.players[id]?.name?.split(/\s+/)[0] ?? null] as const);
    for (const t of ep.turns) {
      if (!t) continue;
      for (const [lid, pt] of Object.entries(t.players)) {
        for (const e of pt.perceived ?? []) if (e.speaker && SPEECH.has(e.kind)) add("heard", String(e.speaker), lid);
        const v = pt.verdict;
        if (!v) continue;
        if (v.comm?.type === "whisper") for (const to of commTargets(v.comm)) add("whisper", lid, to);
        const text = v.comm && v.comm.type !== "gesture" ? (v.comm.text ?? "") : "";
        if (text) for (const [id, fn] of names) if (new RegExp(String.raw`\b${id}\b`).test(text) || (fn && new RegExp(String.raw`\b${fn}\b`, "i").test(text))) add("named", lid, id);
      }
      for (const p of t.resolution?.pushes ?? []) add("push", p.pusher, p.target);
    }
    return grid;
  }, [ep, version, ids]); // eslint-disable-line react-hooks/exhaustive-deps
  const g = m[mode];
  const max = Math.max(1, ...ids.flatMap((a) => ids.map((b) => g[a]?.[b] ?? 0)));
  const total = ids.reduce((s, a) => s + ids.reduce((t, b) => t + (g[a]?.[b] ?? 0), 0), 0);

  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">Who talks to whom</h3>
        <div role="group" aria-label="What to count" className="flex rounded-md border-[0.5px] border-border p-0.5 text-xs">
          {(Object.keys(MODE_LABEL) as Mode[]).map((k) => (
            <button key={k} type="button" aria-pressed={mode === k} onClick={() => setMode(k)} className={cn("h-6 rounded px-2 text-muted-foreground hover:text-foreground", mode === k && "bg-muted text-foreground")}>
              {MODE_LABEL[k]}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground">{MODE_HELP[mode]} · rows act, columns receive</span>
      </div>
      {total === 0 ? (
        <p className="rounded-lg border-[0.5px] border-border bg-card px-3 py-3 text-[13px] text-muted-foreground">None in this episode.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border-[0.5px] border-border bg-card">
          <table className="sticky-first text-[11px]">
            <thead>
              <tr>
                <th className="px-2 py-1.5 text-left font-normal text-muted-foreground">from ↓ to →</th>
                {ids.map((b) => (
                  <th key={b} className="px-0.5 py-1.5 font-mono font-medium" style={{ color: `color-mix(in oklab, var(--foreground) 80%, transparent)` }}>
                    {b}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ids.map((a) => (
                <tr key={a} className="border-t-[0.5px] border-border">
                  <td className="px-2 py-1">
                    <Pid id={a} index={colorOf(a)} />
                  </td>
                  {ids.map((b) => {
                    const n = g[a]?.[b] ?? 0;
                    return (
                      <td key={b} className="p-0.5 text-center">
                        <span
                          title={a === b ? "" : `${a} → ${b}: ${n}`}
                          className={cn("flex size-7 items-center justify-center rounded font-mono tabular-nums", a === b && "bg-foreground/[0.03]", n === 0 && "text-muted-foreground/40")}
                          style={n ? { background: `color-mix(in oklab, oklch(0.6 0.16 255) ${Math.round(14 + (n / max) * 76)}%, transparent)`, color: n / max > 0.55 ? "white" : undefined } : undefined}
                        >
                          {a === b ? "" : n || "·"}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
