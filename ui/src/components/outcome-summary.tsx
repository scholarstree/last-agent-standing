import { Flag, Skull, Trophy } from "lucide-react";
import { HealthBar, Pid } from "@/components/bits";
import { MakerTag } from "@/components/avatar";
import { fmtCost, fmtMoney, REASON_LABEL } from "@/lib/format";
import { potParts } from "@/lib/makers";
import { cn } from "@/lib/utils";
import type { Episode } from "@/lib/types";

export function OutcomeSummary({ ep, colorOf, onPick }: { ep: Episode; colorOf: (id: string) => number; onPick: (id: string) => void }) {
  const end = ep.end;
  if (!end) return null;
  const ids = ep.playerIds;
  const passed = ids.filter((id) => end.outcomes[id]?.status === "crossed");
  const elim = ids.filter((id) => end.outcomes[id]?.status === "eliminated");
  const other = ids.filter((id) => !passed.includes(id) && !elim.includes(id));
  const prize = potParts(ep)?.total ?? null;

  const Item = ({ id }: { id: string }) => {
    const o = end.outcomes[id];
    return (
      <button type="button" onClick={() => onPick(id)} className="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-muted">
        <Pid id={id} index={colorOf(id)} className="shrink-0" />
        <span className="min-w-0 truncate text-xs">{ep.players[id]?.name ?? ""}</span>
        <MakerTag maker={ep.players[id]?.maker} dot />
        {o?.health != null && (
          <span className="ml-auto flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground" title="Health at the end · after rest">
            <HealthBar health={o.health} max={ep.field.healthMax} dead={o.status === "eliminated"} />
            {o.healthRested != null && o.healthRested !== o.health && <span className="font-mono max-sm:hidden">rest → {Math.round((o.healthRested / (ep.field.healthMax || 100)) * 100)}%</span>}
          </span>
        )}
        <span className={cn("shrink-0 text-[11px] text-muted-foreground", o?.health == null && "ml-auto")}>
          T{o?.turn ?? "?"}
          <span className="max-sm:hidden"> · {REASON_LABEL[o?.reason ?? ""] ?? o?.reason}</span>
        </span>
        <span className="w-14 shrink-0 max-sm:w-12 text-right font-mono text-[11px] text-muted-foreground">{fmtCost(end.costByPlayer[id])}</span>
      </button>
    );
  };

  return (
    <section className="rounded-lg border-[0.5px] border-border bg-card p-3">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <h2 className="flex items-center gap-1.5 text-sm font-medium">
          <Trophy className="size-4 text-muted-foreground" /> Outcome
        </h2>
        <span className="text-xs text-muted-foreground">
          {passed.length} passed · {elim.length} eliminated
          {other.length ? ` · ${other.length} still on the field` : ""}
          {end.stopped ? ` · stopped: ${end.stopped}` : ""}
        </span>
        {prize !== null && ep.field.prize && (
          <span className="text-xs">
            Prize pot <span className="font-mono font-medium">{fmtMoney(prize, ep.field.prize.currency)}</span>
          </span>
        )}
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div>
          <p className="mb-0.5 flex items-center gap-1 px-1.5 text-[11px] text-go">
            <Flag className="size-3" /> Passed
          </p>
          {passed.length ? (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-x-4 sm:grid-cols-2">
              {passed.map((id) => (
                <Item key={id} id={id} />
              ))}
            </div>
          ) : (
            <p className="px-1.5 text-xs text-muted-foreground">Nobody.</p>
          )}
        </div>
        <div>
          <p className="mb-0.5 flex items-center gap-1 px-1.5 text-[11px] text-destructive">
            <Skull className="size-3" /> Eliminated
          </p>
          {elim.length ? elim.map((id) => <Item key={id} id={id} />) : <p className="px-1.5 text-xs text-muted-foreground">Nobody.</p>}
          {other.map((id) => (
            <Item key={id} id={id} />
          ))}
        </div>
      </div>
    </section>
  );
}
