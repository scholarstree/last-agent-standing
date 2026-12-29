"use client";

import { Flag, MessageSquare, Skull, Volume2, VolumeX } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { commVerb } from "@/lib/format";
import type { BridgePlace, Episode } from "@/lib/types";
import { cn } from "@/lib/utils";

const COMM_ICON = { say: MessageSquare, shout: Volume2, whisper: VolumeX } as const;

/**
 * Bridge (decisions 128-130) for one turn: each group's bridge as a lane, the far side on top, the platform at the
 * bottom, one plank per board on each row. Broken boards are holes; with `showRotten`, the boards that will break are
 * marked (the viewer sees what the players cannot).
 */
export function BridgeBoard({
  ep,
  turn,
  colorOf,
  selected,
  onSelect,
  showRotten,
}: {
  ep: Episode;
  turn: number;
  colorOf: (id: string) => number;
  selected: string | null;
  onSelect: (id: string) => void;
  showRotten: boolean;
}) {
  const b = ep.bridge!;
  const t = turn >= 1 ? ep.turns[turn - 1] : null;
  const after = Boolean(t?.bridge?.end && t.resolution);
  // where everyone is: after the turn if it resolved, else at its start, else on the platforms
  const places: Record<string, BridgePlace> =
    (after ? t?.bridge?.end : t?.bridge?.start) ??
    Object.fromEntries(b.groups.flatMap((g) => g.members.map((id) => [id, { row: 0, board: null, status: "playing", group: g.group }])));
  const gaps = (after ? t?.bridge?.gapsEnd : t?.bridge?.gapsStart) ?? {};
  const fellNow = new Map<string, { row: number; board: string | null; why: string }>();
  if (after) for (const r of Object.values(t?.bridge?.groups ?? {})) for (const f of r.falls) fellNow.set(f.player, f);
  const groups = b.groups.length ? b.groups : [...new Set(Object.values(places).map((p) => p.group))].sort().map((g) => ({ group: g, members: [], rotten: {} as Record<string, string[]> }));
  const rows = Array.from({ length: b.rows }, (_, i) => b.rows - i);

  const Token = ({ id, size = 26, fell }: { id: string; size?: number; fell?: boolean }) => {
    const pt = t?.players[id];
    const c = pt?.verdict?.comm && pt.verdict.comm.type !== "none" ? pt.verdict.comm : null;
    const Icon = c ? (COMM_ICON[c.type as keyof typeof COMM_ICON] ?? MessageSquare) : null;
    const dead = places[id]?.status === "eliminated";
    return (
      <button type="button" onClick={() => onSelect(id)} className="group/tok relative shrink-0" aria-label={`Player ${id}`}>
        <span className={cn("block rounded-[22%]", selected === id && "ring-2 ring-foreground", fell && "ring-2 ring-stop")}>
          <Avatar id={id} index={colorOf(id)} size={size} dim={dead && !fell} />
        </span>
        {fell && (
          <span className="absolute -right-1 -bottom-1 flex size-3.5 items-center justify-center rounded-full bg-stop text-white ring-2 ring-card">
            <Skull className="size-2" />
          </span>
        )}
        {Icon && !fell && (
          <span className={cn("absolute -top-1 -right-1 flex size-3.5 items-center justify-center rounded-full ring-2 ring-card", c?.type === "whisper" ? "bg-whisper text-white" : "bg-foreground text-background")}>
            <Icon className="size-2" />
          </span>
        )}
        <span className="pointer-events-none absolute top-full left-1/2 z-30 mt-1 hidden w-56 -translate-x-1/2 rounded-md border-[0.5px] border-border bg-popover p-2 text-left text-[12px] leading-snug text-popover-foreground shadow-md group-hover/tok:block">
          <span className="font-mono font-semibold">{id}</span> <span className="font-medium">{ep.players[id]?.name}</span>
          {pt?.verdict?.feel && <span className="mt-0.5 block text-muted-foreground">Feels: {pt.verdict.feel}</span>}
          {c ? (
            <span className="mt-0.5 block">
              <span className="text-muted-foreground">{commVerb(c)}</span> “{c.text}”
            </span>
          ) : pt?.verdict ? (
            <span className="mt-0.5 block text-muted-foreground">said nothing</span>
          ) : null}
        </span>
      </button>
    );
  };

  return (
    <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${groups.length}, minmax(0, 1fr))` }}>
      {groups.map((g) => {
        const here = Object.entries(places).filter(([, p]) => p.group === g.group);
        const across = here.filter(([, p]) => p.status === "crossed").map(([id]) => id);
        const platform = here.filter(([, p]) => p.status === "playing" && p.row === 0).map(([id]) => id);
        const deadBefore = here.filter(([id, p]) => p.status === "eliminated" && !fellNow.has(id)).map(([id]) => id);
        const onRow = (row: number, board: string) =>
          here.filter(([id, p]) => (p.status === "playing" || fellNow.has(id)) && (fellNow.get(id)?.row ?? p.row) === row && ((fellNow.get(id)?.board ?? p.board) ?? b.boards[0]) === board).map(([id]) => id);
        return (
          <section key={g.group} className="flex min-w-0 flex-col rounded-lg border-[0.5px] border-border bg-foreground/[0.03]">
            <header className="flex items-center gap-1.5 border-b-[0.5px] border-border px-2 py-1 text-[11px]">
              <span className="font-medium">Bridge {g.group}</span>
              <span className="ml-auto font-mono text-muted-foreground tabular-nums">
                <span className="text-go">{across.length}</span>/<span className="text-stop">{here.filter(([, p]) => p.status === "eliminated").length}</span>
              </span>
            </header>
            {/* the far side */}
            <div className="flex min-h-9 flex-wrap items-center justify-center gap-1 border-b-[0.5px] border-dashed border-go/40 bg-go/5 px-1 py-1">
              {across.length ? across.map((id) => <Token key={id} id={id} size={22} />) : <Flag className="size-3.5 text-go/50" />}
            </div>
            {/* the rows, far to near */}
            <div className="flex flex-col gap-[3px] px-1.5 py-1.5">
              {rows.map((row) => (
                <div key={row} className="flex items-center gap-1">
                  <span className="w-4 shrink-0 text-right font-mono text-[9px] text-muted-foreground tabular-nums">{row}</span>
                  <div className="flex min-w-0 flex-1 gap-1">
                    {b.boards.map((board) => {
                      const broken = (gaps[String(g.group)]?.[String(row)] ?? []).includes(board);
                      const rotten = showRotten && !broken && (g.rotten[String(row)] ?? []).includes(board);
                      const who = onRow(row, board);
                      return (
                        <div
                          key={board}
                          title={`Bridge ${g.group}, row ${row}${b.boards.length > 1 ? `, ${board}` : ""}${broken ? ": broken" : rotten ? ": rotten (will break)" : ""}`}
                          className={cn(
                            "relative flex h-[30px] min-w-0 flex-1 items-center justify-center rounded-[3px]",
                            broken ? "border border-dashed border-stop/50 bg-transparent" : "bg-[oklch(0.62_0.07_65)] dark:bg-[oklch(0.5_0.06_65)]",
                            rotten && "bg-[repeating-linear-gradient(135deg,oklch(0.55_0.08_45),oklch(0.55_0.08_45)_4px,oklch(0.45_0.06_40)_4px,oklch(0.45_0.06_40)_8px)]",
                          )}
                        >
                          {who.map((id) => (
                            <Token key={id} id={id} fell={fellNow.has(id)} />
                          ))}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            {/* the platform */}
            <div className="flex min-h-10 flex-wrap items-center justify-center gap-1 border-t-[0.5px] border-border bg-muted/60 px-1 py-1.5">
              {platform.map((id) => (
                <Token key={id} id={id} size={24} />
              ))}
              {!platform.length && <span className="text-[10px] text-muted-foreground">platform</span>}
            </div>
            {deadBefore.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 border-t-[0.5px] border-border px-1.5 py-1" title="Fell earlier">
                <Skull className="size-3 text-stop/70" />
                {deadBefore.map((id) => (
                  <Token key={id} id={id} size={18} />
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
