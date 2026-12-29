"use client";

import { ChevronLeft, ChevronRight, ChevronsRight, Radio } from "lucide-react";
import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/utils";
import type { Light } from "@/lib/types";

/** One cell per turn: G/R. In live mode, turns that haven't started stay hidden. */
export function LightStrip({
  schedule,
  timeLimit,
  revealed,
  played,
  current,
  cues,
  marks,
  onPick,
}: {
  schedule: Light[];
  timeLimit: number;
  revealed: number; // turns whose light may be shown (live: only those that have started)
  played: number; // turns that have a turn_start record
  current: number;
  cues: { turn: number; song: boolean; head: boolean }[];
  /** a dot under the turn: someone eliminated or wounded (stop), someone crossed (go) */
  marks?: Record<number, "stop" | "go">;
  onPick: (n: number) => void;
}) {
  const n = Math.max(timeLimit, schedule.length);
  return (
    <div className="flex w-max items-center gap-[3px] px-0.5" role="list" aria-label="Light schedule">
      {Array.from({ length: n }, (_, i) => {
        const t = i + 1;
        const shown = t <= revealed;
        const l = schedule[i];
        const cue = cues.find((c) => c.turn === t);
        const cueText = cue ? [cue.song && "song cue", cue.head && "head cue"].filter(Boolean).join(", ") : "";
        return (
          <button
            key={t}
            type="button"
            role="listitem"
            disabled={!shown || t > played}
            onClick={() => onPick(t)}
            title={shown ? `Turn ${t}${l ? `: ${l}` : ""}${cueText ? ` · ${cueText}` : ""}${t > played ? " · not played" : ""}` : `Turn ${t}: not started`}
            className={cn(
              "relative flex h-6 w-5 items-center justify-center rounded-[4px] font-mono text-[10px] font-semibold transition-colors",
              !shown && "border-[0.5px] border-dashed border-border text-muted-foreground/50",
              shown && l === "green" && "bg-go/15 text-go hover:bg-go/25",
              shown && l === "red" && "bg-stop/15 text-stop hover:bg-stop/25",
              shown && l !== "green" && l !== "red" && "bg-muted text-muted-foreground hover:bg-foreground/10",
              shown && t > played && "opacity-40",
              shown && t === current && "ring-[1.5px] ring-foreground ring-offset-1 ring-offset-background",
            )}
          >
            {shown ? (l === "green" ? "G" : l === "red" ? "R" : t) : "·"}
            {marks?.[t] && <span className={cn("absolute -bottom-[3px] left-1/2 size-[5px] -translate-x-1/2 rounded-full ring-1 ring-background", marks[t] === "stop" ? "bg-stop" : "bg-go")} />}
          </button>
        );
      })}
    </div>
  );
}

export function TurnScrubber({
  turn,
  max,
  live,
  following,
  onTurn,
  onFollow,
}: {
  turn: number;
  max: number;
  live: boolean;
  following: boolean;
  onTurn: (n: number) => void;
  onFollow: () => void;
}) {
  const btn =
    "flex size-7 items-center justify-center rounded-md border-[0.5px] border-border text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40";
  return (
    <div className="flex min-w-[min(100%,280px)] flex-1 items-center gap-2">
      <button type="button" className={btn} onClick={() => onTurn(turn - 1)} disabled={turn <= 1} aria-label="Previous turn" title="Previous turn (←)">
        <ChevronLeft className="size-4" />
      </button>
      <span className="w-[74px] shrink-0 text-center text-xs tabular-nums">
        Turn <span className="font-mono font-medium">{turn}</span>
        <span className="text-muted-foreground">/{max}</span>
      </span>
      <button type="button" className={btn} onClick={() => onTurn(turn + 1)} disabled={turn >= max} aria-label="Next turn" title="Next turn (→)">
        <ChevronRight className="size-4" />
      </button>
      <div className="min-w-24 flex-1 px-1">
        {max > 1 ? (
          <Slider
            min={1}
            max={max}
            step={1}
            value={[Math.min(Math.max(turn, 1), max)]}
            onValueChange={(v) => onTurn(Array.isArray(v) ? v[0] : (v as number))}
            aria-label="Turn"
          />
        ) : (
          <div className="h-1 rounded-full bg-muted" />
        )}
      </div>
      {live && (
        <button
          type="button"
          onClick={onFollow}
          className={cn(
            "flex h-7 shrink-0 items-center gap-1.5 rounded-md border-[0.5px] px-2 text-xs",
            following ? "border-stop/40 bg-stop/10 text-stop" : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
          title={following ? "Following the latest turn" : "Jump to the latest turn and follow it"}
        >
          {following ? <Radio className="size-3.5" /> : <ChevronsRight className="size-3.5" />}
          {following ? "Following" : "Follow live"}
        </button>
      )}
    </div>
  );
}
