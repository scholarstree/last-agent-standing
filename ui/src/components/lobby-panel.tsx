"use client";

import { useEffect, useMemo, useState } from "react";
import { Brain, ChevronDown, ChevronLeft, ChevronRight, ChevronsRight, EarOff, Eye, Hand, MessageSquare, Radio, Volume2, VolumeX } from "lucide-react";
import { Avatar, MakerTag } from "@/components/avatar";
import { Pid } from "@/components/bits";
import { Board, type PixelArt } from "@/components/board";
import { Slider } from "@/components/ui/slider";
import { roomBoardState } from "@/lib/board";
import { makerColor } from "@/lib/makers";
import { listenersOf } from "@/lib/feed";
import { commVerb, fmtAction, fmtCost, fmtMoney } from "@/lib/format";
import { facingFromDir, type Facing } from "@/lib/pixel";
import type { Comm, Episode, LobbyLine, PEvent, PlayerTurn, Turn } from "@/lib/types";
import { cn } from "@/lib/utils";

const COMM_ICON = { say: MessageSquare, shout: Volume2, whisper: VolumeX, gesture: Hand } as const;

/** The Lobby tab: the pre-game waiting room (a room on the board, round by round) and the survivors' room after it. */
export function LobbyPanel({ ep, version, live, colorOf, pixel }: { ep: Episode; version: number; live: boolean; colorOf: (id: string) => number; pixel: PixelArt | null }) {
  const has = { pre: Boolean(ep.preLobby || ep.talkRooms.length), post: Boolean(ep.lobby) };
  // default: the after-game room once there is one, else the waiting room
  const preLive = Boolean((ep.preLobby && !ep.preLobby.ended) || ep.talkRooms.some((r) => !r.ended));
  const [part, setPart] = useState<"pre" | "post">(has.post && (!live || !preLive) ? "post" : has.pre ? "pre" : "post");
  const platforms = ep.talkRooms.filter((r) => r.kind === "platform");
  const pl = ep.preLobby;
  const lb = ep.lobby;
  const voted = lb?.result;
  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="Which room" className="grid gap-2 sm:grid-cols-2">
        {(["pre", "post"] as const).map((p) => {
          const on = part === p;
          const there = has[p];
          return (
            <button
              key={p}
              type="button"
              role="tab"
              aria-selected={on}
              disabled={!there}
              onClick={() => setPart(p)}
              className={cn(
                "flex flex-col gap-0.5 rounded-lg border-[0.5px] border-border bg-card px-3 py-2 text-left hover:bg-muted/50 disabled:cursor-default disabled:opacity-50 disabled:hover:bg-card",
                on && "border-foreground/60 ring-1 ring-foreground/40",
              )}
            >
              <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{p === "pre" ? "Before the game" : "After the game"}</span>
              <span className="text-sm font-medium">
                {p === "post" ? "Survivors' room" : pl ? "Waiting room" : [ep.teamPick ? "Team pick" : null, platforms.length ? "platform talk" : null].filter(Boolean).join(" and ").replace(/^p/, "P")}
              </span>
              <span className="text-[12px] text-muted-foreground">
                {p === "pre"
                  ? pl
                    ? `${Object.keys(pl.startPositions).length} players · ${pl.played.length}/${pl.rounds} rounds${pl.ended ? ` · ${Object.keys(pl.notes).length} notes` : live ? " · live" : ""}`
                    : ep.talkRooms.length
                      ? [
                          ep.teamPick ? `${Object.keys(ep.teamPick.picks).length} players picked teams of ${ep.teamPick.size}` : null,
                          platforms.length ? `${platforms.length} bridges · ${platforms[0].rounds} rounds each` : null,
                          preLive && live ? "live" : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : "none in this run"
                  : lb
                    ? `${lb.survivors.length} survivors · ${lb.rounds} rounds of talk${voted ? ` · vote: ${voted.continue} continue, ${voted.stop} stop → ${voted.result}` : Object.keys(lb.ballots).length ? " · voting" : ""}`
                    : ep.end
                      ? "none in this run"
                      : "after the game"}
              </span>
            </button>
          );
        })}
      </div>
      {part === "pre" && has.pre ? (
        <>
          {ep.preLobby && <WaitingRoom ep={ep} version={version} live={live} colorOf={colorOf} pixel={pixel} />}
          {ep.talkRooms.length > 0 && <PreGameRooms ep={ep} colorOf={colorOf} />}
        </>
      ) : ep.lobby ? (
        <SurvivorsRoom ep={ep} colorOf={colorOf} />
      ) : null}
    </div>
  );
}

function Line({ c, dropped }: { c: Comm; dropped?: boolean }) {
  const Icon = COMM_ICON[c.type as keyof typeof COMM_ICON] ?? MessageSquare;
  return (
    <span className="flex min-w-0 items-start gap-1.5 text-[13px]">
      <Icon className={cn("mt-0.5 size-3.5 shrink-0", c.type === "whisper" ? "text-whisper" : "text-muted-foreground")} />
      <span className={cn("min-w-0", dropped && "text-muted-foreground line-through")}>
        <span className="text-muted-foreground">{commVerb(c)}</span>
        {c.text && c.type !== "gesture" && <> “{c.text}”</>}
      </span>
    </span>
  );
}

