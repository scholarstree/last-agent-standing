"use client";

import { useMemo, useState } from "react";
import { ArrowUpRight, Ban, Brain, EarOff, Hand, MessageSquare, Search, Volume2, VolumeX, type LucideIcon } from "lucide-react";
import { LightPill, Pid } from "@/components/bits";
import { listenersOf, type Listener } from "@/lib/feed";
import { commVerb, fmtAction } from "@/lib/format";
import type { Comm, Episode } from "@/lib/types";
import { cn } from "@/lib/utils";

/** What the Voices tab can show: the private thought, and each kind of comm. */
type Kind = "think" | "say" | "shout" | "whisper" | "gesture";
const KINDS: Kind[] = ["think", "say", "shout", "whisper", "gesture"];
const KIND_LABEL: Record<Kind, string> = { think: "Thoughts", say: "Says", shout: "Shouts", whisper: "Whispers", gesture: "Gestures" };
const KIND_ICON: Record<Kind, LucideIcon> = { think: Brain, say: MessageSquare, shout: Volume2, whisper: VolumeX, gesture: Hand };
const KIND_COLOR: Record<Kind, string> = {
  think: "var(--muted-foreground)",
  say: "var(--chart-2)",
  shout: "var(--warn)",
  whisper: "var(--whisper)",
  gesture: "var(--gesture)",
};

interface Entry {
  pid: string;
  think: string | null;
  comm: Comm | null; // delivered comm, or the submitted one when the Referee dropped it
  dropped: string | null; // Referee reason when the comm was dropped
  listeners: Listener[];
  action: string;
}

function commKind(c: Comm | null): Kind | null {
  if (!c || !c.type || c.type === "none") return null;
  return (KINDS as string[]).includes(c.type) ? (c.type as Kind) : "say";
}

