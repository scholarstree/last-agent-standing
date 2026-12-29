"use client";

import { Avatar, MakerTag } from "@/components/avatar";
import { ChevronDown, Hand, MessageSquare, Volume2, VolumeX } from "lucide-react";
import { ProfileIcon } from "@/components/bits";
import { commTargets, commVerb, fmtAction } from "@/lib/format";
import type { PlayerInfo, PlayerState, PlayerTurn } from "@/lib/types";
import { cn } from "@/lib/utils";

const COMM_ICON = { say: MessageSquare, shout: Volume2, whisper: VolumeX, gesture: Hand } as const;

/** One player in one line: who, status, what they did and said this turn. Click to expand into the full card. */
export function PlayerRow({
  info,
  colorIndex,
  state,
  pt,
  open,
  onToggle,
}: {
  info: PlayerInfo;
  colorIndex: number;
  state: PlayerState | null;
  pt: PlayerTurn | null;
  open: boolean;
  onToggle: () => void;
}) {
  const status = state?.status ?? "on_field";
  const v = pt?.verdict;
  const c = v?.comm && v.comm.type !== "none" ? v.comm : null;
  const Icon = c ? (COMM_ICON[c.type as keyof typeof COMM_ICON] ?? MessageSquare) : null;
  const overruled = v && JSON.stringify(v.submittedAction ?? null) !== JSON.stringify(v.action ?? null);
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className={cn(
        "flex w-full min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-2 text-left hover:bg-muted/50 sm:flex-nowrap",
        status !== "on_field" && !pt && "opacity-55",
      )}
    >
      <span className={cn("flex min-w-0 items-center gap-2 sm:shrink-0", info.maker ? "sm:w-72" : "sm:w-52")}>
        <Avatar id={info.id} index={colorIndex} size={28} dim={status === "eliminated"} />
        <span className="font-mono text-[11px] font-semibold tabular-nums">{info.id}</span>
        <span className="min-w-0 truncate text-[13px] font-medium">{info.name ?? `Player ${info.id}`}</span>
        <MakerTag maker={info.maker} short />
        {info.profile !== "full" || !info.maker ? <ProfileIcon profile={info.profile} className="size-3.5 shrink-0 text-muted-foreground" /> : null}
        {status !== "on_field" && (
          <span className={cn("shrink-0 text-[11px]", status === "crossed" ? "text-go" : "text-stop")}>{status === "crossed" ? "passed" : "out"}</span>
        )}
      </span>
      <span className="w-24 shrink-0 font-mono text-[11.5px] text-muted-foreground max-sm:order-2 max-sm:ml-auto max-sm:w-auto">
        {v ? fmtAction(v.action) : pt ? (pt.now ? "deciding…" : "waiting…") : "—"}
        {overruled && <span className="text-destructive" title="The Referee changed the action"> *</span>}
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px] max-sm:order-4 max-sm:basis-full">
        {c && Icon && <Icon className="size-3.5 shrink-0 text-muted-foreground" />}
        {c ? (
          <span className="min-w-0 truncate">
            <span className="text-muted-foreground">{c.type === "gesture" ? commVerb(c) : c.type === "whisper" ? `→ ${commTargets(c).join(", ") || "?"} ` : ""}</span>
            {c.text && c.type !== "gesture" && <>“{c.text}”</>}
          </span>
        ) : v?.feel ? (
          <span className="min-w-0 truncate text-muted-foreground italic">{v.feel}</span>
        ) : (
          <span className="text-muted-foreground/60">—</span>
        )}
      </span>
      <ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform max-sm:order-3", open && "rotate-180")} />
    </button>
  );
}
