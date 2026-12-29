"use client";

import {
  ArrowUpRight,
  Ban,
  Crosshair,
  Flag,
  Hand,
  Megaphone,
  MessageSquare,
  Footprints,
  PauseCircle,
  Skull,
  Volume2,
  EarOff,
  OctagonX,
  MoveRight,
  type LucideIcon,
} from "lucide-react";
import { Pid } from "@/components/bits";
import type { FeedItem } from "@/lib/feed";
import { commVerb, fmtXY, REASON_LABEL } from "@/lib/format";
import { cn } from "@/lib/utils";

function Row({ icon: Icon, tone, children }: { icon: LucideIcon; tone?: "stop" | "go" | "muted"; children: React.ReactNode }) {
  return (
    <li className="flex gap-2.5 py-1.5">
      <Icon
        className={cn(
          "mt-0.5 size-3.5 shrink-0 text-muted-foreground",
          tone === "stop" && "text-stop",
          tone === "go" && "text-go",
        )}
      />
      <div className="min-w-0 flex-1 text-[13px] leading-relaxed">{children}</div>
    </li>
  );
}

const HOW: Record<string, string> = {
  say: "heard",
  shout: "heard",
  whisper: "heard",
  whisper_other: "overheard a whisper",
  gesture: "saw",
};

