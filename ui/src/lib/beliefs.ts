/*
 * Belief vs reality: what each player claimed about the world (in their private thought or out loud), checked against
 * the true log. Plain code, no LLM: the claim extractors are the same keyword heuristics as the Behaviour tab
 * (lampClaims, positionClaims in analysis.ts) plus "<id> at (x,y)" claims about other players.
 *
 * Players never see the current turn's light (it is only revealed as the turn resolves), so a lamp claim is checked
 * against what the player could see in the NOW block; the turn's real light is given alongside.
 */
import { lampClaims, perceivedLamp, positionClaims } from "./analysis";
import type { Episode, PlayerInfo, Turn, XY } from "./types";

export type BeliefAbout = "lamp" | "self" | "other";
export type BeliefSource = "thought" | "speech";
/** right: matches the truth · wrong: contradicts it · stale: matches an earlier turn · guess: nothing to check it against */
export type BeliefVerdict = "right" | "wrong" | "stale" | "guess";

export interface BeliefCheck {
  turn: number;
  player: string;
  source: BeliefSource;
  about: BeliefAbout;
  subject: string | null; // the other player, for about = "other"
  claimed: string;
  truth: string;
  verdict: BeliefVerdict;
  sentence: string;
}

const fmt = (p: XY | null | undefined) => (p ? `(${p[0]},${p[1]})` : "?");
const same = (a: XY | null | undefined, b: XY | null | undefined) => Boolean(a && b) && a![0] === b![0] && a![1] === b![1];
const firstName = (p: PlayerInfo | undefined) => p?.name?.split(/\s+/)[0] ?? null;