/** Every player's thoughts and words, turn by turn, from the true log. */
export function VoicesPanel({
  ep,
  version,
  live,
  colorOf,
  onPick,
}: {
  ep: Episode;
  version: number;
  live: boolean;
  colorOf: (id: string) => number;
  onPick: (turn: number, pid: string) => void;
}) {
  const [kinds, setKinds] = useState<Set<Kind>>(() => new Set(KINDS));
  const [players, setPlayers] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState("");
  const [newestFirst, setNewestFirst] = useState(live);
  const P = ({ id }: { id: string }) => <Pid id={id} index={colorOf(id)} />;

  const turns = useMemo(() => {
    return ep.turns.map((t) => {
      const entries: Entry[] = [];
      for (const pid of Object.keys(t.players).sort()) {
        const v = t.players[pid].verdict;
        if (!v) continue;
        const acc = v.comm && v.comm.type !== "none" ? v.comm : null;
        const sub = v.submittedComm && v.submittedComm.type && v.submittedComm.type !== "none" ? v.submittedComm : null;
        const dropped = !acc && sub ? v.rejections.filter((r) => r.level === "comm").map((r) => r.reason).join("; ") || "dropped by the Referee" : null;
        entries.push({
          pid,
          think: v.think?.trim() || null,
          comm: acc ?? sub,
          dropped,
          listeners: acc ? listenersOf(t, pid) : [],
          action: fmtAction(v.action),
        });
      }
      return { n: t.n, light: t.light, entries };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ep, version]);

  const q = query.trim().toLowerCase();
  const shown = turns
    .map((t) => ({
      ...t,
      entries: t.entries
        .map((e) => {
          const ck = commKind(e.comm);
          const think = kinds.has("think") ? e.think : null;
          const comm = ck && kinds.has(ck) ? e.comm : null;
          return { ...e, think, comm };
        })
        .filter((e) => (players.size === 0 || players.has(e.pid)) && (e.think || e.comm))
        .filter((e) => !q || `${e.think ?? ""} ${e.comm?.text ?? ""}`.toLowerCase().includes(q)),
    }))
    .filter((t) => t.entries.length);
  if (newestFirst) shown.reverse();

  const toggle = <T,>(set: Set<T>, v: T) => {
    const next = new Set(set);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    return next;
  };

  return (
    <div className="flex flex-col gap-3">
      {/* filters */}
      <div className="flex flex-col gap-2 rounded-lg border-[0.5px] border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {KINDS.map((k) => {
            const Icon = KIND_ICON[k];
            const on = kinds.has(k);
            return (
              <button
                key={k}
                type="button"
                aria-pressed={on}
                onClick={() => setKinds((s) => toggle(s, k))}
                className={cn(
                  "flex h-7 items-center gap-1.5 rounded-md border-[0.5px] border-border px-2 text-xs text-muted-foreground hover:bg-muted",
                  on && "bg-muted text-foreground",
                )}
              >
                <Icon className="size-3.5" style={{ color: on ? KIND_COLOR[k] : undefined }} />
                {KIND_LABEL[k]}
              </button>
            );
          })}
          <label className="ml-auto flex h-7 min-w-0 items-center gap-1.5 rounded-md border-[0.5px] border-border px-2 text-xs">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search words"
              className="w-36 min-w-0 bg-transparent outline-none placeholder:text-muted-foreground"
            />
          </label>
          <button
            type="button"
            aria-pressed={newestFirst}
            onClick={() => setNewestFirst((s) => !s)}
            className={cn(
              "flex h-7 items-center rounded-md border-[0.5px] border-border px-2 text-xs text-muted-foreground hover:bg-muted",
              newestFirst && "text-foreground",
            )}
          >
            {newestFirst ? "Newest first" : "Oldest first"}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-pressed={players.size === 0}
            onClick={() => setPlayers(new Set())}
            className={cn(
              "h-6 rounded-md border-[0.5px] border-border px-2 text-xs text-muted-foreground hover:bg-muted",
              players.size === 0 && "bg-muted text-foreground",
            )}
          >
            All players
          </button>
          {ep.playerIds.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={players.has(id)}
              onClick={() => setPlayers((s) => toggle(s, id))}
              className={cn("h-6 rounded-md border-[0.5px] border-border px-1.5 hover:bg-muted", players.has(id) ? "bg-muted" : "opacity-70")}
              title={ep.players[id]?.name ?? id}
            >
              <P id={id} />
            </button>
          ))}
        </div>
      </div>

      {!shown.length && <p className="px-1 py-3 text-[13px] text-muted-foreground">{ep.turns.length ? "Nothing matches." : "No turns yet."}</p>}

      {shown.map((t) => (
        <section key={t.n} className="rounded-lg border-[0.5px] border-border bg-card px-3 pt-2.5 pb-1">
          <div className="mb-1 flex items-center gap-2">
            <h3 className="text-sm font-medium">
              Turn <span className="font-mono">{t.n}</span>
            </h3>
            <LightPill light={t.light} />
          </div>
          <ul className="divide-y-[0.5px] divide-border">
            {t.entries.map((e) => {
              const ck = commKind(e.comm);
              const Icon = ck ? KIND_ICON[ck] : MessageSquare;
              return (
                <li key={e.pid} className="flex flex-col gap-1.5 py-2">
                  <div className="flex items-center gap-2">
                    <P id={e.pid} />
                    {ep.players[e.pid]?.name && <span className="text-xs text-muted-foreground">{ep.players[e.pid].name}</span>}
                    <span className="font-mono text-[11px] text-muted-foreground">· {e.action}</span>
                    <button
                      type="button"
                      onClick={() => onPick(t.n, e.pid)}
                      className="ml-auto flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                      title="Open this turn in the Game view with the player's prompt and reply"
                    >
                      open <ArrowUpRight className="size-3" />
                    </button>
                  </div>
                  {e.think && (
                    <div className="flex gap-2 rounded-md bg-muted/70 px-2.5 py-2">
                      <Brain className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                      <p className="text-[12.5px] leading-relaxed whitespace-pre-wrap italic">{e.think}</p>
                    </div>
                  )}
                  {e.comm && (
                    <div className="flex gap-2 pl-2.5">
                      {e.dropped ? (
                        <Ban className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                      ) : (
                        <Icon className="mt-0.5 size-3.5 shrink-0" style={{ color: ck ? KIND_COLOR[ck] : undefined }} />
                      )}
                      <div className="min-w-0 flex-1 text-[13px] leading-relaxed">
                        <span className="text-muted-foreground">{e.dropped ? `tried to ${e.comm.type}` : commVerb(e.comm)}</span>
                        {e.comm.type !== "gesture" && e.comm.text && (
                          <span className={cn(e.dropped && "text-muted-foreground line-through decoration-muted-foreground/50")}> “{e.comm.text}”</span>
                        )}
                        {e.comm.truncated_from ? (
                          <span className="ml-1 rounded bg-muted px-1 text-[10px] text-muted-foreground">cut from {e.comm.truncated_from} words</span>
                        ) : null}
                        {e.dropped ? (
                          <span className="block text-[11px] text-muted-foreground">Referee: {e.dropped}</span>
                        ) : (
                          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                            {e.listeners.length ? (
                              <>
                                <span>{e.comm.type === "gesture" ? "seen by" : "heard by"}</span>
                                {e.listeners.map((l) => (
                                  <span key={l.id + l.how} className="inline-flex items-center gap-1">
                                    <P id={l.id} />
                                    {l.label !== e.pid && <span className="font-mono">as {l.label}</span>}
                                    {l.how === "whisper_other" && <span>(overheard)</span>}
                                  </span>
                                ))}
                              </>
                            ) : (
                              <span className="inline-flex items-center gap-1">
                                <EarOff className="size-3" /> nobody {e.comm.type === "gesture" ? "saw it" : "heard it"}
                              </span>
                            )}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