/** The chronological story of one turn, from the true log. */
export function TurnFeed({ items, colorOf, pending }: { items: FeedItem[]; colorOf: (id: string) => number; pending: boolean }) {
  const P = ({ id, dim }: { id: string; dim?: boolean }) => <Pid id={id} index={colorOf(id)} dim={dim} />;
  if (!items.length)
    return <p className="py-3 text-[13px] text-muted-foreground">{pending ? "Waiting for the players' replies…" : "Nothing happened."}</p>;
  return (
    <ul className="divide-y-[0.5px] divide-border">
      {items.map((it, i) => {
        switch (it.kind) {
          case "speech": {
            const c = it.comm;
            const isGesture = c.type === "gesture";
            return (
              <Row key={i} icon={isGesture ? Hand : c.type === "shout" ? Volume2 : MessageSquare}>
                <div className="flex flex-wrap items-baseline gap-x-1.5">
                  <P id={it.speaker} />
                  <span className="text-muted-foreground">{commVerb(c)}</span>
                  {c.truncated_from && (
                    <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground" title="Speech over the word limit was cut">
                      cut from {c.truncated_from} words
                    </span>
                  )}
                </div>
                {!isGesture && c.text && <p className="mt-0.5 text-foreground">“{c.text}”</p>}
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                  {it.listeners.length ? (
                    <>
                      <span>{isGesture ? "seen by" : "heard by"}</span>
                      {it.listeners.map((l) => (
                        <span key={l.id + l.how} className="inline-flex items-center gap-1" title={`${l.id} ${HOW[l.how] ?? l.how} it as “${l.label}”`}>
                          <P id={l.id} />
                          {l.label !== it.speaker && <span className="font-mono">as {l.label}</span>}
                          {l.how === "whisper_other" && <span>(overheard)</span>}
                        </span>
                      ))}
                    </>
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      <EarOff className="size-3" /> nobody {isGesture ? "saw it" : "heard it"}
                    </span>
                  )}
                </p>
              </Row>
            );
          }
          case "dropped":
            return (
              <Row key={i} icon={Ban} tone="muted">
                <P id={it.speaker} /> <span className="text-muted-foreground">tried to {it.comm.type}</span>
                {it.comm.text && <span className="text-muted-foreground line-through decoration-muted-foreground/50"> “{it.comm.text}”</span>}
                <span className="block text-[11px] text-muted-foreground">Referee: {it.reason}</span>
              </Row>
            );
          case "push":
            return (
              <Row key={i} icon={Hand} tone={it.status === "ok" || it.cells > 0 ? undefined : "muted"}>
                <P id={it.pusher} /> <span className="text-muted-foreground">pushes</span> <P id={it.target} />{" "}
                <span className="font-mono text-xs">{it.dir}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {it.status}
                  {it.cells ? `, ${it.cells} cell${it.cells > 1 ? "s" : ""}` : ""}
                </span>
              </Row>
            );
          case "move":
            return (
              <Row key={i} icon={it.crossed ? Flag : it.moved ? Footprints : OctagonX} tone={it.crossed ? "go" : undefined}>
                <P id={it.player} /> <span className="text-muted-foreground">{it.verb}s</span> <span className="font-mono text-xs">{it.dir}</span>
                {it.cells > 1 && <span className="text-muted-foreground"> ×{it.cells}</span>}{" "}
                <span className="font-mono text-xs text-muted-foreground">
                  {fmtXY(it.from)} <MoveRight className="inline size-3" /> {fmtXY(it.to)}
                </span>
                {it.moved < it.cells && it.moved > 0 && <span className="text-muted-foreground"> · cut to {it.moved}</span>}
                {it.bumped && (
                  <span className="text-muted-foreground">
                    {" "}
                    · bumped{it.blockedBy ? (
                      <>
                        {" "}
                        into <P id={it.blockedBy} />
                      </>
                    ) : null}
                  </span>
                )}
                {it.crossed && <span className="text-go"> · crossed the finish</span>}
              </Row>
            );
          case "stood":
            return (
              <Row key={i} icon={PauseCircle} tone="muted">
                <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  {it.players.map((p) => (
                    <P key={p} id={p} />
                  ))}
                  <span className="text-muted-foreground">stood still</span>
                </span>
              </Row>
            );
          case "caught":
            return (
              <Row key={i} icon={Crosshair} tone="stop">
                <span className="text-stop">The Watcher catches</span> <P id={it.player} />
                <span className="text-muted-foreground"> · {it.reasons.join(", ")}</span>
              </Row>
            );
          case "missed":
            return (
              <Row key={i} icon={Crosshair} tone="muted">
                <span className="text-muted-foreground">The Watcher misses</span> <P id={it.player} />
              </Row>
            );
          case "hit":
            return (
              <Row key={i} icon={Crosshair} tone="stop">
                <span className="text-muted-foreground">Watcher shot</span> <P id={it.player} />
                <span className="text-stop"> · {it.roll === "kill" ? "killed" : it.dead ? "wounded, fatally" : "wounded"}</span>
                {it.roll !== "kill" && (
                  <span className="font-mono text-xs text-muted-foreground">
                    {" "}
                    {it.before} <MoveRight className="inline size-3" /> {it.after}
                  </span>
                )}
              </Row>
            );
          case "elimination":
            return (
              <Row key={i} icon={Skull} tone="stop">
                <P id={it.player} /> <span className="text-stop">is eliminated</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {REASON_LABEL[it.reason] ?? it.reason} at <span className="font-mono text-xs">{fmtXY(it.pos)}</span>
                </span>
                {it.fall && <p className="mt-0.5 text-muted-foreground italic">{it.fall}</p>}
              </Row>
            );
          case "crossing":
            return (
              <Row key={i} icon={Flag} tone="go">
                <P id={it.player} /> <span className="text-go">{it.by === "line" ? "passes — past the red line at the end" : "crosses the finish"}</span>
                <span className="font-mono text-xs text-muted-foreground"> {fmtXY(it.pos)}</span>
              </Row>
            );
          case "announcement":
            return (
              <Row key={i} icon={Megaphone}>
                <span className="text-muted-foreground">Host:</span> <span className="font-medium">“{it.text}”</span>
              </Row>
            );
          case "bridge": {
            const icon = it.what === "fall" ? Skull : it.what === "cross" ? Flag : it.what === "waited" ? PauseCircle : it.what === "blocked" ? OctagonX : Footprints;
            const tone = it.what === "fall" ? "stop" : it.what === "cross" ? "go" : it.what === "waited" ? "muted" : undefined;
            const why =
              it.why === "rotten" ? "the board broke" : it.why === "gap" ? "stepped into a gap" : it.why === "knocked" ? "knocked off" : it.why === "entry" ? "someone else got on first" : it.why === "person" ? "someone in the way" : it.why;
            return (
              <Row key={i} icon={icon} tone={tone}>
                <span className="mr-1 rounded bg-muted px-1 font-mono text-[10.5px] text-muted-foreground">bridge {it.group}</span>
                <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  {it.players.map((p) => (
                    <P key={p} id={p} />
                  ))}
                </span>{" "}
                {it.what === "step" && <span className="text-muted-foreground">steps onto row {it.row}</span>}
                {it.what === "jump" && <span className="text-muted-foreground">jumps to row {it.row}</span>}
                {it.what === "waited" && <span className="text-muted-foreground">waited</span>}
                {it.what === "cross" && <span className="text-go">reaches the far side</span>}
                {it.what === "blocked" && <span className="text-muted-foreground">could not move to row {it.row}: {why}</span>}
                {it.what === "fall" && (
                  <span className="text-stop">
                    falls at row {it.row}: {why}
                    {it.by && (
                      <>
                        {" "}
                        by <P id={it.by} />
                      </>
                    )}
                  </span>
                )}
              </Row>
            );
          }
          case "stop":
            return (
              <Row key={i} icon={ArrowUpRight} tone="stop">
                {it.text}
              </Row>
            );
        }
      })}
    </ul>
  );
}