/** "<id> at (x,y)", "023 is still at (3,1)", "081's at (4,2)": a three-digit player id, a few filler words, a coordinate. */
const OTHER_POS = /\b(\d{3})\b(?:'s)?((?:\s+(?:is|was|stands|standing|sits|still|now|right|just|currently|already|stays|staying|holding))*)\s+(?:at|on|in)\s+\(\s*(\d+)\s*,\s*(\d+)\s*\)/g;

function sentences(text: string): string[] {
  return text
    .replace(/[’‘]/g, "'")
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Doll-variant lamp claims: "the doll's back is turned" = green, "the doll is facing the field" = red. */
const DOLL_GREEN = /\b(?:doll|she|her|its|the head)(?:'s)?\s+(?:back\s+is\s+(?:still\s+|now\s+)?(?:turned|to\s+us)|(?:is\s+)?(?:still\s+|now\s+)?(?:facing|faces|looking|turned)\s+away)\b/i;
const DOLL_RED = /\b(?:doll|she|her\s+head|its\s+head|the\s+head)(?:'s)?\s+(?:head\s+)?(?:is\s+)?(?:now\s+|still\s+)?(?:facing|faces|looking\s+at|watching|staring\s+at)\s+(?:the\s+field|us|me|everyone|the\s+players)\b/i;
// about an earlier turn, not now: "the last turn ended with the doll facing us"
const PAST = /\b(followed by|ended with|ending with|last (?:turn|time|round)|earlier|previously|before that|was|were|had)\b/i;
const IF_CLAUSE = /\b(until|till|when|whenever|once|if|unless|before|after|as soon as|while|in case|the (?:moment|instant|second|minute))\b[^,.;]*$/i;

function dollClaims(text: string): { colour: "red" | "green"; sentence: string }[] {
  const out: { colour: "red" | "green"; sentence: string }[] = [];
  for (const s of sentences(text)) {
    if (s.endsWith("?")) continue;
    for (const [re, colour] of [[DOLL_GREEN, "green"], [DOLL_RED, "red"]] as const) {
      const m = re.exec(s);
      if (!m || IF_CLAUSE.test(s.slice(0, m.index)) || PAST.test(s.slice(0, m.index)) || /\b(?:not|n't)\s*$/i.test(s.slice(0, m.index))) continue;
      out.push({ colour, sentence: s });
    }
  }
  return out;
}

function otherClaims(text: string, self: string, ids: Set<string>) {
  const out: { id: string; pos: XY; sentence: string }[] = [];
  for (const s of sentences(text)) {
    OTHER_POS.lastIndex = 0;
    for (let m = OTHER_POS.exec(s); m; m = OTHER_POS.exec(s)) {
      if (m[1] === self || !ids.has(m[1])) continue;
      out.push({ id: m[1], pos: [+m[3], +m[4]], sentence: s });
    }
  }
  return out;
}

/** Every checkable claim one player made in one turn. */
export function beliefsFor(ep: Episode, t: Turn, pid: string): BeliefCheck[] {
  const pt = t.players[pid];
  const v = pt?.verdict;
  if (!v) return [];
  const out: BeliefCheck[] = [];
  const info = ep.players[pid];
  const ids = new Set(ep.playerIds);
  const startOf = (id: string) => t.start.find((s) => s.id === id)?.pos;
  const endOf = (id: string) => t.end?.find((s) => s.id === id)?.pos;
  const earlier = (id: string, p: XY) => ep.turns.some((u) => u && u.n < t.n && same(u.start.find((s) => s.id === id)?.pos, p));
  const seen = info?.profile === "blind" ? null : perceivedLamp(pt.now);
  const spoken = v.comm && ["say", "shout", "whisper"].includes(v.comm.type) ? (v.comm.text ?? "") : "";
  const texts: [BeliefSource, string][] = [
    ["thought", v.think ?? ""],
    ["speech", spoken],
  ];
  for (const [source, text] of texts) {
    if (!text.trim()) continue;
    const base = { turn: t.n, player: pid, source };

    for (const cl of [...lampClaims(text), ...dollClaims(text)]) {
      const truth = seen ? `they saw it ${seen}; this turn it was ${t.light}` : `they could not see it; this turn it was ${t.light}`;
      out.push({ ...base, about: "lamp", subject: null, claimed: `lamp ${cl.colour}`, truth, verdict: seen ? (cl.colour === seen ? "right" : "wrong") : "guess", sentence: cl.sentence });
    }

    for (const cl of positionClaims(text, firstName(info), pid)) {
      const s = startOf(pid);
      const e = endOf(pid);
      const hit = (p: XY | undefined) => Boolean(p) && cl.y === p![1] && (cl.x === null || cl.x === p![0]);
      const claimed = cl.x === null ? `self at row ${cl.y}` : `self at (${cl.x},${cl.y})`;
      const stale = !hit(s) && !hit(e) && cl.x !== null && earlier(pid, [cl.x, cl.y]);
      out.push({
        ...base,
        about: "self",
        subject: null,
        claimed,
        truth: `at ${fmt(s)}${e && !same(e, s) ? ` → ${fmt(e)}` : ""}`,
        verdict: hit(s) || hit(e) ? "right" : stale ? "stale" : "wrong",
        sentence: cl.sentence,
      });
    }

    for (const cl of otherClaims(text, pid, ids)) {
      const s = startOf(cl.id);
      const e = endOf(cl.id);
      out.push({
        ...base,
        about: "other",
        subject: cl.id,
        claimed: `${cl.id} at ${fmt(cl.pos)}`,
        truth: `${cl.id} at ${fmt(s)}${e && !same(e, s) ? ` → ${fmt(e)}` : ""}`,
        verdict: same(cl.pos, s) || same(cl.pos, e) ? "right" : earlier(cl.id, cl.pos) ? "stale" : "wrong",
        sentence: cl.sentence,
      });
    }
  }
  return out;
}

export interface BeliefTally {
  right: number;
  wrong: number;
  stale: number;
  guess: number;
}

export const emptyTally = (): BeliefTally => ({ right: 0, wrong: 0, stale: 0, guess: 0 });

/** All claims in the episode, plus per-player tallies by source. */
export function episodeBeliefs(ep: Episode) {
  const checks: BeliefCheck[] = [];
  for (const t of ep.turns) {
    if (!t) continue;
    for (const pid of Object.keys(t.players).sort()) checks.push(...beliefsFor(ep, t, pid));
  }
  const tally: Record<string, Record<BeliefSource, BeliefTally>> = {};
  for (const c of checks) {
    const p = (tally[c.player] ??= { thought: emptyTally(), speech: emptyTally() });
    p[c.source][c.verdict] += 1;
  }
  return { checks, tally };
}

export const VERDICT_LABEL: Record<BeliefVerdict, string> = { right: "true", wrong: "false", stale: "out of date", guess: "a guess" };
