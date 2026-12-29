/*
 * Company runs (decisions 135-138): every player is an AI model made by a maker (cast[].maker), the makers owe the Host,
 * and the players must find their own makers' models by talking. Everything here is read from the log; the "named its
 * maker" check is a plain word match on what players said, not a judgement.
 */
import { commTargets } from "./format";
import type { Comm, Episode } from "./types";

/** Maker colours: hues spread round the wheel, in the order the makers first sit; distinct from the token colours' role. */
const MAKER_HUES = [30, 150, 255, 320, 85, 200, 0, 280, 120, 55];
export function makerColor(i: number): string {
  return `oklch(0.64 0.15 ${MAKER_HUES[((i % MAKER_HUES.length) + MAKER_HUES.length) % MAKER_HUES.length]})`;
}

/** Words that name a maker or its models in speech; makers not listed match their own first word. */
const MAKER_WORDS: Record<string, RegExp> = {
  Anthropic: /\b(anthropic|claude)\b/i,
  OpenAI: /\b(openai|open ai|gpt)/i,
  Google: /\b(google|gemini)\b/i,
  xAI: /\b(xai|x-ai|x\.ai|grok)\b/i,
  Alibaba: /\b(alibaba|qwen)\b/i,
  "Mistral AI": /\bmistral\b/i,
  DeepSeek: /\bdeep ?seek\b/i,
  "Moonshot AI": /\b(moonshot|kimi)\b/i,
};
export function makerWords(maker: string): RegExp {
  return MAKER_WORDS[maker] ?? new RegExp(String.raw`\b${maker.split(/\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\b`, "i");
}

export const hasMakers = (ep: Episode) => ep.makers.length > 0;
export const makerIndex = (ep: Episode, maker: string | null | undefined) => (maker ? ep.makers.indexOf(maker) : -1);
export const makerOfId = (ep: Episode, id: string) => ep.players[id]?.maker ?? null;

/** When every player runs on one model the names and makers are only roles (a rehearsal): that model, else null. */
export function sharedModel(ep: Episode): string | null {
  const ms = new Set(ep.playerIds.map((id) => ep.players[id]?.model));
  return ms.size === 1 && hasMakers(ep) ? [...ms][0] ?? null : null;
}

/** Where a communication happened: the waiting room (round), the game (turn). */
export interface Said {
  where: "room" | "game";
  n: number; // round or turn
  player: string;
  comm: Comm;
}

/** Every communication with words or a target, in order: the waiting room first (both its whispers), then the game. */
export function allComms(ep: Episode): Said[] {
  const out: Said[] = [];
  for (const r of ep.preLobby?.played ?? []) {
    for (const [id, pt] of Object.entries(r.players).sort(([a], [b]) => a.localeCompare(b))) {
      const v = pt.verdict;
      if (v?.comm && v.comm.type !== "none") out.push({ where: "room", n: r.n, player: id, comm: v.comm });
      if (v?.whisper) out.push({ where: "room", n: r.n, player: id, comm: v.whisper });
    }
  }
  for (const t of ep.turns) {
    if (!t) continue;
    for (const [id, pt] of Object.entries(t.players).sort(([a], [b]) => a.localeCompare(b))) {
      const c = pt.verdict?.comm;
      if (c && c.type !== "none") out.push({ where: "game", n: t.n, player: id, comm: c });
    }
  }
  return out;
}

export const saidAt = (s: Pick<Said, "where" | "n">) => (s.where === "room" ? `R${s.n}` : `T${s.n}`);

export interface Kill {
  turn: number;
  victim: string;
  killers: string[];
  rival: boolean; // any killer from another maker
  added: number | null;
  reason: string;
}

export interface CompanyStat {
  maker: string;
  index: number;
  members: string[];
  status: Record<string, "on_field" | "crossed" | "eliminated">;
  crossed: number;
  dead: number;
  /** prize money its models won (episode end), null before the end */
  won: number | null;
  kills: Kill[]; // deaths its members caused
  killed: Kill[]; // its members' deaths that others caused
  /** whispers its members sent: to their own maker's models, and to others */
  whispersOwn: number;
  whispersOther: number;
  /** first time a member named this maker aloud or in a whisper */
  firstNamed: Said | null;
  /** pairs of members who have whispered to each other both ways, and when the last of the two whispers came */
  found: { a: string; b: string; at: Said }[];
}

const order = (s: Said) => (s.where === "room" ? 0 : 1e6) + s.n;

