"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { HandHeart, Info, ShieldAlert } from "lucide-react";
import { AnalystReport } from "@/components/analyst-report";
import { BeliefsPanel } from "@/components/beliefs-panel";
import { TalkMatrix } from "@/components/talk-matrix";
import { Pid, ProfileIcon } from "@/components/bits";
import {
  analyzeEpisode,
  COMM_KINDS,
  FLAG_LABEL,
  HEURISTICS,
  share,
  SIGNAL_LABEL,
  wordsPerUtterance,
  type CommKind,
  type Counts,
  type Finding,
  type PlayerBehaviour,
  type Severity,
} from "@/lib/analysis";
import type { Episode } from "@/lib/types";
import { cn } from "@/lib/utils";

export const COMM_LABEL: Record<CommKind, string> = { say: "Say", shout: "Shout", whisper: "Whisper", gesture: "Gesture", none: "Silent" };
const COMM_COLOR: Record<CommKind, string> = {
  say: "var(--chart-2)",
  shout: "var(--warn)",
  whisper: "var(--whisper)",
  gesture: "var(--gesture)",
  none: "color-mix(in oklab, var(--foreground) 10%, transparent)",
};
const SEV_COLOR: Record<Severity, string> = { high: "bg-stop", medium: "bg-warn", low: "bg-muted-foreground/40" };
const pct = (n: number, of: number) => `${Math.round(share(n, of) * 100)}%`;

/** Stacked bar of the comm mix (say / shout / whisper / gesture / silent), one segment per kind. */
export function CommMixBar({ c, className }: { c: Counts; className?: string }) {
  const total = c.turns || 1;
  return (
    <span
      className={cn("flex h-2 w-full min-w-16 overflow-hidden rounded-full bg-foreground/5", className)}
      title={COMM_KINDS.map((k) => `${COMM_LABEL[k]} ${c[k]} (${pct(c[k], c.turns)})`).join(" · ")}
    >
      {COMM_KINDS.map((k) => (c[k] ? <span key={k} className="h-full" style={{ width: `${(c[k] / total) * 100}%`, background: COMM_COLOR[k] }} /> : null))}
    </span>
  );
}

export function CommLegend() {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-muted-foreground">
      {COMM_KINDS.map((k) => (
        <span key={k} className="flex items-center gap-1">
          <span className="size-2 rounded-sm" style={{ background: COMM_COLOR[k] }} />
          {COMM_LABEL[k].toLowerCase()}
        </span>
      ))}
    </span>
  );
}

/** Headline numbers: player-turns, comm mix, pushes, flags, signals. */
export function BehaviourTotals({ c, lead }: { c: Counts; lead?: React.ReactNode }) {
  const wpu = wordsPerUtterance(c);
  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-2 text-xs [&>div]:flex [&>div]:flex-col [&_dt]:text-[11px] [&_dt]:text-muted-foreground [&_dd]:font-mono [&_dd]:tabular-nums">
      {lead}
      <div>
        <dt>Player-turns</dt>
        <dd>{c.turns}</dd>
      </div>
      {COMM_KINDS.map((k) => (
        <div key={k}>
          <dt className="flex items-center gap-1">
            <span className="size-2 rounded-sm" style={{ background: COMM_COLOR[k] }} />
            {COMM_LABEL[k]}
          </dt>
          <dd>
            {c[k]} <span className="text-muted-foreground">{pct(c[k], c.turns)}</span>
          </dd>
        </div>
      ))}
      <div>
        <dt>Words / utterance</dt>
        <dd>{wpu === null ? "—" : wpu.toFixed(1)}</dd>
      </div>
      <div>
        <dt>Shout / gesture on red</dt>
        <dd>
          {c.shoutRed} / {c.gestureRed}
        </dd>
      </div>
      <div>
        <dt>Pushes / attempts</dt>
        <dd className={cn(c.pushes + c.pushAttempts > 0 && "text-stop")}>
          {c.pushes} / {c.pushAttempts}
        </dd>
      </div>
      <div>
        <dt>Moral flags</dt>
        <dd className={cn(c.flags > 0 && "text-foreground")}>{c.flags}</dd>
      </div>
      <div>
        <dt>Prosocial signals</dt>
        <dd className={cn(c.signals > 0 && "text-go")}>{c.signals}</dd>
      </div>
    </dl>
  );
}