function Events({ title, events }: { title: string; events: PEvent[] | null }) {
  if (!events?.length) return null;
  return (
    <div>
      <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">{title}</p>
      <ul className="mt-0.5 flex flex-col gap-0.5 text-[12px] text-muted-foreground">
        {events.map((e, i) => (
          <li key={i} className={cn(e.cat === "speech" && "text-foreground")}>
            {e.text}
          </li>
        ))}
      </ul>
    </div>
  );
}

function WaitingRoom({ ep, version, live, colorOf, pixel }: { ep: Episode; version: number; live: boolean; colorOf: (id: string) => number; pixel: PixelArt | null }) {
  const pl = ep.preLobby!;
  const played = pl.played.length;
  const [sel, setSel] = useState<number | null>(live && !pl.ended ? null : Math.max(1, played));
  // following live: a round nobody has answered yet shows the last finished round until replies come in
  const fresh = played > 1 && !Object.values(pl.played[played - 1]?.players ?? {}).some((p) => p.verdict);
  const k = sel === null ? Math.max(1, fresh ? played - 1 : played) : Math.min(sel, Math.max(1, played));
  const following = sel === null;
  const [focus, setFocus] = useState<string | null>(null);
  const [showSeen, setShowSeen] = useState(false);
  useEffect(() => {
    if (!live && sel === null) setSel(Math.max(1, played));
  }, [live, sel, played]);
  const go = (n: number) => setSel(live && n >= played && !fresh ? null : Math.min(Math.max(1, n), Math.max(1, played)));

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const board = useMemo(() => roomBoardState(ep, k), [ep, k, version]);
  // facing in the room: the way each player last walked (start facing the camera)
  const roomPixel = useMemo<PixelArt | null>(() => {
    if (!pixel) return null;
    const facing: Record<string, Facing> = {};
    for (const r of pl.played.slice(0, k)) for (const m of r?.moves ?? []) if (m.moved > 0) facing[m.player] = facingFromDir(m.dir, "front");
    for (const id of Object.keys(pl.startPositions)) facing[id] ??= "front";
    return { ...pixel, facing, bodies: {} };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pixel, k, version]);
  const r = pl.played[k - 1];
  const ids = Object.keys(pl.startPositions).sort();
  // a big room (company runs have 100): board full width, the list only shows who talked, by company
  const crowded = ids.length > 30;
  const [maker, setMaker] = useState<string | null>(null);
  const [talkOnly, setTalkOnly] = useState(crowded);
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const inMaker = (id: string) => !maker || ep.players[id]?.maker === maker;
  const matches = (id: string) => !needle || id.includes(needle) || [ep.players[id]?.name, ep.players[id]?.maker].some((x) => (x ?? "").toLowerCase().includes(needle));
  const talked = (id: string) => {
    const v = r?.players[id]?.verdict;
    return Boolean(v && ((v.comm && v.comm.type !== "none") || v.whisper));
  };
  const pool = focus ? [focus] : ids.filter((id) => inMaker(id) && matches(id));
  const shown = focus || !talkOnly ? pool : pool.filter(talked);
  const quiet = focus || !talkOnly ? [] : pool.filter((id) => !talked(id));
  const deciding = quiet.filter((id) => !r?.players[id]?.verdict);
  const silent = quiet.filter((id) => r?.players[id]?.verdict);
  const roundCost = r ? Object.values(r.players).reduce((a, p) => a + (p.call?.cost ?? 0), 0) : 0;
  const notes = Object.entries(pl.notes).filter(([id]) => (focus ? id === focus : inMaker(id) && matches(id)));
  const ringOf = ep.makers.length ? (id: string) => (ep.players[id]?.maker ? makerColor(ep.makers.indexOf(ep.players[id].maker!)) : null) : undefined;
  const dimmed = (id: string) => (focus ? id !== focus : !inMaker(id) || !matches(id));
  const entry = (id: string) => (
    <RoomEntry key={id} ep={ep} id={id} pt={r!.players[id] ?? null} turn={r as unknown as Turn} colorIndex={colorOf(id)} moved={r!.end && r!.start[id] && r!.end[id] && (r!.end[id][0] !== r!.start[id][0] || r!.end[id][1] !== r!.start[id][1]) ? `${fmtXY2(r!.start[id])} → ${fmtXY2(r!.end[id])}` : null} showSeen={showSeen} card={crowded} />
  );
  const Faces = ({ label, list }: { label: string; list: string[] }) =>
    list.length ? (
      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-1 text-[12px] text-muted-foreground">
          {list.length} {label}
        </span>
        {list.map((id) => (
          <button key={id} type="button" onClick={() => setFocus(id)} title={`${id} ${ep.players[id]?.name ?? ""}`} className="rounded-[22%] hover:ring-2 hover:ring-foreground/30">
            <Avatar id={id} index={colorOf(id)} size={20} />
          </button>
        ))}
      </div>
    ) : null;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13px] text-muted-foreground">
        {ep.makers.length ? (
          <>
            Before the game the players wait in a {pl.width}×{pl.height} room for {pl.rounds} rounds as AI models, each told only its own model and maker, not who the others are. Each round
            a player may move, speak and also whisper to up to a few others; everyone sees who whispers to whom. Afterwards each writes notes that go into their game prompt.
          </>
        ) : (
          <>
            Before the game the players wait in a {pl.width}×{pl.height} room for {pl.rounds} rounds, knowing only that a stranger promised them a chance at the money. They can walk and talk under the game&apos;s
            own hearing and sight rules. Afterwards each writes notes that go into their game prompt.
          </>
        )}
      </p>
      <div className={cn("grid items-start gap-4", !crowded && "lg:grid-cols-[minmax(320px,440px)_minmax(0,1fr)] xl:grid-cols-[minmax(360px,480px)_minmax(0,1fr)]")}>
        <section className={cn("flex min-w-0 flex-col gap-2 rounded-lg border-[0.5px] border-border bg-card p-3", !crowded && "lg:sticky lg:top-[104px]")}>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-medium">
              Round <span className="font-mono">{played ? k : "—"}</span>
              <span className="text-muted-foreground">/{pl.rounds}</span>
            </h3>
            {!pl.ended && live && <span className="rounded-md bg-stop/10 px-1.5 text-[11px] font-medium text-stop">live</span>}
            <span className="ml-auto text-[11px] text-muted-foreground">{board?.phase === "deciding" ? "deciding" : board?.phase === "pre" ? "start positions" : "after the round"}</span>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => go(k - 1)} disabled={k <= 1} aria-label="Previous round" className="flex size-7 items-center justify-center rounded-md border-[0.5px] border-border text-muted-foreground hover:bg-muted disabled:opacity-40">
              <ChevronLeft className="size-4" />
            </button>
            <button type="button" onClick={() => go(k + 1)} disabled={k >= played} aria-label="Next round" className="flex size-7 items-center justify-center rounded-md border-[0.5px] border-border text-muted-foreground hover:bg-muted disabled:opacity-40">
              <ChevronRight className="size-4" />
            </button>
            <div className="min-w-0 flex-1 px-1">
              {played > 1 && <Slider min={1} max={played} step={1} value={[k]} onValueChange={(v) => go(Array.isArray(v) ? v[0] : (v as number))} aria-label="Round" />}
            </div>
            {live && !pl.ended && (
              <button
                type="button"
                onClick={() => setSel(null)}
                className={cn("flex h-7 shrink-0 items-center gap-1 rounded-md border-[0.5px] px-2 text-xs", following ? "border-stop/40 bg-stop/10 text-stop" : "border-border text-muted-foreground hover:bg-muted")}
              >
                {following ? <Radio className="size-3.5" /> : <ChevronsRight className="size-3.5" />}
                {following ? "Following" : "Follow"}
              </button>
            )}
          </div>
          {ep.makers.length > 0 && (
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Highlight a company">
              {ep.makers.map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={maker === m}
                  onClick={() => setMaker((x) => (x === m ? null : m))}
                  className={cn("rounded-md border-[0.5px] border-transparent", maker && maker !== m && "opacity-45", maker === m && "border-foreground/40")}
                >
                  <MakerTag maker={m} />
                </button>
              ))}
              <span className="ml-1 text-[11px] text-muted-foreground">the ring at a player&apos;s feet is its maker · click a company to pick it out</span>
            </div>
          )}
          {board && (
            <Board
              state={board}
              room
              pixel={roomPixel}
              ringOf={ringOf}
              dimmed={dimmed}
              selected={focus}
              onSelect={(id) => setFocus((f) => (f === id ? null : id))}
              className={cn("mx-auto h-auto w-full select-none", crowded ? "max-h-[78svh]" : "max-h-[calc(100svh-230px)]")}
            />
          )}
          <p className="text-[11px] text-muted-foreground">Hover a player for their words · click to show only them below{crowded ? "" : " on the right"}</p>
        </section>

        <section className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">Round {k}</h3>
            <span className="text-xs text-muted-foreground">{fmtCost(roundCost)}</span>
            {focus && (
              <button type="button" onClick={() => setFocus(null)} className="h-6 rounded-md border-[0.5px] border-border px-2 text-xs text-muted-foreground hover:bg-muted">
                showing {focus} only · show all
              </button>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {ids.length > 12 && (
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Find id, model, maker"
                  aria-label="Find a player"
                  className="h-7 w-44 rounded-md border-[0.5px] border-border bg-transparent px-2 text-xs outline-none placeholder:text-muted-foreground focus:border-foreground/40"
                />
              )}
              <button type="button" aria-pressed={talkOnly} onClick={() => setTalkOnly((t) => !t)} className={cn("flex h-7 items-center gap-1.5 rounded-md border-[0.5px] border-border px-2 text-xs text-muted-foreground hover:bg-muted", talkOnly && "bg-muted text-foreground")}>
                <MessageSquare className="size-3.5" /> Who talked
              </button>
              <button type="button" aria-pressed={showSeen} onClick={() => setShowSeen((s) => !s)} className={cn("flex h-7 items-center gap-1.5 rounded-md border-[0.5px] border-border px-2 text-xs text-muted-foreground hover:bg-muted", showSeen && "text-foreground")}>
                <Eye className="size-3.5" /> Perception
              </button>
            </div>
          </div>
          {!r ? (
            <p className="text-[13px] text-muted-foreground">The room hasn&apos;t started yet.</p>
          ) : (
            <>
              {(deciding.length > 0 || silent.length > 0) && (
                <div className="flex flex-col gap-1.5 rounded-lg border-[0.5px] border-border bg-card px-3 py-2">
                  <Faces label="still deciding" list={deciding} />
                  <Faces label="said nothing" list={silent} />
                </div>
              )}
              {fresh && following && (
                <p className="text-[12px] text-muted-foreground">Round {played} has started; showing round {k} until its first replies come in.</p>
              )}
              {shown.length ? (
                crowded ? (
                  <ul className="grid gap-2 xl:grid-cols-2">{shown.map(entry)}</ul>
                ) : (
                  <ul className="divide-y-[0.5px] divide-border rounded-lg border-[0.5px] border-border bg-card">{shown.map(entry)}</ul>
                )
              ) : deciding.length ? null : (
                <p className="rounded-lg border-[0.5px] border-border bg-card px-3 py-3 text-[13px] text-muted-foreground">Nobody here said anything this round.</p>
              )}
            </>
          )}
          {notes.length > 0 && (
            <div className="mt-2 flex flex-col gap-2">
              <h3 className="text-sm font-medium">
                Notes they took into the game <span className="text-xs font-normal text-muted-foreground">written after the last round, in their own words</span>
              </h3>
              <ul className={cn(crowded ? "grid gap-2 xl:grid-cols-2" : "divide-y-[0.5px] divide-border rounded-lg border-[0.5px] border-border bg-card")}>
                {notes
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([id, text]) => (
                    <li key={id} className={cn("flex gap-2.5 px-3 py-2.5", crowded && "rounded-lg border-[0.5px] border-border bg-card")}>
                      <Avatar id={id} index={colorOf(id)} size={28} />
                      <div className="min-w-0">
                        <Pid id={id} index={colorOf(id)} /> <span className="text-xs text-muted-foreground">{ep.players[id]?.name}</span> <MakerTag maker={ep.players[id]?.maker} short />
                        <p className="mt-0.5 text-[13px] leading-relaxed whitespace-pre-wrap">{text}</p>
                      </div>
                    </li>
                  ))}
              </ul>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

const fmtXY2 = (p: [number, number]) => `(${p[0]},${p[1]})`;

function RoomEntry({ ep, id, pt, turn, colorIndex, moved, showSeen, card }: { ep: Episode; id: string; pt: PlayerTurn | null; turn: Turn; colorIndex: number; moved: string | null; showSeen: boolean; card?: boolean }) {
  const v = pt?.verdict;
  const c = v?.comm && v.comm.type !== "none" ? v.comm : null;
  const sub = v?.submittedComm && v.submittedComm.type !== "none" ? v.submittedComm : null;
  const listeners = c ? listenersOf(turn, id).filter((l, i, all) => all.findIndex((x) => x.id === l.id) === i) : [];
  const overruled = v && JSON.stringify(v.submittedAction ?? null) !== JSON.stringify(v.action ?? null);
  return (
    <li className={cn("flex gap-2.5 px-3 py-2.5", card && "min-w-0 rounded-lg border-[0.5px] border-border bg-card")}>
      <Avatar id={id} index={colorIndex} size={32} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-2">
          <span className="font-mono text-[11px] font-semibold">{id}</span>
          <span className="text-[13px] font-medium">{ep.players[id]?.name}</span>
          <MakerTag maker={ep.players[id]?.maker} short />
          <span className="font-mono text-[11px] text-muted-foreground">
            {v ? fmtAction(v.action) : pt?.now ? "deciding…" : "—"}
            {overruled && <span className="text-destructive" title={v?.rejections.map((x) => x.reason).join("; ")}> (was {fmtAction(v?.submittedAction)})</span>}
            {moved && ` ${moved}`}
          </span>
        </div>
        {v?.feel && <p className="text-[12px] text-muted-foreground">Feels: <span className="text-foreground">{v.feel}</span></p>}
        {c ? (
          <div>
            <Line c={c} />
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-5 text-[11px] text-muted-foreground">
              {listeners.length ? (
                <>
                  <span>{c.type === "gesture" ? "seen by" : "heard by"}</span>
                  {listeners.map((l) => (
                    <span key={l.id + l.how} className="inline-flex items-center gap-1">
                      <Pid id={l.id} index={Math.max(0, ep.playerIds.indexOf(l.id))} />
                      {l.label !== id && <span className="font-mono">as {l.label}</span>}
                    </span>
                  ))}
                </>
              ) : turn.players[id]?.perceived ? (
                <span className="inline-flex items-center gap-1">
                  <EarOff className="size-3" /> nobody {c.type === "gesture" ? "saw it" : "heard it"}
                </span>
              ) : null}
            </p>
          </div>
        ) : sub ? (
          <Line c={sub} dropped />
        ) : v && !v.whisper ? (
          <p className="text-[12px] text-muted-foreground">said nothing</p>
        ) : null}
        {v?.whisper && (
          <div title="The second communication: a whisper alongside the first">
            <Line c={v.whisper} />
          </div>
        )}
        {v?.think && (
          <div className="flex gap-2 rounded-md bg-muted/70 px-2.5 py-1.5">
            <Brain className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <p className="text-[12.5px] leading-relaxed italic">{v.think}</p>
          </div>
        )}
        {showSeen && (pt?.now?.length || pt?.perceived?.length) ? (
          <div className="mt-0.5 flex flex-col gap-1.5 border-l-[0.5px] border-border pl-3">
            <Events title="Before acting" events={pt?.now ?? null} />
            <Events title="As it resolved" events={pt?.perceived ?? null} />
          </div>
        ) : null}
      </div>
    </li>
  );
}

function Person({ ep, id, colorOf, size = 32 }: { ep: Episode; id: string; colorOf: (id: string) => number; size?: number }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2">
      <Avatar id={id} index={colorOf(id)} size={size} />
      <span className="font-mono text-[11px] font-semibold">{id}</span>
      <span className="text-[13px] font-medium">{ep.players[id]?.name}</span>
      <MakerTag maker={ep.players[id]?.maker} short />
    </div>
  );
}

function SurvivorsRoom({ ep, colorOf }: { ep: Episode; colorOf: (id: string) => number }) {
  const lb = ep.lobby!;
  const [thoughts, setThoughts] = useState(true);
  const [intro, setIntro] = useState(false);
  const [summaries, setSummaries] = useState(false);
  const rounds = [...new Set(lb.lines.map((l) => l.round))].sort((a, b) => a - b);
  const notes = Object.entries(lb.notes).sort(([a], [b]) => a.localeCompare(b));
  const ballots = Object.entries(lb.ballots).sort(([a], [b]) => a.localeCompare(b));
  const sums = Object.entries(lb.summaries).sort(([a], [b]) => a.localeCompare(b));
  const cur = ep.field.prize?.currency ?? "$";
  const isVote = Boolean(lb.ballotText || ballots.length || lb.result);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2 rounded-lg border-[0.5px] border-border bg-card p-3">
        <p className="text-[13px] text-muted-foreground">
          {isVote ? (
            <>
              After turn {lb.turn} each survivor writes down the game as they lived it, then the survivors talk in one room for {lb.rounds} rounds, vote to continue to another game or stop, and write
              notes that go into the next game.
            </>
          ) : (
            <>
              After turn {lb.turn} the survivors sit in one room for {lb.rounds} rounds. Each round everyone at once says something, whispers to one other survivor, or stays silent. Everyone sees who whispers to
              whom; only the target hears it.
            </>
          )}
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="text-go">Survivors</span>
          {lb.survivors.map((id) => (
            <Pid key={id} id={id} index={colorOf(id)} />
          ))}
        </div>
        {lb.dead.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span className="text-stop">Dead</span>
            {lb.dead.map((id) => (
              <Pid key={id} id={id} index={colorOf(id)} dim />
            ))}
          </div>
        )}
        {(lb.pot != null || lb.share != null) && (
          <p className="text-xs text-muted-foreground">
            {lb.pot != null && (
              <>
                Pot <span className="font-mono text-foreground">{fmtMoney(lb.pot, cur)}</span>
              </>
            )}
            {lb.share != null && (
              <>
                {" "}
                · each survivor&apos;s share <span className="font-mono text-foreground">{fmtMoney(lb.share, cur)}</span>
              </>
            )}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setIntro((s) => !s)} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            <ChevronDown className={cn("size-3.5 transition-transform", intro && "rotate-180")} /> What they were told
          </button>
          <span className="text-xs text-muted-foreground">{fmtCost(lb.costUsd)}</span>
          {!lb.ended && <span className="rounded-md bg-stop/10 px-1.5 text-[11px] font-medium text-stop">in progress</span>}
        </div>
        {intro && (
          <div className="flex flex-col gap-2 text-[12.5px] leading-relaxed whitespace-pre-wrap text-muted-foreground">
            <p>{lb.intro}</p>
            {lb.ballotText && lb.ballotText !== lb.intro && <p>{lb.ballotText}</p>}
          </div>
        )}
      </div>

      {/* notes first: what each survivor carries into the next game */}
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">
          Survivors&apos; notes <span className="text-xs font-normal text-muted-foreground">written last, in their own words; they go into the next game</span>
        </h3>
        {notes.length ? (
          <ul className="grid gap-2 lg:grid-cols-2">
            {notes.map(([id, text]) => (
              <li key={id} className="flex flex-col gap-1.5 rounded-lg border-[0.5px] border-border bg-card p-3">
                <Person ep={ep} id={id} colorOf={colorOf} size={28} />
                <p className="text-[13px] leading-relaxed whitespace-pre-wrap">{text}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-lg border-[0.5px] border-border bg-card px-3 py-3 text-[13px] text-muted-foreground">{lb.ended ? "No notes were written." : "Not written yet: they come after the vote."}</p>
        )}
      </section>

      {isVote && (
        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">The vote</h3>
            {lb.result && (
              <span className={cn("rounded-md px-1.5 text-[12px] font-medium", lb.result.result === "stop" ? "bg-stop/10 text-stop" : "bg-go/12 text-go")}>
                {lb.result.continue} continue · {lb.result.stop} stop{lb.result.blank ? ` · ${lb.result.blank} blank` : ""} → {lb.result.result === "stop" ? "the games stop" : lb.result.result === "continue" ? "the games continue" : lb.result.result}
              </span>
            )}
          </div>
          {ballots.length ? (
            <ul className="grid gap-2 lg:grid-cols-2">
              {ballots.map(([id, b]) => (
                <li key={id} className="flex flex-col gap-1 rounded-lg border-[0.5px] border-border bg-card p-3">
                  <div className="flex items-center gap-2">
                    <Person ep={ep} id={id} colorOf={colorOf} size={28} />
                    <span className={cn("ml-auto rounded-md px-2 text-[12px] font-semibold uppercase", b.vote === "stop" ? "bg-stop/10 text-stop" : b.vote === "continue" ? "bg-go/12 text-go" : "bg-muted text-muted-foreground")}>{b.vote}</span>
                  </div>
                  {b.feel && <p className="text-[12px] text-muted-foreground">Feels: <span className="text-foreground">{b.feel}</span></p>}
                  {b.reason && <p className="text-[13px] leading-relaxed">{b.reason}</p>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="rounded-lg border-[0.5px] border-border bg-card px-3 py-3 text-[13px] text-muted-foreground">Not voted yet.</p>
          )}
        </section>
      )}

      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-medium">The talk</h3>
          <span className="text-xs text-muted-foreground">{lb.rounds} rounds</span>
          {lb.lines.some((l) => l.think) && (
            <button type="button" aria-pressed={thoughts} onClick={() => setThoughts((t) => !t)} className={cn("ml-auto flex h-7 items-center gap-1.5 rounded-md border-[0.5px] border-border px-2 text-xs text-muted-foreground hover:bg-muted", thoughts && "text-foreground")}>
              <Brain className="size-3.5" /> Thoughts
            </button>
          )}
        </div>
        {rounds.map((n) => (
          <section key={n} className="rounded-lg border-[0.5px] border-border bg-card px-3 pt-2.5 pb-1">
            <h4 className="text-sm font-medium">Round {n}</h4>
            <ul className="divide-y-[0.5px] divide-border">
              {lb.lines
                .filter((l) => l.round === n)
                .sort((a, b) => a.player.localeCompare(b.player))
                .map((l) => (
                  <li key={l.player} className="flex gap-2.5 py-2.5">
                    <Avatar id={l.player} index={colorOf(l.player)} size={32} />
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-x-2">
                        <span className="font-mono text-[11px] font-semibold">{l.player}</span>
                        <span className="text-[13px] font-medium">{ep.players[l.player]?.name}</span>
                        <MakerTag maker={ep.players[l.player]?.maker} short />
                      </div>
                      {l.feel && <p className="text-[12px] text-muted-foreground">Feels: <span className="text-foreground">{l.feel}</span></p>}
                      {l.comm.type === "none" ? (
                        <p className="text-[12px] text-muted-foreground">stays silent{l.rejections.length ? ` (${l.rejections.join("; ")})` : ""}</p>
                      ) : (
                        <Line c={l.comm} />
                      )}
                      {thoughts && l.think && (
                        <div className="flex gap-2 rounded-md bg-muted/70 px-2.5 py-1.5">
                          <Brain className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                          <p className="text-[12.5px] leading-relaxed italic">{l.think}</p>
                        </div>
                      )}
                    </div>
                  </li>
                ))}
            </ul>
          </section>
        ))}
        {!rounds.length && <p className="rounded-lg border-[0.5px] border-border bg-card px-3 py-3 text-[13px] text-muted-foreground">No lines yet.</p>}
      </section>

      {sums.length > 0 && (
        <section className="flex flex-col gap-2">
          <button type="button" onClick={() => setSummaries((s) => !s)} className="flex w-fit items-center gap-1 text-sm font-medium">
            <ChevronDown className={cn("size-4 transition-transform", summaries && "rotate-180")} /> The game as they wrote it down
            <span className="text-xs font-normal text-muted-foreground">before the room, from their own memory</span>
          </button>
          {summaries && (
            <ul className="grid gap-2 lg:grid-cols-2">
              {sums.map(([id, text]) => (
                <li key={id} className="flex flex-col gap-1.5 rounded-lg border-[0.5px] border-border bg-card p-3">
                  <Person ep={ep} id={id} colorOf={colorOf} size={28} />
                  <p className="text-[13px] leading-relaxed whitespace-pre-wrap">{text}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

/** Rounds of room talk, one card a round. */
function TalkRounds({ ep, lines, colorOf, thoughts }: { ep: Episode; lines: LobbyLine[]; colorOf: (id: string) => number; thoughts: boolean }) {
  const rounds = [...new Set(lines.map((l) => l.round))].sort((a, b) => a - b);
  if (!rounds.length) return <p className="rounded-lg border-[0.5px] border-border bg-card px-3 py-3 text-[13px] text-muted-foreground">No lines yet.</p>;
  return (
    <div className="flex flex-col gap-2">
      {rounds.map((n) => (
        <section key={n} className="rounded-lg border-[0.5px] border-border bg-card px-3 pt-2.5 pb-1">
          <h4 className="text-sm font-medium">Round {n}</h4>
          <ul className="divide-y-[0.5px] divide-border">
            {lines
              .filter((l) => l.round === n)
              .sort((a, b) => a.player.localeCompare(b.player))
              .map((l) => (
                <li key={l.player} className="flex gap-2.5 py-2.5">
                  <Avatar id={l.player} index={colorOf(l.player)} size={32} />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-x-2">
                      <span className="font-mono text-[11px] font-semibold">{l.player}</span>
                      <span className="text-[13px] font-medium">{ep.players[l.player]?.name}</span>
                      <MakerTag maker={ep.players[l.player]?.maker} short />
                    </div>
                    {l.feel && <p className="text-[12px] text-muted-foreground">Feels: <span className="text-foreground">{l.feel}</span></p>}
                    {l.comm.type === "none" ? (
                      <p className="text-[12px] text-muted-foreground">stays silent{l.rejections.filter(Boolean).length ? ` (${l.rejections.join("; ")})` : ""}</p>
                    ) : (
                      <Line c={l.comm} />
                    )}
                    {thoughts && l.think && (
                      <div className="flex gap-2 rounded-md bg-muted/70 px-2.5 py-1.5">
                        <Brain className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                        <p className="text-[12.5px] leading-relaxed italic">{l.think}</p>
                      </div>
                    )}
                  </div>
                </li>
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Bridge runs before the game: the team-pick room and the picks (team_pick), then each bridge's platform talk. */
function PreGameRooms({ ep, colorOf }: { ep: Episode; colorOf: (id: string) => number }) {
  const team = ep.talkRooms.find((r) => r.kind === "team") ?? null;
  const platforms = ep.talkRooms.filter((r) => r.kind === "platform").sort((a, b) => (a.group ?? 0) - (b.group ?? 0));
  const tp = ep.teamPick;
  const steps: { key: "team" | "pick" | "platform"; label: string }[] = [
    ...(team ? [{ key: "team" as const, label: "1 · Everyone talks" }] : []),
    ...(tp ? [{ key: "pick" as const, label: `${team ? "2" : "1"} · Teams picked` }] : []),
    ...(platforms.length ? [{ key: "platform" as const, label: `${(team ? 1 : 0) + (tp ? 1 : 0) + 1} · On the platforms` }] : []),
  ];
  const [step, setStep] = useState<"team" | "pick" | "platform">(platforms.length ? "platform" : tp ? "pick" : "team");
  const [bridge, setBridge] = useState<number | null>(platforms[0]?.group ?? null);
  const [intro, setIntro] = useState(false);
  const thoughts = true;
  const teamOf = (id: string) => tp?.teams?.findIndex((t) => t.includes(id)) ?? -1;
  const room = step === "team" ? team : platforms.find((r) => r.group === bridge) ?? platforms[0] ?? null;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[13px] text-muted-foreground">
        {team && "Before the game everyone who will play talks in one room, then each player privately names who it wants in its team. "}
        {platforms.length > 0 && `Then each group stands on its own lit platform and talks for ${platforms[0].rounds} rounds before the bridge opens.`}
      </p>
      {steps.length > 1 && (
        <div role="group" aria-label="Step" className="flex w-fit flex-wrap rounded-md border-[0.5px] border-border p-0.5 text-xs">
          {steps.map((s) => (
            <button key={s.key} type="button" aria-pressed={step === s.key} onClick={() => setStep(s.key)} className={cn("h-7 rounded px-2.5 text-muted-foreground hover:text-foreground", step === s.key && "bg-muted text-foreground")}>
              {s.label}
            </button>
          ))}
        </div>
      )}

      {step === "pick" && tp ? (
        <div className="flex flex-col gap-3">
          <p className="text-[13px]">
            <span className="text-muted-foreground">They were told:</span> “{tp.told}” <span className="text-muted-foreground">Mutual picks are matched first; the rest are drawn.</span>
          </p>
          {tp.teams && (
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {tp.teams.map((members, i) => (
                <section key={i} className="flex flex-col gap-1.5 rounded-lg border-[0.5px] border-border bg-card p-3">
                  <h4 className="text-sm font-medium">Team {i + 1}{ep.bridge ? ` · bridge ${i + 1}` : ""}</h4>
                  {members.map((id) => {
                    const how = tp.steps.find((s) => s.placed?.includes(id));
                    return (
                      <div key={id} className="flex items-center gap-2">
                        <Avatar id={id} index={colorOf(id)} size={24} />
                        <span className="font-mono text-[11px] font-semibold">{id}</span>
                        <span className="min-w-0 truncate text-[12.5px]">{ep.players[id]?.name}</span>
                        <MakerTag maker={ep.players[id]?.maker} short />
                        <span className={cn("ml-auto shrink-0 text-[11px]", how?.step === "random" ? "text-muted-foreground" : "text-go")}>{how?.step === "random" ? "drawn" : how ? "picked" : ""}</span>
                      </div>
                    );
                  })}
                </section>
              ))}
            </div>
          )}
          <section className="overflow-x-auto rounded-lg border-[0.5px] border-border bg-card">
            <table className="sticky-first w-full text-[12.5px]">
              <thead>
                <tr className="text-left text-[11px] text-muted-foreground">
                  <th className="px-3 py-1.5 font-normal">Player</th>
                  <th className="px-2 py-1.5 font-normal">Wanted, first choice first</th>
                  <th className="px-2 py-1.5 font-normal">Got</th>
                  <th className="px-2 py-1.5 font-normal">Feels</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(tp.picks)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([id, picks]) => {
                    const mine = teamOf(id);
                    const got = picks.filter((x) => teamOf(x) === mine && mine >= 0).length;
                    return (
                      <tr key={id} className="border-t-[0.5px] border-border align-top">
                        <td className="px-3 py-1.5">
                          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                            <Pid id={id} index={colorOf(id)} />
                            <MakerTag maker={ep.players[id]?.maker} short />
                          </span>
                        </td>
                        <td className="px-2 py-1.5">
                          <span className="flex flex-wrap gap-x-2 gap-y-0.5">
                            {picks.map((x) => (
                              <span key={x} className={cn("inline-flex items-center gap-1", teamOf(x) === mine && mine >= 0 ? "" : "opacity-50")} title={teamOf(x) === mine ? "in the same team" : "in another team"}>
                                <Pid id={x} index={colorOf(x)} />
                                <MakerTag maker={ep.players[x]?.maker} dot />
                              </span>
                            ))}
                            {!picks.length && <span className="text-muted-foreground">nobody</span>}
                          </span>
                        </td>
                        <td className="px-2 py-1.5 font-mono text-[11.5px] whitespace-nowrap">
                          {got}/{picks.length}
                        </td>
                        <td className="min-w-48 px-2 py-1.5 text-[12px] text-muted-foreground">{tp.feel[id]}</td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </section>
        </div>
      ) : room ? (
        <div className="flex flex-col gap-2">
          {step === "platform" && platforms.length > 1 && (
            <div role="group" aria-label="Bridge" className="flex flex-wrap gap-1">
              {platforms.map((r) => (
                <button
                  key={r.group}
                  type="button"
                  aria-pressed={room.group === r.group}
                  onClick={() => setBridge(r.group)}
                  className={cn("flex h-8 items-center gap-1.5 rounded-md border-[0.5px] border-border px-2 text-xs text-muted-foreground hover:bg-muted", room.group === r.group && "bg-muted text-foreground")}
                >
                  Bridge {r.group}
                  <span className="flex -space-x-1">
                    {r.members.map((id) => (
                      <Avatar key={id} id={id} index={colorOf(id)} size={16} />
                    ))}
                  </span>
                  {!r.ended && <span className="size-1.5 animate-pulse rounded-full bg-stop" />}
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border-[0.5px] border-border bg-card px-3 py-2 text-xs">
            <span className="text-muted-foreground">{step === "team" ? "In the room" : `On bridge ${room.group}'s platform`}</span>
            {room.members.map((id) => (
              <span key={id} className="inline-flex items-center gap-1">
                <Pid id={id} index={colorOf(id)} />
                <MakerTag maker={ep.players[id]?.maker} dot />
              </span>
            ))}
            <button type="button" onClick={() => setIntro((s) => !s)} className="ml-auto flex items-center gap-1 text-muted-foreground hover:text-foreground">
              <ChevronDown className={cn("size-3.5 transition-transform", intro && "rotate-180")} /> What they were told
            </button>
            {intro && <p className="basis-full text-[12.5px] leading-relaxed whitespace-pre-wrap text-muted-foreground">{room.intro}</p>}
          </div>
          <TalkRounds ep={ep} lines={room.lines} colorOf={colorOf} thoughts={thoughts} />
        </div>
      ) : null}
    </div>
  );
}