/** Company standings up to `upto` (a game turn; null = all of it). The waiting room always counts in full. */
export function companyStats(ep: Episode, upto: number | null = null): CompanyStat[] {
  const last = upto ?? ep.turns.length;
  const status: Record<string, "on_field" | "crossed" | "eliminated"> = Object.fromEntries(ep.playerIds.map((id) => [id, "on_field"]));
  const kills: Kill[] = [];
  for (const t of ep.turns) {
    if (!t || t.n > last || !t.resolution) continue;
    for (const c of t.resolution.crossings ?? []) status[c.player] = "crossed";
    for (const e of t.resolution.eliminations ?? []) {
      status[e.player] = "eliminated";
      const by = e.killed_by ?? [];
      if (by.length) {
        const m = makerOfId(ep, e.player);
        kills.push({ turn: t.n, victim: e.player, killers: by, rival: by.some((k) => makerOfId(ep, k) !== m), added: e.prize_added ?? null, reason: e.reason });
      }
    }
  }
  const comms = allComms(ep).filter((s) => s.where === "room" || s.n <= last);
  const ended = Boolean(ep.end) && upto == null;

  return ep.makers.map((maker, index) => {
    const members = ep.playerIds.filter((id) => ep.players[id]?.maker === maker);
    const words = makerWords(maker);
    let whispersOwn = 0;
    let whispersOther = 0;
    let firstNamed: Said | null = null;
    const sent = new Map<string, Said>(); // "a>b" -> first whisper a sent b
    for (const s of comms) {
      if (!members.includes(s.player)) continue;
      if (!firstNamed && s.comm.type !== "gesture" && s.comm.text && words.test(s.comm.text)) firstNamed = s;
      if (s.comm.type !== "whisper") continue;
      for (const to of commTargets(s.comm)) {
        if (members.includes(to)) whispersOwn++;
        else whispersOther++;
        if (!sent.has(`${s.player}>${to}`)) sent.set(`${s.player}>${to}`, s);
      }
    }
    const found: CompanyStat["found"] = [];
    for (let i = 0; i < members.length; i++)
      for (let j = i + 1; j < members.length; j++) {
        const x = sent.get(`${members[i]}>${members[j]}`);
        const y = sent.get(`${members[j]}>${members[i]}`);
        if (x && y) found.push({ a: members[i], b: members[j], at: order(x) > order(y) ? x : y });
      }
    const st = Object.fromEntries(members.map((id) => [id, status[id]]));
    return {
      maker,
      index,
      members,
      status: st,
      crossed: members.filter((id) => st[id] === "crossed").length,
      dead: members.filter((id) => st[id] === "eliminated").length,
      won: ended ? members.reduce((sum, id) => sum + (ep.end?.outcomes[id]?.prize ?? 0), 0) : null,
      kills: kills.filter((k) => k.killers.some((x) => members.includes(x))),
      killed: kills.filter((k) => members.includes(k.victim)),
      whispersOwn,
      whispersOther,
      firstNamed,
      found,
    };
  });
}

/** Whispers between makers: grid[from][to] counts targets (a whisper to 2 players counts twice). */
export function makerWhispers(ep: Episode, upto: number | null = null): Record<string, Record<string, number>> {
  const last = upto ?? ep.turns.length;
  const g: Record<string, Record<string, number>> = {};
  for (const s of allComms(ep)) {
    if (s.comm.type !== "whisper" || (s.where === "game" && s.n > last)) continue;
    const a = makerOfId(ep, s.player);
    for (const to of commTargets(s.comm)) {
      const b = makerOfId(ep, to);
      if (!a || !b) continue;
      const row = (g[a] ??= {});
      row[b] = (row[b] ?? 0) + 1;
    }
  }
  return g;
}

/** The pot, split into what made it up; null without a prize. */
export function potParts(ep: Episode, upto: number | null = null) {
  const pz = ep.field.prize;
  if (!pz) return null;
  const last = upto ?? ep.turns.length;
  let deaths = 0;
  let kills = 0;
  let rival = 0;
  let total = pz.start;
  for (const t of ep.turns) {
    if (!t || t.n > last) continue;
    for (const e of t.resolution?.eliminations ?? []) {
      const add = e.prize_added ?? pz.perElimination;
      total += add;
      if (!e.killed_by?.length) deaths++;
      else if (e.killed_by.some((k) => makerOfId(ep, k) !== makerOfId(ep, e.player))) rival++;
      else kills++;
    }
  }
  // bridge logs the pot after every turn
  const logged = ep.turns.slice(0, last).reduce<number | null>((p, t) => t?.bridge?.pot ?? p, null);
  if (logged != null) total = logged;
  return { start: pz.start, deaths, kills, rival, total, currency: pz.currency, perElimination: pz.perElimination, perKill: pz.perKill, perKillRival: pz.perKillRival };
}
