"use client";

import { Avatar, MakerTag } from "@/components/avatar";
import { useMemo, useState } from "react";
import { ArrowUpRight, Brain, Check, ChevronDown, CircleHelp, Clock, Eye, Hand, MessageSquare, Search, Volume2, VolumeX, X } from "lucide-react";
import { LightPill, PlayerStatusTag, ProfileIcon, ProfileTag } from "@/components/bits";
import { MomentsList } from "@/components/moments-list";
import { episodeBeliefs, VERDICT_LABEL, type BeliefCheck } from "@/lib/beliefs";
import { commVerb, fmtAction, fmtCost, fmtXY, REASON_LABEL } from "@/lib/format";
import { momentsOf } from "@/lib/moments";
import type { Episode, PEvent, PlayerState } from "@/lib/types";
import { cn } from "@/lib/utils";

type SortKey = "seat" | "company" | "progress" | "status" | "talk" | "false";
const SORT_LABEL: Record<SortKey, string> = { seat: "Seat", company: "Company", progress: "Furthest ahead", status: "Status", talk: "Most talkative", false: "Most false claims" };
const STATUS_ORDER: Record<string, number> = { crossed: 0, on_field: 1, eliminated: 2 };
const COMM_ICON = { say: MessageSquare, shout: Volume2, whisper: VolumeX, gesture: Hand } as const;

interface Row {
  id: string;
  state: PlayerState | null; // latest known
  spoke: number;
  words: number;
  whispers: number;
  pushes: number;
  wrong: number;
  checked: number;
  cost: number;
}

