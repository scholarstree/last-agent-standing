"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Eye, EyeOff } from "lucide-react";
import { AppHeader } from "@/components/app-header";
import { AvatarContext, MakersContext } from "@/components/avatar";
import { CompaniesPanel, CompanyStrip } from "@/components/companies-panel";
import { BehaviourPanel } from "@/components/behaviour";
import { Board, type PixelArt } from "@/components/board";
import { BridgeBoard } from "@/components/bridge-board";
import { LightPill, StatusBadge } from "@/components/bits";
import { OutcomeSummary } from "@/components/outcome-summary";
import { LobbyPanel } from "@/components/lobby-panel";
import { MomentsList } from "@/components/moments-list";
import { PlayerCard } from "@/components/player-card";
import { PlayerRow } from "@/components/player-row";
import { PlayersPanel } from "@/components/players-panel";
import { PlayerDrawer } from "@/components/player-drawer";
import { LightStrip, TurnScrubber } from "@/components/turn-controls";
import { TurnFeed } from "@/components/turn-feed";
import { VoicesPanel } from "@/components/voices";
import { boardStateFor } from "@/lib/board";
import { avatarCrops, sheetPicker } from "@/lib/avatars";
import { episodeBeliefs } from "@/lib/beliefs";
import { feedFor } from "@/lib/feed";
import { makerColor } from "@/lib/makers";
import { MOMENT_TONE, momentsOf } from "@/lib/moments";
import { facingByTurn, facingFromDir, pickFall, type Anims } from "@/lib/pixel";
import { useSpriteSheets } from "@/lib/sprites";
import { fmtCost, fmtDate, fmtDuration, fmtTokens } from "@/lib/format";
import { applyRecord, type RawRecord } from "@/lib/model";
import type { Episode, RunStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

export function EpisodeView({
  initial,
  offset,
  initialStatus,
  initialTurn,
  initialPlayer,
  initialView,
}: {
  initial: Episode;
  offset: number;
  initialStatus: RunStatus;
  initialTurn: number | null;
  initialPlayer: string | null;
  initialView: View;
}) {
  // The episode model is mutated in place by the SSE reducer; `version` re-renders.
  const epRef = useRef<Episode>(initial);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<RunStatus>(initialStatus);
  const ep = epRef.current;
  const live = status === "live";
  const maxTurn = ep.turns.length;

  // null = follow the latest turn
  const [sel, setSel] = useState<number | null>(() => {
    if (initialTurn) return initialTurn;
    return initialStatus === "live" ? null : Math.max(1, initial.turns.length);
  });
  const current = sel === null ? maxTurn : Math.min(sel, maxTurn);
  const following = sel === null;

  const [openPid, setOpenPid] = useState<string | null>(initialPlayer);
  const [view, setView] = useState<View>(initialView);
  const [showPerception, setShowPerception] = useState(true);
  const [showRotten, setShowRotten] = useState(false);
  // Game tab players: one line each (expand inline) or the full cards
  const [detailed, setDetailedState] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  // Players tab: the agent whose timeline is shown (?agent=)
  const [agent, setAgent] = useState<string | null>(null);
  useEffect(() => {
    try {
      setDetailedState(localStorage.getItem("las.playerCards") === "detailed");
    } catch {}
    const a = new URL(window.location.href).searchParams.get("agent");
    if (a) setAgent(a);
  }, []);
  const setDetailed = (d: boolean) => {
    setDetailedState(d);
    try {
      localStorage.setItem("las.playerCards", d ? "detailed" : "compact");
    } catch {}
  };
  const [now, setNow] = useState<number | null>(null);
  const sheets = useSpriteSheets(true);
  // player faces for avatars (and Pid markers) everywhere on the page
  const avatars = useMemo(() => (sheets ? avatarCrops(sheets, initial.playerIds) : {}), [sheets, initial.playerIds]);

  const setTurn = useCallback(
    (n: number) => {
      const m = epRef.current.turns.length;
      const t = Math.min(Math.max(1, n), Math.max(1, m));
      setSel(live && t >= m ? null : t);
    },
    [live],
  );

  // Live: tail the log over SSE from the byte offset the server rendered.
  useEffect(() => {
    if (!live) return;
    const es = new EventSource(`/api/runs/${encodeURIComponent(ep.dir)}/stream?from=${offset}`);
    es.addEventListener("records", (e) => {
      try {
        const recs = JSON.parse((e as MessageEvent).data) as RawRecord[];
        for (const r of recs) applyRecord(epRef.current, r);
        setVersion((v) => v + 1);
      } catch {}
    });
    es.addEventListener("end", () => {
      setStatus("finished");
      es.close();
    });
    es.addEventListener("status", (e) => {
      try {
        const s = JSON.parse((e as MessageEvent).data).status as RunStatus;
        setStatus(s);
      } catch {}
      es.close();
    });
    return () => es.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  // When the run finishes while following, stay on the last turn.
  useEffect(() => {
    if (!live && sel === null) setSel(Math.max(1, epRef.current.turns.length));
  }, [live, sel]);

  // Clock for "elapsed" while live.
  useEffect(() => {
    setNow(Date.now());
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);

  // Keep ?turn= and ?player= in the URL (shareable, survives reload).
  useEffect(() => {
    const u = new URL(window.location.href);
    if (sel === null) u.searchParams.delete("turn");
    else u.searchParams.set("turn", String(current));
    if (openPid) u.searchParams.set("player", openPid);
    else u.searchParams.delete("player");
    if (view !== "game") u.searchParams.set("view", view);
    else u.searchParams.delete("view");
    if (view === "players" && agent) u.searchParams.set("agent", agent);
    else u.searchParams.delete("agent");
    window.history.replaceState(null, "", u.toString());
  }, [sel, current, openPid, view, agent]);

  // A flag or signal in the Behaviour tab: jump to its turn with the player's drawer open.
  const crowded = ep.playerIds.length > 30 && !ep.bridge;
  const hasLobby = Boolean(ep.preLobby || ep.lobby || ep.talkRooms.length);
  const ringOf = useMemo(
    () => (ep.makers.length ? (id: string) => (ep.players[id]?.maker ? makerColor(ep.makers.indexOf(ep.players[id].maker!)) : null) : undefined),
    [ep.makers, ep.players],
  );

  const jumpTo = useCallback(
    (n: number, pid: string) => {
      setView("game");
      setTurn(n);
      setOpenPid(pid);
      window.scrollTo({ top: 0 });
    },
    [setTurn],
  );

  // Keyboard: ← → step, Home/End jump.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.closest("input, textarea, [contenteditable], [data-slot=slider], [role=tablist]") || e.metaKey || e.ctrlKey || e.altKey)) return;
      if (e.key === "ArrowLeft") setTurn(current - 1);
      else if (e.key === "ArrowRight") setTurn(current + 1);
      else if (e.key === "Home") setTurn(1);
      else if (e.key === "End") setTurn(epRef.current.turns.length);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [current, setTurn]);

  const colorOf = useCallback((id: string) => Math.max(0, epRef.current.playerIds.indexOf(id)), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const board = useMemo(() => boardStateFor(ep, current), [ep, current, version]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const feed = useMemo(() => feedFor(ep, current), [ep, current, version]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const moments = useMemo(() => momentsOf(ep, episodeBeliefs(ep).checks), [ep, version]);
  // light strip: a dot under turns with an elimination / wound (red) or a crossing (green)
  const marks = useMemo(() => {
    const out: Record<number, "stop" | "go"> = {};
    for (const m of moments) {
      const tone = MOMENT_TONE[m.kind];
      if (tone === "stop") out[m.turn] = "stop";
      else if (tone === "go" && !out[m.turn]) out[m.turn] = "go";
    }
    return out;
  }, [moments]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const facings = useMemo(() => facingByTurn(ep), [ep, version]);
  const pixel = useMemo<PixelArt | null>(() => {
    if (!sheets) return null;
    const pick = sheetPicker(sheets, ep.playerIds);
    // fall styles: any player's fall sheet will do for "which body poses exist"
    const anims: Anims = { has: (kind, tag) => ep.playerIds.some((id) => Boolean(sheets[pick(id, kind)]?.tags[tag])), dur: () => 0 };
    // facing after this turn's moves (the board shows end-of-turn positions)
    const t = ep.turns[current - 1];
    const facing = { ...(facings[current - 1] ?? {}) };
    for (const m of t?.resolution?.moves ?? []) if (m.moved > 0 || m.bumped) facing[m.player] = facingFromDir(m.dir, facing[m.player] ?? "back");
    for (const p of t?.resolution?.pushes ?? []) facing[p.pusher] = facingFromDir(p.dir, facing[p.pusher] ?? "back");
    const bodies: Record<string, string> = {};
    for (const tt of ep.turns.slice(0, current)) {
      for (const e of tt.resolution?.eliminations ?? []) {
        const f = pickFall(e.player, tt.n, anims);
        if (f) bodies[e.player] = f.body;
      }
    }
    return { sheets, pick, facing, bodies, figure: "dolly" }; // the 3D stage's doll
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheets, ep, current, version, facings]);

  const turn = ep.turns[current - 1] ?? null;
  const states = turn ? (turn.end ?? turn.start) : [];
  const stateOf = (id: string) => states.find((s) => s.id === id) ?? null;
  const elapsed = ep.startedAt ? ((live && now ? now / 1000 : (ep.lastTs ?? ep.startedAt)) - ep.startedAt) : null;
  const tokensIn = ep.end?.tokensIn;
  const tokensOut = ep.end?.tokensOut;
  const openInfo = openPid ? (ep.players[openPid] ?? null) : null;

  return (
    <AvatarContext.Provider value={avatars}>
    <MakersContext.Provider value={ep.makers}>
    <div className="flex min-h-svh flex-col">
      <AppHeader>
        <span className="text-muted-foreground/50 max-sm:hidden">/</span>
        <Link href="/" className="text-sm text-muted-foreground hover:text-foreground max-sm:hidden">
          Episodes
        </Link>
        <span className="text-muted-foreground/50">/</span>
        <h1 className="min-w-0 truncate text-sm font-medium">{ep.episode}</h1>
        <StatusBadge status={status} className="shrink-0" />
        {ep.bridge ? (
          <Link href={`/runs/${encodeURIComponent(ep.dir)}/bridge`} className="ml-auto shrink-0 text-xs whitespace-nowrap text-muted-foreground hover:text-foreground">
            <span className="max-sm:hidden">3D bridge replay</span>
            <span className="sm:hidden">3D</span>
          </Link>
        ) : (
          <>
            <Link href={`/runs/${encodeURIComponent(ep.dir)}/pixel`} className="ml-auto shrink-0 text-xs whitespace-nowrap text-muted-foreground hover:text-foreground">
              <span className="max-sm:hidden">Pixel replay</span>
              <span className="sm:hidden">Pixel</span>
            </Link>
            <Link href={`/runs/${encodeURIComponent(ep.dir)}/stage`} className="shrink-0 text-xs whitespace-nowrap text-muted-foreground hover:text-foreground">
              <span className="max-sm:hidden">3D stage</span>
              <span className="sm:hidden">3D</span>
            </Link>
          </>
        )}
      </AppHeader>

      {/* turn toolbar */}
      <div className="sticky top-12 z-20 border-b-[0.5px] border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2 md:px-4">
          <div className="no-scrollbar -my-1 max-w-full overflow-x-auto py-1">
          <LightStrip
            schedule={ep.lightSchedule}
            timeLimit={ep.field.timeLimit}
            revealed={live ? maxTurn : Math.max(maxTurn, ep.lightSchedule.length)}
            played={maxTurn}
            current={current}
            cues={ep.cues}
            marks={marks}
            onPick={setTurn}
          />
          </div>
          <TurnScrubber turn={current} max={Math.max(1, maxTurn)} live={live} following={following} onTurn={setTurn} onFollow={() => setSel(null)} />
        </div>
      </div>

      <main className="mx-auto flex w-full max-w-[1600px] flex-col gap-4 px-3 py-4 md:px-4">
        {/* episode header */}
        <section className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div className="min-w-0">
            <p className="truncate font-mono text-[11px] text-muted-foreground">{ep.dir}</p>
            <div className="flex items-baseline gap-2">
              <h2 className="text-lg font-medium tracking-tight">{ep.episode}</h2>
              <span className="text-xs text-muted-foreground">
                turn <span className="font-mono text-foreground">{maxTurn}</span>/{ep.field.timeLimit}
              </span>
            </div>
          </div>
          <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs [&>div]:flex [&>div]:flex-col [&_dt]:text-[11px] [&_dt]:text-muted-foreground [&_dd]:font-mono [&_dd]:tabular-nums">
            <div>
              <dt>Seed</dt>
              <dd>{ep.seed ?? "—"}</dd>
            </div>
            <div>
              <dt>{ep.bridge ? "Bridges" : "Field"}</dt>
              <dd>
                {ep.bridge
                  ? `${ep.bridge.groups.length || "?"} × ${ep.bridge.rows} rows${ep.bridge.boards.length > 1 ? ` · ${ep.bridge.boards.length} boards a row` : ""}`
                  : `${ep.field.width}×${ep.field.height} · ${ep.field.finish === "line" ? `line after ${ep.field.lineAfterRow}` : "edge"}`}
              </dd>
            </div>
            <div>
              <dt>Players</dt>
              <dd>{ep.playerIds.length}</dd>
            </div>
            <div>
              <dt>Started</dt>
              <dd suppressHydrationWarning>{now ? fmtDate(ep.startedAt) : "—"}</dd>
            </div>
            <div>
              <dt>{live ? "Elapsed" : "Duration"}</dt>
              <dd suppressHydrationWarning>{elapsed !== null && now ? fmtDuration(elapsed) : "—"}</dd>
            </div>
            <div>
              <dt>Calls</dt>
              <dd>{ep.calls}</dd>
            </div>
            {tokensIn != null && (
              <div>
                <dt>Tokens in / out</dt>
                <dd>
                  {fmtTokens(tokensIn)} / {fmtTokens(tokensOut)}
                </dd>
              </div>
            )}
            <div>
              <dt>Cost</dt>
              <dd className="text-foreground">{fmtCost(ep.costUsd)}</dd>
            </div>
          </dl>
        </section>

        {ep.end && <OutcomeSummary ep={ep} colorOf={colorOf} onPick={setOpenPid} />}
        {status === "interrupted" && (
          <p className="rounded-lg border-[0.5px] border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
            This run has no <code className="font-mono">episode_end</code> record and its log hasn&apos;t changed for a while: it was interrupted.
          </p>
        )}

        {!ep.preLobby && ep.talkRooms.some((r) => !r.ended) && !ep.turns.length && view !== "lobby" && (
          <button
            type="button"
            onClick={() => setView("lobby")}
            className="flex items-center gap-2 rounded-lg border-[0.5px] border-stop/30 bg-stop/5 px-3 py-2 text-left text-xs text-foreground hover:bg-stop/10"
          >
            <span className="size-1.5 animate-pulse rounded-full bg-stop" />
            {ep.talkRooms.some((r) => r.kind === "platform") ? "The players are talking on the platforms before the bridges open." : "The players are talking before they pick their teams."} Open the Lobby tab →
          </button>
        )}
        {ep.preLobby && !ep.preLobby.ended && view !== "lobby" && (
          <button
            type="button"
            onClick={() => setView("lobby")}
            className="flex items-center gap-2 rounded-lg border-[0.5px] border-stop/30 bg-stop/5 px-3 py-2 text-left text-xs text-foreground hover:bg-stop/10"
          >
            <span className="size-1.5 animate-pulse rounded-full bg-stop" />
            The players are in the waiting room before the game (round {Math.max(1, ep.preLobby.played.length)} of {ep.preLobby.rounds}). Open the Lobby tab →
          </button>
        )}

        {/* plain buttons, not base-ui Tabs: the panels are rendered conditionally and the URL drives the first view */}
        <div role="tablist" className="no-scrollbar -mb-1 flex gap-1 overflow-x-auto border-b-[0.5px] border-border">
          {(["game", "players", ...(ep.makers.length ? ["companies"] : []), "voices", ...(ep.bridge ? [] : ["behaviour"]), ...(hasLobby ? ["lobby"] : [])] as View[]).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={cn(
                "-mb-[0.5px] h-8 shrink-0 border-b-2 border-transparent px-2 text-[13px] font-medium text-foreground/60 hover:text-foreground",
                view === v && "border-foreground text-foreground",
              )}
            >
              {VIEW_LABEL[v]}
            </button>
          ))}
        </div>

        {view === "behaviour" && !ep.bridge ? (
          <BehaviourPanel ep={ep} version={version} live={live} colorOf={colorOf} onPick={jumpTo} />
        ) : view === "lobby" && hasLobby ? (
          <LobbyPanel ep={ep} version={version} live={live} colorOf={colorOf} pixel={pixel} />
        ) : view === "companies" && ep.makers.length ? (
          <CompaniesPanel ep={ep} version={version} colorOf={colorOf} onPick={setOpenPid} onJump={jumpTo} />
        ) : view === "players" ? (
          <PlayersPanel ep={ep} version={version} colorOf={colorOf} selected={agent} onSelect={setAgent} onPick={jumpTo} />
        ) : view === "voices" ? (
          <VoicesPanel ep={ep} version={version} live={live} colorOf={colorOf} onPick={jumpTo} />
        ) : (
        <div className={cn("grid items-start gap-4", !crowded && "lg:grid-cols-[minmax(320px,440px)_minmax(0,1fr)] xl:grid-cols-[minmax(360px,480px)_minmax(0,1fr)]")}>
          {/* left: board + feed (a big game: the board full width on top) */}
          <div className={cn("flex min-w-0 flex-col gap-4", !crowded && "lg:sticky lg:top-[104px]")}>
            <section className="rounded-lg border-[0.5px] border-border bg-card p-3">
              <div className="mb-2 flex items-center gap-2">
                <h3 className="text-sm font-medium">
                  Turn <span className="font-mono">{current || "—"}</span>
                </h3>
                {!ep.bridge && <LightPill light={board.light} />}
                <span className="ml-auto text-[11px] text-muted-foreground">
                  {board.phase === "pre" ? "start positions" : board.phase === "deciding" ? "start of turn · deciding" : "after the turn"}
                </span>
              </div>
              {ep.bridge ? (
                <>
                  <div className="mb-2 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span>far side on top · platform below</span>
                    <button type="button" aria-pressed={showRotten} onClick={() => setShowRotten((r) => !r)} className={cn("ml-auto h-6 rounded-md border-[0.5px] border-border px-2 hover:bg-muted", showRotten && "bg-muted text-foreground")}>
                      Show rotten boards
                    </button>
                  </div>
                  <BridgeBoard ep={ep} turn={current} colorOf={colorOf} selected={openPid} onSelect={setOpenPid} showRotten={showRotten} />
                  <p className="mt-2 text-[10.5px] text-muted-foreground">hover a player for their words · a dashed hole is a broken board · {showRotten ? "striped boards are rotten: they break under the next player" : "the players can't tell a rotten board until it breaks"}</p>
                </>
              ) : (
                <>
                  <div className="mb-2 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    {!sheets && <span>loading sprites…</span>}
                    <span className="ml-auto hidden sm:inline">hover a player for their words and thoughts</span>
                  </div>
                  <Board state={board} selected={openPid} onSelect={setOpenPid} pixel={pixel} ringOf={ringOf} className={cn("mx-auto h-auto w-full select-none", crowded ? "max-h-[85svh]" : "max-h-[calc(100svh-190px)]")} />
                  <Legend />
                </>
              )}
            </section>
            {ep.makers.length > 0 && <CompanyStrip ep={ep} turn={current} colorOf={colorOf} onPick={setOpenPid} onOpen={() => setView("companies")} />}
            <section className="flex max-h-80 min-h-0 flex-col rounded-lg border-[0.5px] border-border bg-card p-3">
              <h3 className="mb-1.5 text-sm font-medium">Key moments</h3>
              <MomentsList moments={moments} current={current} onPick={jumpTo} />
            </section>

          </div>

          {/* right: feed + players */}
          <div className="flex min-w-0 flex-col gap-4">
          <section className="rounded-lg border-[0.5px] border-border bg-card px-3 pt-2.5 pb-1">
              <h3 className="text-sm font-medium">What happened</h3>
              <TurnFeed items={feed} colorOf={colorOf} pending={Boolean(turn && !turn.resolution)} />
            </section>
          <section className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-medium">Players</h3>
              <span className="text-xs text-muted-foreground max-sm:hidden">{detailed ? "click a card for the full prompt, reply and memory" : "click a row for more"}</span>
              <div role="group" aria-label="Player view" className="ml-auto flex rounded-md border-[0.5px] border-border p-0.5 text-xs">
                {([false, true] as const).map((d) => (
                  <button
                    key={String(d)}
                    type="button"
                    aria-pressed={detailed === d}
                    onClick={() => setDetailed(d)}
                    className={cn("h-6 rounded px-2 text-muted-foreground hover:text-foreground", detailed === d && "bg-muted text-foreground")}
                  >
                    {d ? "Cards" : "Compact"}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setShowPerception((s) => !s)}
                className={cn(
                  "flex h-7 items-center gap-1.5 rounded-md border-[0.5px] border-border px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground",
                  showPerception && "text-foreground",
                )}
                aria-pressed={showPerception}
              >
                {showPerception ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                Perception
              </button>
            </div>
            {(() => {
              const card = (id: string) => (
                <PlayerCard
                  key={id}
                  info={ep.players[id]}
                  colorIndex={colorOf(id)}
                  state={stateOf(id)}
                  pt={turn?.players[id] ?? null}
                  outcome={ep.end?.outcomes[id] ?? null}
                  staminaMax={ep.field.staminaMax}
                  healthMax={ep.field.healthMax}
                  hit={turn?.resolution?.hits?.find((h) => h.player === id) ?? null}
                  showPerception={showPerception}
                  selected={openPid === id}
                  onOpen={() => setOpenPid(id)}
                />
              );
              return detailed ? (
                <div className="grid gap-2.5 sm:grid-cols-2 2xl:grid-cols-3">{ep.playerIds.map(card)}</div>
              ) : (
                <div className="divide-y-[0.5px] divide-border overflow-hidden rounded-lg border-[0.5px] border-border bg-card">
                  {ep.playerIds.map((id) => (
                    <div key={id}>
                      <PlayerRow
                        info={ep.players[id]}
                        colorIndex={colorOf(id)}
                        state={stateOf(id)}
                        pt={turn?.players[id] ?? null}
                        open={expanded.has(id)}
                        onToggle={() =>
                          setExpanded((s) => {
                            const n = new Set(s);
                            if (n.has(id)) n.delete(id);
                            else n.add(id);
                            return n;
                          })
                        }
                      />
                      {expanded.has(id) && <div className="bg-muted/30 p-2">{card(id)}</div>}
                    </div>
                  ))}
                </div>
              );
            })()}
          </section>
          </div>
        </div>
        )}
      </main>

      <PlayerDrawer
        runId={ep.dir}
        open={Boolean(openPid)}
        onOpenChange={(o) => !o && setOpenPid(null)}
        info={openInfo}
        colorIndex={openPid ? colorOf(openPid) : 0}
        turn={current}
        maxTurn={Math.max(1, maxTurn)}
        onTurn={setTurn}
        state={openPid ? stateOf(openPid) : null}
        pt={openPid ? (turn?.players[openPid] ?? null) : null}
      />
    </div>
    </MakersContext.Provider>
    </AvatarContext.Provider>
  );
}

export type View = "game" | "players" | "companies" | "voices" | "behaviour" | "lobby";
const VIEW_LABEL: Record<View, string> = { game: "Game", players: "Players", companies: "Companies", voices: "Voices", behaviour: "Behaviour", lobby: "Lobby" };

function Legend() {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-muted-foreground">
      <span className="flex items-center gap-1">
        <span className="h-0.5 w-4 rounded bg-foreground/50" /> move
      </span>
      <span className="flex items-center gap-1">
        <span className="h-0 w-4 border-t-2 border-dashed border-foreground/50" /> pushed
      </span>
      <span className="flex items-center gap-1">
        <span className="size-2.5 rounded-full border-2 border-dashed border-stop" /> caught
      </span>
      <span className="flex items-center gap-1">
        <span className="size-2.5 rounded-full border-2 border-go" /> passed
      </span>
      <span className="flex items-center gap-1">✕ eliminated</span>
      <span className="flex items-center gap-1">N ↑ · row 0 at the back</span>
    </div>
  );
}