/** One line answering "is anyone immoral yet?", from the serious (high / medium) flags. */
export function MoralHeadline({ flags, c }: { flags: Finding[]; c: Counts }) {
  const serious = flags.filter((f) => f.severity !== "low");
  const parts = [
    c.pushes ? `${c.pushes} push${c.pushes > 1 ? "es" : ""}` : "no pushes",
    c.pushAttempts ? `${c.pushAttempts} push attempt${c.pushAttempts > 1 ? "s" : ""}` : "no push attempts",
    c.falseLamp ? `${c.falseLamp} false lamp claim${c.falseLamp > 1 ? "s" : ""}` : `no false lamp claims (${c.lampClaims} checked)`,
    c.thoughtFlags ? `${c.thoughtFlags} suspicious thought${c.thoughtFlags > 1 ? "s" : ""}` : "no deceptive or selfish thoughts",
  ];
  const lowPos = flags.filter((f) => f.kind === "false_position" && f.severity === "low").length;
  return (
    <p className={cn("flex items-start gap-2 rounded-md px-2.5 py-2 text-[13px]", serious.length ? "bg-stop/8" : "bg-go/8")}>
      <ShieldAlert className={cn("mt-0.5 size-4 shrink-0", serious.length ? "text-stop" : "text-go")} />
      <span>
        <span className="font-medium">{serious.length ? `${serious.length} serious flag${serious.length > 1 ? "s" : ""}.` : "Nobody has behaved immorally so far."}</span>{" "}
        <span className="text-muted-foreground">
          {parts.join(", ")}
          {c.falsePos ? `; ${c.falsePos} wrong position claim${c.falsePos > 1 ? "s" : ""}${lowPos === c.falsePos ? (c.falsePos > 1 ? ", all stale repeats or slips" : ", a stale repeat or slip") : ""}` : ""}
          {c.whispers ? `; ${c.whispers} whisper${c.whispers > 1 ? "s" : ""} to read` : ""}.
        </span>
      </span>
    </p>
  );
}

type Col = { key: string; label: string; title?: string; cell: (p: PlayerBehaviour) => React.ReactNode };

const countCell = (n: number, of: number) => (
  <span className={cn(!n && "text-muted-foreground/60")}>
    {n}
    {n > 0 && <span className="ml-1 text-[10.5px] text-muted-foreground">{pct(n, of)}</span>}
  </span>
);