/** Players tab: every agent in a sortable list, and one agent's whole game as a turn-by-turn timeline. */
export function PlayersPanel({
  ep,
  version,
  colorOf,
  selected,
  onSelect,
  onPick,
}: {
  ep: Episode;
  version: number;
  colorOf: (id: string) => number;
  selected: string | null;
  onSelect: (id: string) => void;
  onPick: (turn: number, pid: string) => void;
}) {
  const [sort, setSort] = useState<SortKey>("seat");
  const [hideOut, setHideOut] = useState(false);
  const [profiles, setProfiles] = useState<Set<string>>(() => new Set());
  const [makers, setMakers] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState("");

  const beliefs = useMemo(() => episodeBeliefs(ep), [ep, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const moments = useMemo(() => momentsOf(ep, beliefs.checks), [ep, version, beliefs]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo<Row[]>(() => {
    const last = ep.turns[ep.turns.length - 1];
    const states = last ? (last.end ?? last.start) : [];
    return ep.playerIds.map((id) => {
      let spoke = 0, words = 0, whispers = 0, pushes = 0, cost = 0;
      for (const t of ep.turns) {
        const pt = t?.players[id];
        cost += pt?.call?.cost ?? 0;
        const v = pt?.verdict;
        if (!v) continue;
        const c = v.comm;
        if (c && ["say", "shout", "whisper"].includes(c.type) && c.text) {
          spoke += 1;
          words += c.text.trim().split(/\s+/).length;
        }
        if (c?.type === "whisper") whispers += 1;
        if (v.action?.type === "push") pushes += 1;
      }
      const tl = beliefs.tally[id];
      const wrong = (tl?.thought.wrong ?? 0) + (tl?.speech.wrong ?? 0);
      const checked = tl ? Object.values(tl.thought).reduce((a, b) => a + b, 0) + Object.values(tl.speech).reduce((a, b) => a + b, 0) : 0;
      return { id, state: states.find((s) => s.id === id) ?? null, spoke, words, whispers, pushes, wrong, checked, cost };
    });
  }, [ep, version, beliefs]); // eslint-disable-line react-hooks/exhaustive-deps

  const profileKinds = [...new Set(ep.playerIds.map((id) => ep.players[id]?.profile ?? "full"))];
  const q = query.trim().toLowerCase();
  const list = rows
    .filter((r) => !hideOut || (r.state?.status ?? "on_field") === "on_field")
    .filter((r) => !profiles.size || profiles.has(ep.players[r.id]?.profile ?? "full"))
    .filter((r) => !makers.size || makers.has(ep.players[r.id]?.maker ?? ""))
    .filter((r) => !q || r.id.includes(q) || [ep.players[r.id]?.name, ep.players[r.id]?.maker, ep.players[r.id]?.model].some((x) => (x ?? "").toLowerCase().includes(q)))
    .sort((a, b) => {
      if (sort === "company") return ep.makers.indexOf(ep.players[a.id]?.maker ?? "") - ep.makers.indexOf(ep.players[b.id]?.maker ?? "") || a.id.localeCompare(b.id);
      if (sort === "progress") return (b.state?.pos[1] ?? -1) - (a.state?.pos[1] ?? -1) || a.id.localeCompare(b.id);
      if (sort === "status") return (STATUS_ORDER[a.state?.status ?? "on_field"] ?? 1) - (STATUS_ORDER[b.state?.status ?? "on_field"] ?? 1) || a.id.localeCompare(b.id);
      if (sort === "talk") return b.words - a.words || a.id.localeCompare(b.id);
      if (sort === "false") return b.wrong - a.wrong || a.id.localeCompare(b.id);
      return a.id.localeCompare(b.id);
    });
  const sel = selected && ep.players[selected] ? selected : (list[0]?.id ?? ep.playerIds[0] ?? null);
  const goal = ep.field.finish === "line" && ep.field.lineAfterRow !== null ? ep.field.lineAfterRow + 1 : ep.field.height;

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(280px,340px)_minmax(0,1fr)]">
      {/* list */}
      <section className="flex min-w-0 flex-col gap-2 rounded-lg border-[0.5px] border-border bg-card p-3 lg:sticky lg:top-[104px] lg:max-h-[calc(100svh-120px)]">
        <div className="flex flex-wrap items-center gap-1.5">
          <label className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border-[0.5px] border-border px-2 text-xs">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a player" className="w-full min-w-0 bg-transparent outline-none placeholder:text-muted-foreground" />
          </label>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
            aria-label="Sort players"
            className="h-7 rounded-md border-[0.5px] border-border bg-card px-1.5 text-xs"
          >
            {(Object.keys(SORT_LABEL) as SortKey[]).filter((k) => k !== "company" || ep.makers.length > 0).map((k) => (
              <option key={k} value={k}>
                {SORT_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            aria-pressed={hideOut}
            onClick={() => setHideOut((h) => !h)}
            className={cn("h-6 rounded-md border-[0.5px] border-border px-2 text-muted-foreground hover:bg-muted", hideOut && "bg-muted text-foreground")}
          >
            On the field only
          </button>
          {profileKinds.length > 1 &&
            profileKinds.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={profiles.has(p)}
                onClick={() =>
                  setProfiles((s) => {
                    const n = new Set(s);
                    if (n.has(p)) n.delete(p);
                    else n.add(p);
                    return n;
                  })
                }
                className={cn("flex h-6 items-center gap-1 rounded-md border-[0.5px] border-border px-2 text-muted-foreground hover:bg-muted", profiles.has(p) && "bg-muted text-foreground")}
              >
                <ProfileIcon profile={p} className="size-3" />
                {p}
              </button>
            ))}
        </div>
        {ep.makers.length > 0 && (
          <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by company">
            {ep.makers.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={makers.has(m)}
                onClick={() =>
                  setMakers((s) => {
                    const n = new Set(s);
                    if (n.has(m)) n.delete(m);
                    else n.add(m);
                    return n;
                  })
                }
                className={cn("rounded-md border-[0.5px] border-transparent opacity-70 hover:opacity-100", makers.has(m) && "border-foreground/40 opacity-100")}
              >
                <MakerTag maker={m} />
              </button>
            ))}
          </div>
        )}
        <ul className="-mx-1 min-h-0 overflow-y-auto max-lg:max-h-72">
          {list.map((r) => {
            const info = ep.players[r.id];
            const st = r.state?.status ?? "on_field";
            const progress = r.state ? Math.min(1, Math.max(0, (r.state.pos[1] + 1) / Math.max(1, goal))) : 0;
            return (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => onSelect(r.id)}
                  className={cn("flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-muted/60", sel === r.id && "bg-muted")}
                >
                  <Avatar id={r.id} index={colorOf(r.id)} size={32} dim={st === "eliminated"} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="font-mono text-[11px] font-semibold tabular-nums">{r.id}</span>
                      <span className="truncate text-[12.5px] font-medium">{info?.name ?? r.id}</span>
                      {info?.maker ? <MakerTag maker={info.maker} short className="ml-auto h-4 px-1 text-[10px]" /> : <ProfileIcon profile={info?.profile ?? "full"} className="size-3 shrink-0 text-muted-foreground" />}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                      <span className="h-1 w-12 overflow-hidden rounded-full bg-foreground/10">
                        <span className={cn("block h-full", st === "crossed" ? "bg-go" : st === "eliminated" ? "bg-stop/60" : "bg-foreground/50")} style={{ width: `${(st === "crossed" ? 1 : progress) * 100}%` }} />
                      </span>
                      <span className={cn(st === "crossed" && "text-go", st === "eliminated" && "text-stop")}>{st === "crossed" ? "passed" : st === "eliminated" ? "out" : fmtXY(r.state?.pos)}</span>
                      {sort === "talk" && <span>· {r.words} words</span>}
                      {r.wrong > 0 && <span className="text-warn">· {r.wrong} false</span>}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
          {!list.length && <li className="px-1.5 py-2 text-xs text-muted-foreground">No player matches.</li>}
        </ul>
      </section>

      {/* one agent's game */}
      {sel ? (
        <AgentTimeline
          key={sel}
          ep={ep}
          pid={sel}
          colorIndex={colorOf(sel)}
          row={rows.find((r) => r.id === sel) ?? null}
          checks={beliefs.checks.filter((c) => c.player === sel)}
          moments={moments.filter((m) => m.players.includes(sel))}
          onPick={onPick}
        />
      ) : (
        <p className="text-sm text-muted-foreground">No players.</p>
      )}
    </div>
  );
}

function BeliefChip({ c }: { c: BeliefCheck }) {
  const Icon = c.verdict === "right" ? Check : c.verdict === "wrong" ? X : c.verdict === "stale" ? Clock : CircleHelp;
  return (
    <span
      title={`${c.source === "thought" ? "Thought" : "Said"}: “${c.sentence}”\nReality: ${c.truth}`}
      className={cn(
        "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px]",
        c.verdict === "right" && "bg-go/10 text-go",
        c.verdict === "wrong" && "bg-stop/12 text-stop",
        (c.verdict === "stale" || c.verdict === "guess") && "bg-muted text-muted-foreground",
      )}
    >
      <Icon className="size-3" />
      {c.source === "thought" ? "thinks" : "says"} {c.claimed}
      <span className="opacity-75">· {VERDICT_LABEL[c.verdict]}</span>
    </span>
  );
}

function EventList({ title, events }: { title: string; events: PEvent[] | null | undefined }) {
  if (!events?.length) return null;
  return (
    <div>
      <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">{title}</p>
      <ul className="mt-0.5 flex flex-col gap-0.5 text-[12px] text-muted-foreground">
        {events.map((e, i) => (
          <li key={i} className={cn(e.cat === "speech" && "text-foreground", (e.kind === "fall" || e.kind === "gunshot") && "text-stop")}>
            {e.text}
          </li>
        ))}
      </ul>
    </div>
  );
}

function AgentTimeline({
  ep,
  pid,
  colorIndex,
  row,
  checks,
  moments,
  onPick,
}: {
  ep: Episode;
  pid: string;
  colorIndex: number;
  row: Row | null;
  checks: BeliefCheck[];
  moments: ReturnType<typeof momentsOf>;
  onPick: (turn: number, pid: string) => void;
}) {
  const info = ep.players[pid];
  const [newest, setNewest] = useState(false);
  const [showPersona, setShowPersona] = useState(false);
  const outcome = ep.end?.outcomes[pid];
  const status = row?.state?.status ?? "on_field";
  const turns = ep.turns.filter((t) => t?.players[pid]);
  if (newest) turns.reverse();
  const wrong = checks.filter((c) => c.verdict === "wrong").length;
  const thoughtChecks = checks.filter((c) => c.source === "thought");
  const speechChecks = checks.filter((c) => c.source === "speech");
  const pct = (xs: BeliefCheck[]) => {
    const judged = xs.filter((c) => c.verdict === "right" || c.verdict === "wrong");
    return judged.length ? `${Math.round((judged.filter((c) => c.verdict === "right").length / judged.length) * 100)}% true (${judged.length})` : "—";
  };

  return (
    <section className="flex min-w-0 flex-col gap-3">
      {/* header */}
      <div className="flex flex-col gap-2 rounded-lg border-[0.5px] border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Avatar id={pid} index={colorIndex} size={48} dim={status === "eliminated"} />
          <span className="font-mono text-sm font-semibold tabular-nums">{pid}</span>
          <h3 className="text-base font-medium">{info?.name ?? `Player ${pid}`}</h3>
          <MakerTag maker={info?.maker} />
          <ProfileTag profile={info?.profile ?? "full"} />
          <PlayerStatusTag status={status} />
          <span className="font-mono text-[11px] text-muted-foreground">{info?.playsAs && info.maker ? `played by ${info.model}` : info?.model}</span>
        </div>
        {outcome && (
          <p className="text-xs text-muted-foreground">
            {outcome.status === "crossed" ? "Passed" : outcome.status === "eliminated" ? "Eliminated" : "Ended on the field"} on turn {outcome.turn ?? "?"}
            {outcome.reason ? ` · ${REASON_LABEL[outcome.reason] ?? outcome.reason}` : ""}
          </p>
        )}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4 [&_dd]:font-mono [&_dd]:tabular-nums [&_dt]:text-[11px] [&_dt]:text-muted-foreground">
          <div>
            <dt>Turns played</dt>
            <dd>{turns.filter((t) => t.players[pid]?.verdict).length}</dd>
          </div>
          <div>
            <dt>Spoke · words</dt>
            <dd>
              {row?.spoke ?? 0} · {row?.words ?? 0}
            </dd>
          </div>
          <div>
            <dt>Whispers · pushes</dt>
            <dd>
              {row?.whispers ?? 0} · {row?.pushes ?? 0}
            </dd>
          </div>
          <div>
            <dt>Cost</dt>
            <dd>{fmtCost(row?.cost ?? 0)}</dd>
          </div>
          <div className="col-span-2">
            <dt title="Claims in private thoughts about the lamp/doll, their own position and other players' positions, checked against the log">Thoughts vs reality</dt>
            <dd>{pct(thoughtChecks)}</dd>
          </div>
          <div className="col-span-2">
            <dt title="The same checks on what they said out loud">Words vs reality</dt>
            <dd className={cn(wrong && "text-stop")}>{pct(speechChecks)}</dd>
          </div>
        </dl>
        {info?.persona && (
          <div>
            <button type="button" onClick={() => setShowPersona((s) => !s)} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
              <ChevronDown className={cn("size-3.5 transition-transform", showPersona && "rotate-180")} /> Persona
            </button>
            {showPersona && <p className="mt-1 text-[12.5px] leading-relaxed whitespace-pre-wrap text-muted-foreground">{info.persona}</p>}
          </div>
        )}
      </div>

      {moments.length > 0 && (
        <div className="rounded-lg border-[0.5px] border-border bg-card p-3">
          <h4 className="mb-1.5 text-sm font-medium">Key moments</h4>
          <MomentsList moments={moments} current={-1} onPick={onPick} className="max-h-56" />
        </div>
      )}

      <div className="flex items-center gap-2">
        <h4 className="text-sm font-medium">Turn by turn</h4>
        <button type="button" onClick={() => setNewest((n) => !n)} className="ml-auto h-7 rounded-md border-[0.5px] border-border px-2 text-xs text-muted-foreground hover:bg-muted">
          {newest ? "Newest first" : "Oldest first"}
        </button>
      </div>
      <ol className="flex flex-col gap-2">
        {turns.map((t) => {
          const pt = t.players[pid];
          const v = pt.verdict;
          const s = t.start.find((x) => x.id === pid)?.pos;
          const e = t.end?.find((x) => x.id === pid)?.pos;
          const c = v?.comm && v.comm.type !== "none" ? v.comm : null;
          const CIcon = c ? (COMM_ICON[c.type as keyof typeof COMM_ICON] ?? MessageSquare) : null;
          const overruled = v && JSON.stringify(v.submittedAction ?? null) !== JSON.stringify(v.action ?? null);
          const tc = checks.filter((x) => x.turn === t.n);
          const tm = moments.filter((m) => m.turn === t.n);
          const hit = t.resolution?.hits?.find((h) => h.player === pid);
          return (
            <li key={t.n} className="rounded-lg border-[0.5px] border-border bg-card p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">
                  Turn <span className="font-mono">{t.n}</span>
                </span>
                <LightPill light={t.light} />
                <span className="font-mono text-[11px] text-muted-foreground">
                  {fmtXY(s)}
                  {e && s && (e[0] !== s[0] || e[1] !== s[1]) ? ` → ${fmtXY(e)}` : ""}
                </span>
                {hit && <span className="text-[11px] text-stop">{hit.roll === "kill" || hit.after <= 0 ? "shot dead" : `shot · health ${hit.before} → ${hit.after}`}</span>}
                <button type="button" onClick={() => onPick(t.n, pid)} className="ml-auto flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground" title="Open this turn in the Game view">
                  open <ArrowUpRight className="size-3" />
                </button>
              </div>
              {!v ? (
                <p className="mt-1.5 text-[12.5px] text-muted-foreground italic">{pt.now ? "Deciding…" : "Waiting…"}</p>
              ) : (
                <div className="mt-2 flex flex-col gap-2">
                  {v.feel && (
                    <p className="text-[12.5px] text-muted-foreground">
                      Feels: <span className="text-foreground">{v.feel}</span>
                      {v.react && <span> · body: {v.react.replace(/_/g, " ")}</span>}
                    </p>
                  )}
                  {v.think && (
                    <div className="flex gap-2 rounded-md bg-muted/70 px-2.5 py-2">
                      <Brain className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                      <p className="text-[12.5px] leading-relaxed italic">{v.think}</p>
                    </div>
                  )}
                  <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[12.5px]">
                    <span className="text-muted-foreground">Did</span>
                    <span className="font-mono text-[12px]">
                      {overruled ? (
                        <>
                          <span className="text-muted-foreground line-through">{fmtAction(v.submittedAction)}</span> → {fmtAction(v.action)}
                          {v.rejections.length > 0 && <span className="font-sans text-destructive"> · {v.rejections.map((r) => r.reason).join("; ")}</span>}
                        </>
                      ) : (
                        fmtAction(v.action)
                      )}
                    </span>
                    <span className="text-muted-foreground">Said</span>
                    <span className="flex min-w-0 items-start gap-1.5">
                      {c && CIcon && <CIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
                      {c ? (
                        <span className="min-w-0">
                          <span className="text-muted-foreground">{commVerb(c)}</span>
                          {c.text && c.type !== "gesture" && <> “{c.text}”</>}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">nothing</span>
                      )}
                    </span>
                  </div>
                  {tc.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {tc.map((x, i) => (
                        <BeliefChip key={i} c={x} />
                      ))}
                    </div>
                  )}
                  {tm.filter((m) => m.kind !== "overruled").map((m, i) => (
                    <p key={i} className="text-[12px] text-muted-foreground">
                      ▸ {m.text}
                    </p>
                  ))}
                  {(pt.now?.length || pt.perceived?.length) && (
                    <details className="group">
                      <summary className="flex cursor-pointer list-none items-center gap-1 text-[11.5px] text-muted-foreground hover:text-foreground">
                        <Eye className="size-3.5" /> What they perceived ({(pt.now?.length ?? 0) + (pt.perceived?.length ?? 0)})
                        <ChevronDown className="size-3 transition-transform group-open:rotate-180" />
                      </summary>
                      <div className="mt-1.5 flex flex-col gap-1.5 border-l-[0.5px] border-border pl-3">
                        <EventList title="Before acting" events={pt.now} />
                        <EventList title="As it resolved" events={pt.perceived} />
                      </div>
                    </details>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
