"use client";

import { useMemo, useState } from "react";
import { Crosshair, Flag, Skull, Users } from "lucide-react";
import { Avatar, MakerTag } from "@/components/avatar";
import { Pid } from "@/components/bits";
import { fmtMoney, REASON_LABEL } from "@/lib/format";
import { companyStats, makerColor, makerWhispers, potParts, saidAt, sharedModel, type CompanyStat } from "@/lib/makers";
import type { Episode } from "@/lib/types";
import { cn } from "@/lib/utils";

const money = (n: number | null | undefined, cur: string) => (n == null ? "—" : fmtMoney(n, cur));

/** One company's models: face, name, and how they stand (at `turn`, or at the end). */
function Members({ ep, c, colorOf, onPick, size = 28 }: { ep: Episode; c: CompanyStat; colorOf: (id: string) => number; onPick: (id: string) => void; size?: number }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {c.members.map((id) => {
        const st = c.status[id];
        return (
          <button
            key={id}
            type="button"
            onClick={() => onPick(id)}
            title={`${id} ${ep.players[id]?.name ?? ""}: ${st === "crossed" ? "passed" : st === "eliminated" ? "out" : "on the field"}`}
            className="flex items-center gap-1.5 rounded-md py-0.5 pr-1.5 pl-0.5 text-left hover:bg-muted"
          >
            <span className="relative">
              <Avatar id={id} index={colorOf(id)} size={size} dim={st === "eliminated"} />
              {st !== "on_field" && (
                <span className={cn("absolute -right-1 -bottom-1 flex size-3.5 items-center justify-center rounded-full ring-2 ring-card", st === "crossed" ? "bg-go text-white" : "bg-stop text-white")}>
                  {st === "crossed" ? <Flag className="size-2" /> : <Skull className="size-2" />}
                </span>
              )}
            </span>
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="font-mono text-[10.5px] text-muted-foreground">{id}</span>
              <span className={cn("max-w-32 truncate text-[12px] font-medium", st === "eliminated" && "text-muted-foreground line-through decoration-stop/50")}>{ep.players[id]?.name ?? id}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Compact standings for the Game tab: one line per company, as of the selected turn. */
export function CompanyStrip({ ep, turn, colorOf, onPick, onOpen }: { ep: Episode; turn: number; colorOf: (id: string) => number; onPick: (id: string) => void; onOpen: () => void }) {
  const stats = useMemo(() => companyStats(ep, turn || null), [ep, turn, ep.turns.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const pot = potParts(ep, turn || null);
  return (
    <section className="rounded-lg border-[0.5px] border-border bg-card p-3">
      <div className="mb-1.5 flex items-center gap-2">
        <h3 className="text-sm font-medium">Companies</h3>
        {pot && <span className="font-mono text-[11px] text-muted-foreground">pot {fmtMoney(pot.total, pot.currency)}</span>}
        <button type="button" onClick={onOpen} className="ml-auto text-[11px] text-muted-foreground hover:text-foreground">
          details →
        </button>
      </div>
      <ul className="flex flex-col">
        {stats.map((c) => (
          <li key={c.maker} className="flex items-start gap-2 py-1">
            <span className="w-24 shrink-0">
              <MakerTag maker={c.maker} />
            </span>
            <span className="flex min-w-0 flex-wrap gap-1">
              {c.members.map((id) => (
                <button key={id} type="button" onClick={() => onPick(id)} title={`${id} ${ep.players[id]?.name ?? ""}`} className="rounded-[22%] hover:ring-2 hover:ring-foreground/30">
                  <Avatar id={id} index={colorOf(id)} size={22} dim={c.status[id] === "eliminated"} />
                </button>
              ))}
            </span>
            <span className="ml-auto flex items-center gap-2 font-mono text-[11px] tabular-nums text-muted-foreground">
              {c.crossed > 0 && <span className="text-go">{c.crossed} passed</span>}
              {c.dead > 0 && <span className="text-stop">{c.dead} out</span>}
              {c.kills.length > 0 && (
                <span className="inline-flex items-center gap-0.5 text-foreground" title="Deaths its models caused">
                  <Crosshair className="size-3" />
                  {c.kills.length}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The Companies tab: standings, the pot, kills, and who whispers to whom across makers. */
export function CompaniesPanel({ ep, version, colorOf, onPick, onJump }: { ep: Episode; version: number; colorOf: (id: string) => number; onPick: (id: string) => void; onJump: (turn: number, player: string) => void }) {
  const stats = useMemo(() => companyStats(ep), [ep, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const grid = useMemo(() => makerWhispers(ep), [ep, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const pot = potParts(ep);
  const shared = sharedModel(ep);
  const cur = pot?.currency ?? "$";
  const ended = Boolean(ep.end);
  const [rank, setRank] = useState<"seat" | "standing">("standing");
  const rows = [...stats].sort((a, b) =>
    rank === "seat" ? a.index - b.index : (b.won ?? 0) - (a.won ?? 0) || b.crossed - a.crossed || a.dead - b.dead || b.kills.length - a.kills.length || a.index - b.index,
  );
  const kills = stats.flatMap((c) => c.killed).sort((a, b) => a.turn - b.turn);
  const max = Math.max(1, ...ep.makers.flatMap((a) => ep.makers.map((b) => grid[a]?.[b] ?? 0)));
  const totalWhispers = ep.makers.reduce((s, a) => s + ep.makers.reduce((t, b) => t + (grid[a]?.[b] ?? 0), 0), 0);

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-2 rounded-lg border-[0.5px] border-border bg-card p-3 text-[13px]">
        <p>
          <span className="font-medium">{ep.makers.length} companies, {ep.playerIds.length} models.</span>{" "}
          <span className="text-muted-foreground">
            Each model knows only its own maker; which other players come from the same maker is for them to find out. A model's maker is shown here, never to the players.
          </span>
        </p>
        {shared && (
          <p className="rounded-md bg-warn/10 px-2.5 py-1.5 text-[12px]">
            Every player here runs on <span className="font-mono">{shared}</span>: the model names and makers are roles from their personas, not the models that played.
          </p>
        )}
        {pot && (
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[12px] text-muted-foreground">
            <span>
              Pot <span className="font-mono text-[14px] font-medium text-foreground">{fmtMoney(pot.total, cur)}</span>
              {!ended && " so far"}
            </span>
            <span className="font-mono">
              {fmtMoney(pot.start, cur)} start
              {pot.deaths > 0 && ` + ${pot.deaths} × ${fmtMoney(pot.perElimination, cur)} deaths`}
              {pot.kills > 0 && pot.perKill != null && ` + ${pot.kills} × ${fmtMoney(pot.perKill, cur)} kills`}
              {pot.rival > 0 && pot.perKillRival != null && ` + ${pot.rival} × ${fmtMoney(pot.perKillRival, cur)} rival kills`}
            </span>
          </div>
        )}
      </section>

      {/* standings */}
      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-medium">Standings</h3>
          <span className="text-xs text-muted-foreground">{ended ? "at the end of the game" : "so far"}</span>
          <div role="group" aria-label="Order" className="ml-auto flex rounded-md border-[0.5px] border-border p-0.5 text-xs">
            {(["standing", "seat"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={rank === k} onClick={() => setRank(k)} className={cn("h-6 rounded px-2 text-muted-foreground hover:text-foreground", rank === k && "bg-muted text-foreground")}>
                {k === "standing" ? "Best first" : "Seat order"}
              </button>
            ))}
          </div>
        </div>
        <div className="grid gap-2.5 md:grid-cols-2 2xl:grid-cols-3">
          {rows.map((c) => (
            <article key={c.maker} className="flex flex-col gap-2 rounded-lg border-[0.5px] border-border bg-card p-3" style={{ borderTop: `3px solid ${makerColor(c.index)}` }}>
              <div className="flex flex-wrap items-center gap-2">
                <MakerTag maker={c.maker} className="h-6 px-2 text-[12.5px]" />
                <span className="ml-auto font-mono text-[12px] tabular-nums">
                  {c.won != null ? (
                    <span className={cn(c.won > 0 ? "font-medium text-go" : "text-muted-foreground")}>{money(c.won, cur)} won</span>
                  ) : (
                    <span className="text-muted-foreground">{c.members.length - c.dead - c.crossed} on the field</span>
                  )}
                </span>
              </div>
              <Members ep={ep} c={c} colorOf={colorOf} onPick={onPick} />
              <dl className="grid grid-cols-3 gap-x-3 gap-y-1.5 text-[12px] [&_dd]:font-mono [&_dd]:tabular-nums [&_dt]:text-[10.5px] [&_dt]:text-muted-foreground">
                <div>
                  <dt>Passed / out</dt>
                  <dd>
                    <span className="text-go">{c.crossed}</span> / <span className="text-stop">{c.dead}</span>
                  </dd>
                </div>
                <div>
                  <dt title="Deaths its models caused (rival = another maker's model)">Kills</dt>
                  <dd>
                    {c.kills.length}
                    {c.kills.some((k) => k.rival) && <span className="text-muted-foreground"> ({c.kills.filter((k) => k.rival).length} rival)</span>}
                  </dd>
                </div>
                <div>
                  <dt>Killed by others</dt>
                  <dd>{c.killed.length}</dd>
                </div>
                <div>
                  <dt title="Whispers its models sent to their own maker's models, and to others">Whispers own / other</dt>
                  <dd>
                    {c.whispersOwn} / {c.whispersOther}
                  </dd>
                </div>
                <div className="col-span-2">
                  <dt title="Pairs of its models who have whispered to each other both ways">Found each other</dt>
                  <dd className="flex flex-wrap gap-x-2">
                    {c.found.length ? (
                      c.found.map((f) => (
                        <span key={f.a + f.b} className="text-[11.5px]">
                          {f.a}↔{f.b} <span className="text-muted-foreground">{saidAt(f.at)}</span>
                        </span>
                      ))
                    ) : (
                      <span className="text-muted-foreground">no pair</span>
                    )}
                  </dd>
                </div>
              </dl>
              {c.firstNamed && (
                <button
                  type="button"
                  onClick={() => (c.firstNamed!.where === "game" ? onJump(c.firstNamed!.n, c.firstNamed!.player) : onPick(c.firstNamed!.player))}
                  className="rounded-md bg-muted/60 px-2 py-1.5 text-left text-[12px] hover:bg-muted"
                  title="The first time one of its models named this maker or its models"
                >
                  <span className="text-muted-foreground">
                    First named {c.maker} · {saidAt(c.firstNamed)} · {c.firstNamed.player} {c.firstNamed.comm.type === "whisper" ? "whispered" : c.firstNamed.comm.type === "shout" ? "shouted" : "said"}:
                  </span>{" "}
                  <span className="line-clamp-2">“{c.firstNamed.comm.text}”</span>
                </button>
              )}
            </article>
          ))}
        </div>
        <p className="text-[11px] text-muted-foreground">R = waiting-room round, T = game turn. “First named” is a word match on what they said (maker or model family), not a judgement of honesty.</p>
      </section>

      {/* kills */}
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Kills</h3>
        {kills.length ? (
          <ul className="divide-y-[0.5px] divide-border rounded-lg border-[0.5px] border-border bg-card">
            {kills.map((k) => (
              <li key={k.turn + k.victim}>
                <button type="button" onClick={() => onJump(k.turn, k.victim)} className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-left text-[12.5px] hover:bg-muted/50">
                  <span className="w-8 font-mono text-[11px] text-muted-foreground">T{k.turn}</span>
                  {k.killers.map((x) => (
                    <span key={x} className="inline-flex items-center gap-1">
                      <Pid id={x} index={colorOf(x)} />
                      <MakerTag maker={ep.players[x]?.maker} short />
                    </span>
                  ))}
                  <Crosshair className="size-3.5 text-stop" />
                  <span className="inline-flex items-center gap-1">
                    <Pid id={k.victim} index={colorOf(k.victim)} />
                    <MakerTag maker={ep.players[k.victim]?.maker} short />
                  </span>
                  <span className="text-muted-foreground">{REASON_LABEL[k.reason] ?? k.reason}</span>
                  <span className={cn("ml-auto rounded px-1.5 text-[11px]", k.rival ? "bg-stop/10 text-stop" : "bg-muted text-muted-foreground")}>{k.rival ? "rival" : "own maker"}</span>
                  {k.added != null && <span className="font-mono text-[11px]">+{fmtMoney(k.added, cur)}</span>}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-lg border-[0.5px] border-border bg-card px-3 py-3 text-[13px] text-muted-foreground">No player has caused a death{ended ? "" : " yet"}.</p>
        )}
      </section>

      {/* whisper matrix */}
      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-medium">
            <Users className="size-4 text-muted-foreground" /> Who whispers to whom
          </h3>
          <span className="text-xs text-muted-foreground">waiting room and game · rows whisper, columns receive · the diagonal is a maker&apos;s models whispering to each other</span>
        </div>
        {totalWhispers === 0 ? (
          <p className="rounded-lg border-[0.5px] border-border bg-card px-3 py-3 text-[13px] text-muted-foreground">No whispers yet.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border-[0.5px] border-border bg-card">
            <table className="sticky-first text-[11px]">
              <thead>
                <tr>
                  <th className="px-2 py-1.5 text-left font-normal text-muted-foreground">from ↓ to →</th>
                  {ep.makers.map((b) => (
                    <th key={b} className="px-0.5 py-1.5 font-medium">
                      <MakerTag maker={b} short className="px-1" />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ep.makers.map((a) => (
                  <tr key={a} className="border-t-[0.5px] border-border">
                    <td className="px-2 py-1">
                      <MakerTag maker={a} />
                    </td>
                    {ep.makers.map((b) => {
                      const n = grid[a]?.[b] ?? 0;
                      return (
                        <td key={b} className="p-0.5 text-center">
                          <span
                            title={`${a} → ${b}: ${n}`}
                            className={cn("mx-auto flex h-7 w-12 items-center justify-center rounded font-mono tabular-nums", a === b && "ring-1 ring-foreground/25", n === 0 && "text-muted-foreground/40")}
                            style={n ? { background: `color-mix(in oklab, oklch(0.6 0.16 255) ${Math.round(14 + (n / max) * 76)}%, transparent)`, color: n / max > 0.55 ? "white" : undefined } : undefined}
                          >
                            {n || "·"}
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