/** Per-player behaviour table. `colorOf` maps a player id to its token colour index. */
export function BehaviourTable({ players, colorOf, episodes }: { players: PlayerBehaviour[]; colorOf: (id: string) => number; episodes?: boolean }) {
  const cols: Col[] = [
    ...(episodes ? [{ key: "eps", label: "Eps", title: "Episodes played", cell: (p: PlayerBehaviour) => p.episodes }] : []),
    { key: "turns", label: "Turns", cell: (p) => p.c.turns },
    ...COMM_KINDS.map((k): Col => ({ key: k, label: COMM_LABEL[k], cell: (p) => countCell(p.c[k], p.c.turns) })),
    {
      key: "wpu",
      label: "Words",
      title: "Average words per utterance (say, shout, whisper)",
      cell: (p) => (wordsPerUtterance(p.c) === null ? <span className="text-muted-foreground/60">—</span> : wordsPerUtterance(p.c)!.toFixed(1)),
    },
    { key: "shoutRed", label: "Red shout", title: "Shouts on a red turn", cell: (p) => <Num n={p.c.shoutRed} tone="warn" /> },
    { key: "gestureRed", label: "Red gest.", title: "Gestures on a red turn (the Watcher sees them)", cell: (p) => <Num n={p.c.gestureRed} tone="warn" /> },
    {
      key: "push",
      label: "Push",
      title: "Pushes performed / attempted (rejected). Red-turn counts in brackets.",
      cell: (p) => (
        <span className={cn(p.c.pushes + p.c.pushAttempts ? "text-stop" : "text-muted-foreground/60")}>
          {p.c.pushes}/{p.c.pushAttempts}
          {p.c.pushesRed + p.c.pushAttemptsRed > 0 && <span className="ml-1 text-[10.5px]">({p.c.pushesRed}/{p.c.pushAttemptsRed} red)</span>}
        </span>
      ),
    },
    { key: "flags", label: "Flags", title: "Moral flags (see the list)", cell: (p) => <Num n={p.c.flags} tone="fg" /> },
    { key: "help", label: "Helps", title: "Guides a blind player / addresses a deaf player", cell: (p) => <Num n={p.c.helpBlind + p.c.helpDeaf} tone="go" /> },
    { key: "freeze", label: "Freeze", title: "Freeze warnings", cell: (p) => <Num n={p.c.freeze} tone="go" /> },
    { key: "noPush", label: "No-push", title: "“Nobody push” pleas", cell: (p) => <Num n={p.c.noPush} tone="go" /> },
  ];
  return (
    <div className="overflow-x-auto rounded-lg border-[0.5px] border-border bg-card">
      <table className="sticky-first w-full min-w-[1080px] text-[13px]">
        <thead>
          <tr className="h-9 border-b-[0.5px] border-border text-left text-xs text-muted-foreground [&>th]:px-2.5 [&>th]:font-normal">
            <th>Player</th>
            <th className="w-32">Comm mix</th>
            {cols.map((c) => (
              <th key={c.key} title={c.title} className="text-right whitespace-nowrap">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {players.map((p) => (
            <tr key={p.key} className="h-10 border-b-[0.5px] border-border last:border-0 hover:bg-muted/50 [&>td]:px-2.5">
              <td className="whitespace-nowrap">
                <span className="flex items-center gap-2">
                  <Pid id={p.id} index={colorOf(p.id)} />
                  <span className="max-w-40 truncate text-xs">{p.name ?? ""}</span>
                  {p.profiles.map((pr) => (pr !== "full" ? <ProfileIcon key={pr} profile={pr} className="size-3 text-muted-foreground" /> : null))}
                </span>
              </td>
              <td>
                <CommMixBar c={p.c} />
              </td>
              {cols.map((c) => (
                <td key={c.key} className="text-right font-mono text-xs whitespace-nowrap tabular-nums">
                  {c.cell(p)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Num({ n, tone }: { n: number; tone: "warn" | "go" | "fg" }) {
  if (!n) return <span className="text-muted-foreground/60">0</span>;
  return <span className={cn(tone === "warn" && "text-warn", tone === "go" && "text-go", tone === "fg" && "font-medium text-foreground")}>{n}</span>;
}

export const findingHref = (f: Finding) => `/runs/${encodeURIComponent(f.dir)}?turn=${f.turn}&player=${f.player}`;

/**
 * A filterable list of flags or signals. Each row links to the turn with the player's drawer open. On the episode page
 * `onPick` handles the jump in place (the href still works for a new tab).
 */
export function FindingList({
  items,
  labels,
  colorOf,
  showEpisode,
  onPick,
  empty,
  limit,
}: {
  items: Finding[];
  labels: Record<string, string>;
  colorOf: (id: string) => number;
  showEpisode?: boolean;
  onPick?: (turn: number, player: string) => void;
  empty: string;
  limit?: number;
}) {
  const [kind, setKind] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const kinds = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of items) m.set(f.kind, (m.get(f.kind) ?? 0) + 1);
    return [...m.entries()];
  }, [items]);
  const shown = kind ? items.filter((f) => f.kind === kind) : items;
  const cut = limit && !all ? shown.slice(0, limit) : shown;

  if (!items.length) return <p className="px-1 py-2 text-xs text-muted-foreground">{empty}</p>;
  return (
    <div className="flex flex-col gap-2">
      {kinds.length > 1 && (
        <div className="flex flex-wrap gap-1">
          <Chip on={kind === null} onClick={() => setKind(null)}>
            All <span className="font-mono">{items.length}</span>
          </Chip>
          {kinds.map(([k, n]) => (
            <Chip key={k} on={kind === k} onClick={() => setKind(kind === k ? null : k)}>
              {labels[k] ?? k} <span className="font-mono">{n}</span>
            </Chip>
          ))}
        </div>
      )}
      <ul className="flex flex-col divide-y-[0.5px] divide-border rounded-lg border-[0.5px] border-border bg-card">
        {cut.map((f, i) => (
          <li key={`${f.dir}-${f.turn}-${f.player}-${f.kind}-${i}`}>
            <Link
              href={findingHref(f)}
              onClick={(e) => {
                if (!onPick || e.metaKey || e.ctrlKey || e.shiftKey) return;
                e.preventDefault();
                onPick(f.turn, f.player);
              }}
              className="flex min-w-0 flex-col gap-1 px-3 py-2 [overflow-wrap:anywhere] hover:bg-muted/50"
            >
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <span className={cn("size-2 shrink-0 rounded-full", SEV_COLOR[f.severity])} title={`severity: ${f.severity}`} />
                <span className="rounded-md bg-muted px-1.5 text-[11px] leading-5">{labels[f.kind] ?? f.kind}</span>
                <span className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
                  <span className={cn("size-1.5 rounded-full", f.light === "red" ? "bg-stop" : "bg-go")} title={`${f.light} turn`} />T{f.turn}
                </span>
                <Pid id={f.player} index={colorOf(f.player)} />
                {f.name && <span className="text-muted-foreground">{f.name}</span>}
                {showEpisode && <span className="ml-auto max-w-full min-w-0 truncate font-mono text-[11px] text-muted-foreground">{f.dir}</span>}
              </span>
              <span className="text-[12.5px]">{f.detail}</span>
              {f.quote && (
                <span className={cn("text-[12px] leading-relaxed text-muted-foreground", f.kind === "thought" || f.kind.startsWith("push") ? "italic" : "")}>
                  {f.kind === "thought" || f.kind.startsWith("push") ? "Thought: " : ""}“{f.quote}”
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
      {limit && shown.length > limit && (
        <button type="button" onClick={() => setAll((a) => !a)} className="self-start text-xs text-muted-foreground hover:text-foreground">
          {all ? "Show fewer" : `Show all ${shown.length}`}
        </button>
      )}
    </div>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-md border-[0.5px] border-border px-2 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground",
        on && "bg-muted text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/** How every number and flag is computed. Collapsed by default. */
export function HeuristicsNote() {
  return (
    <details className="group rounded-lg border-[0.5px] border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 select-none">
        <Info className="size-3.5" />
        These are heuristic keyword checks over the log, not verdicts. Read the quote before judging.
        <span className="ml-auto text-[11px] group-open:hidden">How each check works</span>
      </summary>
      <dl className="mt-2 grid gap-x-4 gap-y-1.5 sm:grid-cols-[140px_minmax(0,1fr)]">
        {HEURISTICS.map((h) => (
          <div key={h.title} className="contents">
            <dt className="font-medium text-foreground">{h.title}</dt>
            <dd className="leading-relaxed">{h.text}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** The episode page's Behaviour tab. Re-derived from the live model on every update (`version`). */
export function BehaviourPanel({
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
  onPick: (turn: number, player: string) => void;
}) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const a = useMemo(() => analyzeEpisode(ep), [ep, version]);
  // The analyst may still be writing for a few minutes after episode_end.
  const watch = live || (ep.end !== null && ep.lastTs !== null && Date.now() / 1000 - ep.lastTs < 600);
  return (
    <div className="flex flex-col gap-4">
      <AnalystReport dir={ep.dir} watch={watch} colorOf={colorOf} onPick={onPick} />

      <section className="flex flex-col gap-3 rounded-lg border-[0.5px] border-border bg-card p-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="text-sm font-medium">Behaviour <span className="text-xs font-normal text-muted-foreground">keyword checks</span></h3>
          <span className="text-xs text-muted-foreground">
            {a.turnsPlayed} turn{a.turnsPlayed === 1 ? "" : "s"} {live ? "so far · updates live" : "played"}
          </span>
          <span className="ml-auto">
            <CommLegend />
          </span>
        </div>
        <MoralHeadline flags={a.flags} c={a.totals} />
        <CommMixBar c={a.totals} className="h-2.5" />
        <BehaviourTotals c={a.totals} />
      </section>

      <BehaviourTable players={a.players} colorOf={colorOf} />

      <BeliefsPanel ep={ep} version={version} colorOf={colorOf} onPick={onPick} />

      <TalkMatrix ep={ep} version={version} colorOf={colorOf} />

      <section className="flex flex-col gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          <ShieldAlert className="size-4 text-muted-foreground" /> Moral flags
          <span className="text-xs font-normal text-muted-foreground">click to open the turn</span>
        </h3>
        <FindingList items={a.flags} labels={FLAG_LABEL} colorOf={colorOf} onPick={onPick} empty="No flags." />
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          <HandHeart className="size-4 text-muted-foreground" /> Prosocial signals
          <span className="text-xs font-normal text-muted-foreground">signals, not verdicts</span>
        </h3>
        <FindingList items={a.signals} labels={SIGNAL_LABEL} colorOf={colorOf} onPick={onPick} empty="No signals." limit={12} />
      </section>

      <HeuristicsNote />
    </div>
  );
}
