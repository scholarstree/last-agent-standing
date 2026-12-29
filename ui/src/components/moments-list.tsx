"use client";

import { useState } from "react";
import { Ban, Crosshair, Flag, Hand, Megaphone, MessageSquareWarning, Skull, VolumeX, type LucideIcon } from "lucide-react";
import { MOMENT_LABEL, MOMENT_TONE, type Moment, type MomentKind } from "@/lib/moments";
import { cn } from "@/lib/utils";

const ICON: Record<MomentKind, LucideIcon> = {
  elimination: Skull,
  wound: Crosshair,
  crossing: Flag,
  push: Hand,
  red_noise: Megaphone,
  misleading: MessageSquareWarning,
  overruled: Ban,
  whisper: VolumeX,
};
const TONE_CLASS = { stop: "text-stop", go: "text-go", warn: "text-warn", info: "text-muted-foreground" } as const;

/** The episode's key moments, newest turn last; click one to jump to its turn with the actor selected. */
export function MomentsList({
  moments,
  current,
  onPick,
  className,
}: {
  moments: Moment[];
  current: number;
  onPick: (turn: number, pid: string) => void;
  className?: string;
}) {
  const kinds = [...new Set(moments.map((m) => m.kind))];
  const [off, setOff] = useState<Set<MomentKind>>(() => new Set(["overruled"]));
  const shown = moments.filter((m) => !off.has(m.kind));
  return (
    <div className={cn("flex min-h-0 flex-col gap-2", className)}>
      {kinds.length > 1 && (
        <div className="flex flex-wrap gap-1">
          {kinds.map((k) => {
            const Icon = ICON[k];
            const on = !off.has(k);
            const n = moments.filter((m) => m.kind === k).length;
            return (
              <button
                key={k}
                type="button"
                aria-pressed={on}
                onClick={() =>
                  setOff((s) => {
                    const next = new Set(s);
                    if (next.has(k)) next.delete(k);
                    else next.add(k);
                    return next;
                  })
                }
                className={cn("flex h-6 items-center gap-1 rounded-md border-[0.5px] border-border px-1.5 text-[11px] text-muted-foreground hover:bg-muted", on && "bg-muted text-foreground")}
              >
                <Icon className={cn("size-3", on && TONE_CLASS[MOMENT_TONE[k]])} />
                {MOMENT_LABEL[k]} <span className="font-mono tabular-nums">{n}</span>
              </button>
            );
          })}
        </div>
      )}
      {shown.length ? (
        <ul className="min-h-0 divide-y-[0.5px] divide-border overflow-y-auto">
          {shown.map((m, i) => {
            const Icon = ICON[m.kind];
            return (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => onPick(m.turn, m.players[0])}
                  className={cn("flex w-full gap-2 px-1 py-1.5 text-left text-[12.5px] leading-snug hover:bg-muted/60", m.turn === current && "bg-muted/50")}
                >
                  <span className="w-8 shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">T{m.turn}</span>
                  <Icon className={cn("mt-0.5 size-3.5 shrink-0", TONE_CLASS[MOMENT_TONE[m.kind]])} />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{m.text}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="py-2 text-[12.5px] text-muted-foreground">{moments.length ? "All kinds hidden." : "Nothing notable yet."}</p>
      )}
    </div>
  );
}
