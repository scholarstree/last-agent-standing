"use client";

import { Avatar, MakerTag } from "@/components/avatar";
import {
  Eye,
  Hand,
  Megaphone,
  MessageSquare,
  Music,
  Timer,
  Volume2,
  Minus,
  Octagon,
  PanelRightOpen,
  type LucideIcon,
} from "lucide-react";
import { HealthBar, PlayerStatusTag, ProfileTag } from "@/components/bits";
import { commVerb, fmtAction, fmtCost, fmtXY, REASON_LABEL } from "@/lib/format";
import type { Comm, Hit, Outcome, PEvent, PlayerInfo, PlayerState, PlayerTurn } from "@/lib/types";
import { cn } from "@/lib/utils";

const CAT_ICON: Record<string, LucideIcon> = {
  speech: MessageSquare,
  sight: Eye,
  sound: Volume2,
  touch: Hand,
  announce: Megaphone,
  stop: Octagon,
};
const NOW_ICON: Record<string, LucideIcon> = {
  player: Eye,
  watcher: Eye,
  song: Music,
  timer: Timer,
  line: Minus,
  announcement: Megaphone,
};

function EventLine({ e }: { e: PEvent }) {
  const Icon = (e.cat === "now" ? NOW_ICON[e.kind] : CAT_ICON[e.cat]) ?? Eye;
  return (
    <li className="flex gap-1.5">
      <Icon className="mt-[3px] size-3 shrink-0 opacity-60" />
      <span className={cn("min-w-0", e.cat === "speech" && "text-foreground", (e.kind === "fall" || e.kind === "gunshot") && "text-stop")}>{e.text}</span>
    </li>
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function commText(c: Comm | null): string {
  if (!c || c.type === "none") return "—";
  if (c.type === "gesture") return commVerb(c);
  return `${commVerb(c)}: “${c.text ?? ""}”`;
}

export function PlayerCard({
  info,
  colorIndex,
  state,
  pt,
  outcome,
  staminaMax,
  healthMax,
  hit,
  showPerception,
  selected,
  onOpen,
}: {
  info: PlayerInfo;
  colorIndex: number;
  state: PlayerState | null;
  pt: PlayerTurn | null;
  outcome: Outcome | null;
  staminaMax: number;
  healthMax: number | null;
  hit: Hit | null; // the Watcher shot this player this turn
  showPerception: boolean;
  selected: boolean;
  onOpen: () => void;
}) {
  const status = state?.status ?? "on_field";
  const v = pt?.verdict;
  const actionChanged = v && !same(v.submittedAction, v.action);
  const commChanged = v && v.submittedComm && !same(v.submittedComm, v.comm);
  const out = status !== "on_field" && !pt;
  const stamina = state?.stamina ?? 0;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen();
      }}
      className={cn(
        "group flex cursor-pointer flex-col gap-2.5 rounded-lg border-[0.5px] border-border bg-card p-3 text-left transition-colors hover:border-foreground/25",
        selected && "border-foreground/40 ring-1 ring-foreground/20",
        out && "opacity-60",
      )}
    >
      {/* identity */}
      <div className="flex items-start gap-2.5">
        <Avatar id={info.id} index={colorIndex} size={40} dim={status === "eliminated"} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-[11px] font-semibold tabular-nums">{info.id}</span>
            <span className="truncate text-[13px] font-medium">{info.name ?? `Player ${info.id}`}</span>
            <PanelRightOpen className="ml-auto size-3.5 shrink-0 text-muted-foreground/0 transition-colors group-hover:text-muted-foreground" />
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
            <MakerTag maker={info.maker} short />
            {(info.profile !== "full" || !info.maker) && <ProfileTag profile={info.profile} />}
            <PlayerStatusTag status={status} />
            {info.agent !== "llm" && (
              <span className="rounded-md bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground">
                {info.agent}
                {info.agentName ? `:${info.agentName}` : ""}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* position & stamina */}
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span className="font-mono text-foreground">{fmtXY(state?.pos)}</span>
        <span className="flex items-center gap-1" title={`Stamina ${stamina} of ${staminaMax}`}>
          <span className="flex gap-[2px]">
            {Array.from({ length: staminaMax }, (_, i) => (
              <span key={i} className={cn("h-2 w-1.5 rounded-[1px]", i < stamina ? "bg-foreground/70" : "bg-foreground/10")} />
            ))}
          </span>
          <span className="font-mono tabular-nums">{stamina}</span>
        </span>
        {pt?.call && (
          <span className="ml-auto flex items-center gap-2 font-mono text-[11px] tabular-nums">
            {pt.call.durationMs !== null && <span>{(pt.call.durationMs / 1000).toFixed(1)}s</span>}
            <span>{fmtCost(pt.call.cost)}</span>
          </span>
        )}
      </div>

      {state?.health != null && (
        <div className="-mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="w-[52px]">Health</span>
          <HealthBar health={state.health} max={healthMax} before={hit?.before} dead={status === "eliminated"} />
          {hit && <span className="text-stop">{hit.roll === "kill" ? "shot dead" : `hit −${hit.damage}`}</span>}
        </div>
      )}

      {out && outcome && (
        <p className="text-xs text-muted-foreground">
          {status === "crossed" ? "Passed" : "Eliminated"} on turn {outcome.turn}
          {outcome.reason ? ` · ${REASON_LABEL[outcome.reason] ?? outcome.reason}` : ""}
        </p>
      )}

      {pt && !v && <p className="text-xs text-muted-foreground italic">{pt.now ? "Thinking…" : "Waiting…"}</p>}

      {v && (
        <>
          {(v.think || v.feel) && (
            <div className="rounded-md bg-muted/70 px-2.5 py-2">
              <p className="mb-0.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">Diary room</p>
              {v.feel && (
                <p className="mb-1 text-[12px] text-muted-foreground">
                  Feels: <span className="text-foreground">{v.feel}</span>
                  {v.react && <span> · body: {v.react.replace(/_/g, " ")}</span>}
                </p>
              )}
              {v.think && <p className="text-[12.5px] leading-relaxed italic">{v.think}</p>}
            </div>
          )}
          <dl className="grid grid-cols-[52px_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs">
            <dt className="text-muted-foreground">Action</dt>
            <dd className="font-mono">
              {actionChanged ? (
                <>
                  <span className="text-muted-foreground line-through">{fmtAction(v.submittedAction)}</span> → {fmtAction(v.action)}
                </>
              ) : (
                fmtAction(v.action)
              )}
              {v.runCost ? <span className="text-muted-foreground"> · −{v.runCost} stamina</span> : null}
            </dd>
            <dt className="text-muted-foreground">Comm</dt>
            <dd className="leading-relaxed">
              {commChanged ? (
                <>
                  <span className="text-muted-foreground line-through">{commText(v.submittedComm)}</span>
                  <span className="block">→ {commText(v.comm)}</span>
                </>
              ) : (
                commText(v.comm)
              )}
              {v.comm?.truncated_from ? (
                <span className="ml-1 rounded bg-muted px-1 text-[10px] text-muted-foreground">truncated from {v.comm.truncated_from} words</span>
              ) : null}
            </dd>
            {v.rejections.length > 0 && (
              <>
                <dt className="text-destructive">Referee</dt>
                <dd className="text-destructive">
                  {v.rejections.map((r, i) => (
                    <span key={i} className="block">
                      <span className="font-mono text-[11px]">[{r.level ?? "?"}]</span> {r.reason}
                    </span>
                  ))}
                </dd>
              </>
            )}
          </dl>
        </>
      )}

      {showPerception && pt && (pt.now?.length || pt.perceived?.length) ? (
        <div className="flex flex-col gap-1.5 border-t-[0.5px] border-border pt-2 text-[11.5px] leading-snug text-muted-foreground">
          {pt.now && pt.now.length > 0 && (
            <div>
              <p className="mb-0.5 text-[10px] font-medium tracking-wide uppercase">Before acting</p>
              <ul className="flex flex-col gap-0.5">
                {pt.now.map((e, i) => (
                  <EventLine key={i} e={e} />
                ))}
              </ul>
            </div>
          )}
          {pt.perceived && (
            <div>
              <p className="mb-0.5 text-[10px] font-medium tracking-wide uppercase">As it resolved</p>
              {pt.perceived.length ? (
                <ul className="flex flex-col gap-0.5">
                  {pt.perceived.map((e, i) => (
                    <EventLine key={i} e={e} />
                  ))}
                </ul>
              ) : (
                <p className="italic">Nothing.</p>
              )}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
