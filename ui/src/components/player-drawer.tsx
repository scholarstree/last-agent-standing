"use client";

import { Avatar, MakerTag } from "@/components/avatar";
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PlayerStatusTag, ProfileTag } from "@/components/bits";
import { fmtCost, fmtTokens } from "@/lib/format";
import type { PlayerDetail, PlayerInfo, PlayerState, PlayerTurn } from "@/lib/types";

function Pre({ text, empty }: { text: string | null | undefined; empty: string }) {
  if (!text) return <p className="py-6 text-center text-xs text-muted-foreground">{empty}</p>;
  return <pre className="prose-pre rounded-md border-[0.5px] border-border bg-muted/40 p-3">{text}</pre>;
}

function pretty(raw: string | null): string | null {
  if (!raw) return raw;
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/** Full detail for one player: the exact prompt it saw this turn, its system prompt, the raw call, and its memory files. */
export function PlayerDrawer({
  runId,
  open,
  onOpenChange,
  info,
  colorIndex,
  turn,
  maxTurn,
  onTurn,
  state,
  pt,
}: {
  runId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  info: PlayerInfo | null;
  colorIndex: number;
  turn: number;
  maxTurn: number;
  onTurn: (n: number) => void;
  state: PlayerState | null;
  pt: PlayerTurn | null;
}) {
  const [detail, setDetail] = useState<PlayerDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false); // the last fetch failed (e.g. the UI server was restarting)
  const [retry, setRetry] = useState(0);
  const [tab, setTab] = useState<string>("prompt");
  const pid = info?.id;
  // refetch when the turn's call lands (live)
  const haveCall = Boolean(pt?.call);

  useEffect(() => {
    if (!open || !pid) return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    fetch(`/api/runs/${encodeURIComponent(runId)}/player/${pid}?turn=${turn}`, { cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch(() => {
        // Don't show a failed load as an empty turn: keep nothing stale, say so, and offer a retry.
        if (!cancelled) {
          setDetail(null);
          setFailed(true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, pid, runId, turn, haveCall, retry]);

  const memoryCalls = detail?.memoryCalls ?? [];
  const call = pt?.call;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 p-0 data-[side=right]:w-full sm:max-w-2xl data-[side=right]:sm:max-w-2xl">
        {info && (
          <>
            <SheetHeader className="gap-1.5 border-b-[0.5px] border-border p-4 pr-12">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                <Avatar id={info.id} index={colorIndex} size={44} />
                <span className="font-mono text-sm font-semibold tabular-nums">{info.id}</span>
                <SheetTitle className="text-base">{info.name ?? `Player ${info.id}`}</SheetTitle>
                <MakerTag maker={info.maker} />
                <ProfileTag profile={info.profile} />
                {state && <PlayerStatusTag status={state.status} />}
              </div>
              <SheetDescription className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <span className="font-mono">{info.playsAs && info.maker ? `played by ${info.model}` : info.model}</span>
                <span>agent: {info.agent}{info.agentName ? `:${info.agentName}` : ""}</span>
                {call && (
                  <>
                    <span>
                      {call.durationMs !== null ? `${(call.durationMs / 1000).toFixed(1)}s` : "—"} · {fmtCost(call.cost)}
                    </span>
                    <span>
                      in {fmtTokens(call.inputTokens)} · out {fmtTokens(call.outputTokens)}
                      {call.thinkingTokens ? ` (thinking ${fmtTokens(call.thinkingTokens)})` : ""}
                    </span>
                    {call.error && <span className="text-destructive">error: {call.error}</span>}
                    {call.timedOut && <span className="text-destructive">timed out</span>}
                  </>
                )}
              </SheetDescription>
              <div className="mt-1 flex items-center gap-2">
                <button
                  type="button"
                  className="flex size-7 items-center justify-center rounded-md border-[0.5px] border-border text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                  onClick={() => onTurn(turn - 1)}
                  disabled={turn <= 1}
                  aria-label="Previous turn"
                >
                  <ChevronLeft className="size-4" />
                </button>
                <span className="text-xs tabular-nums">
                  Turn <span className="font-mono font-medium">{turn}</span>
                  <span className="text-muted-foreground">/{maxTurn}</span>
                </span>
                <button
                  type="button"
                  className="flex size-7 items-center justify-center rounded-md border-[0.5px] border-border text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                  onClick={() => onTurn(turn + 1)}
                  disabled={turn >= maxTurn}
                  aria-label="Next turn"
                >
                  <ChevronRight className="size-4" />
                </button>
                {loading && <span className="text-xs text-muted-foreground">loading…</span>}
                {failed && !loading && (
                  <span className="flex items-center gap-2 text-xs text-destructive">
                    Couldn&apos;t load this turn&apos;s details.
                    <button type="button" onClick={() => setRetry((n) => n + 1)} className="rounded-md border-[0.5px] border-border px-1.5 py-0.5 text-foreground hover:bg-muted">
                      Retry
                    </button>
                  </span>
                )}
              </div>
            </SheetHeader>

            <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="min-h-0 min-w-0 flex-1 gap-0">
              <div className="no-scrollbar overflow-x-auto border-b-[0.5px] border-border px-3 pt-2 pb-1.5">
                <TabsList variant="line" className="h-8">
                  <TabsTrigger value="prompt" className="text-xs">Turn prompt</TabsTrigger>
                  <TabsTrigger value="reply" className="text-xs">Reply</TabsTrigger>
                  <TabsTrigger value="system" className="text-xs">System prompt</TabsTrigger>
                  <TabsTrigger value="persona" className="text-xs">Persona</TabsTrigger>
                  <TabsTrigger value="recap" className="text-xs">recap.md</TabsTrigger>
                  <TabsTrigger value="memory" className="text-xs">memory.md</TabsTrigger>
                  {memoryCalls.length > 0 && <TabsTrigger value="calls" className="text-xs">Memory calls</TabsTrigger>}
                </TabsList>
              </div>
              <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-3 sm:p-4">
                <TabsContent value="prompt">
                  {detail?.estimatedTokens ? <p className="mb-2 text-xs text-muted-foreground">≈ {detail.estimatedTokens} tokens</p> : null}
                  <Pre text={detail?.prompt} empty={loading ? "Loading…" : failed ? "Couldn’t load. Use Retry above." : "No prompt for this turn (the player wasn't on the field)."} />
                </TabsContent>
                <TabsContent value="reply" className="flex flex-col gap-3">
                  <div>
                    <p className="mb-1 text-xs font-medium">Reply</p>
                    <Pre text={pretty(detail?.result ?? null)} empty={loading ? "Loading…" : failed ? "Couldn’t load. Use Retry above." : "No reply this turn."} />
                  </div>
                  <details>
                    <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                      Raw CLI output{detail?.attempts ? ` · ${detail.attempts} attempt${detail.attempts > 1 ? "s" : ""}` : ""}
                    </summary>
                    <div className="mt-2">
                      <Pre text={pretty(detail?.rawOutput ?? null)} empty="No raw output." />
                    </div>
                  </details>
                </TabsContent>
                <TabsContent value="system">
                  <Pre text={detail?.system} empty={loading ? "Loading…" : failed ? "Couldn’t load. Use Retry above." : "No system.txt."} />
                </TabsContent>
                <TabsContent value="persona">
                  <Pre text={detail?.persona ?? info.persona} empty="No persona." />
                </TabsContent>
                <TabsContent value="recap">
                  <Pre text={detail?.recap} empty={loading ? "Loading…" : failed ? "Couldn’t load. Use Retry above." : "No recap.md (written only for players who crossed, after the game)."} />
                </TabsContent>
                <TabsContent value="memory">
                  <Pre text={detail?.memory} empty={loading ? "Loading…" : failed ? "Couldn’t load. Use Retry above." : "No memory.md (written only for players who crossed, after the game)."} />
                </TabsContent>
                <TabsContent value="calls" className="flex flex-col gap-4">
                  {memoryCalls.map((m, i) => (
                    <div key={i}>
                      <p className="mb-1 text-xs font-medium">
                        {m.kind} <span className="font-normal text-muted-foreground">· turn {m.turn}</span>
                      </p>
                      <Pre text={m.parsed} empty="No output." />
                      {m.prompt && (
                        <details className="mt-1.5">
                          <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">Prompt</summary>
                          <div className="mt-2">
                            <Pre text={m.prompt} empty="" />
                          </div>
                        </details>
                      )}
                    </div>
                  ))}
                </TabsContent>
              </div>
            </Tabs>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
