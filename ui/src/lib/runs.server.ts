import "server-only";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { analyzeEpisode, isPilot, type EpisodeBehaviour, type RunBehaviour } from "./analysis";
import { applyRecord, compact, emptyEpisode, latestStates, type RawRecord } from "./model";
import { briefOf, normalizeAnalyst, type AnalystResult } from "./analyst";
import type { Episode, PlayerDetail, RunStatus, RunSummary } from "./types";

/** A run with no episode_end whose log hasn't changed for this long is shown as interrupted, not live. */
export const LIVE_IDLE_MS = 3 * 60 * 1000;

export function runsDir(): string {
  return process.env.LAS_RUNS_DIR ? path.resolve(process.env.LAS_RUNS_DIR) : path.resolve(process.cwd(), "..", "runs");
}

/** A batch game's id joins the batch folder and its seed folder: "batch-pilot-49-…~seed-7747". */
export const BATCH_SEP = "~";

const plainName = (n: string) => !!n && !n.includes("/") && !n.includes("\\") && !n.startsWith(".");

/** Run ids are a plain folder name, or a batch folder and a seed folder joined by "~"; anything else is rejected. */
export function safeDir(id: string): string | null {
  const parts = decodeURIComponent(id).split(BATCH_SEP);
  if (parts.length > 2 || !parts.every(plainName)) return null;
  return path.join(runsDir(), ...parts);
}

/** Every run id under runs/: top-level runs, and each seed folder inside a batch folder. */
async function runIds(): Promise<string[]> {
  let names: string[];
  try {
    names = await fsp.readdir(runsDir());
  } catch {
    return [];
  }
  const ids: string[] = [];
  await Promise.all(
    names.filter(plainName).map(async (n) => {
      const dir = path.join(runsDir(), n);
      if (fs.existsSync(path.join(dir, "log.jsonl"))) {
        ids.push(n);
        return;
      }
      const subs = await fsp.readdir(dir).catch(() => [] as string[]);
      for (const sub of subs.filter(plainName)) {
        if (fs.existsSync(path.join(dir, sub, "log.jsonl"))) ids.push(`${n}${BATCH_SEP}${sub}`);
      }
    }),
  );
  return ids;
}

export function logPath(id: string): string | null {
  const d = safeDir(id);
  return d ? path.join(d, "log.jsonl") : null;
}

/**
 * Read complete lines from `file` starting at byte `from`. A trailing partial line (the engine is mid-write) is left
 * for the next read: `next` points at its first byte.
 */
export async function readLines(file: string, from: number): Promise<{ lines: string[]; next: number; size: number }> {
  const fh = await fsp.open(file, "r");
  try {
    const { size } = await fh.stat();
    if (size <= from) return { lines: [], next: from, size };
    const buf = Buffer.alloc(size - from);
    const { bytesRead } = await fh.read(buf, 0, buf.length, from);
    const chunk = buf.subarray(0, bytesRead);
    const lastNl = chunk.lastIndexOf(0x0a);
    if (lastNl < 0) return { lines: [], next: from, size };
    const text = chunk.subarray(0, lastNl).toString("utf8");
    const lines = text.split("\n").filter((l) => l.trim().length > 0);
    return { lines, next: from + lastNl + 1, size };
  } finally {
    await fh.close();
  }
}

export function parseLine(line: string): RawRecord | null {
  try {
    const r = JSON.parse(line);
    return r && typeof r === "object" ? r : null;
  } catch {
    return null;
  }
}

interface CacheEntry {
  ep: Episode;
  offset: number;
  mtimeMs: number;
}

// Survives hot reloads in dev.
const g = globalThis as unknown as { __lasCache?: Map<string, CacheEntry> };
const cache: Map<string, CacheEntry> = (g.__lasCache ??= new Map());

/** The episode model for a run folder, read incrementally (only new bytes are parsed). Null if there is no log. */
export async function loadEpisode(id: string): Promise<{ ep: Episode; offset: number; mtimeMs: number } | null> {
  const file = logPath(id);
  if (!file) return null;
  let st: fs.Stats;
  try {
    st = await fsp.stat(file);
  } catch {
    return null;
  }
  let entry = cache.get(file);
  if (!entry || st.size < entry.offset) {
    entry = { ep: emptyEpisode(decodeURIComponent(id)), offset: 0, mtimeMs: 0 };
    cache.set(file, entry);
  }
  if (st.size > entry.offset) {
    const { lines, next } = await readLines(file, entry.offset);
    for (const l of lines) {
      const r = parseLine(l);
      if (r) applyRecord(entry.ep, compact(r));
    }
    entry.offset = next;
  }
  entry.mtimeMs = st.mtimeMs;
  return { ep: entry.ep, offset: entry.offset, mtimeMs: st.mtimeMs };
}

/** runs/<id>/analysis.json, read fresh each time. Missing, unreadable or invalid files give "absent" / "failed", never throw. */
export async function readAnalyst(id: string): Promise<AnalystResult> {
  const d = safeDir(id);
  if (!d) return { state: "absent" };
  let text: string;
  try {
    text = await fsp.readFile(path.join(d, "analysis.json"), "utf8");
  } catch {
    return { state: "absent" };
  }
  try {
    return normalizeAnalyst(JSON.parse(text), decodeURIComponent(id));
  } catch {
    return { state: "failed", meta: { episode: decodeURIComponent(id), model: "", created: "", costUsd: null, durationMs: null, ok: false, error: null }, error: "analysis.json is not valid JSON." };
  }
}

export function statusOf(ep: Episode, mtimeMs: number): RunStatus {
  if (ep.end) return "finished";
  return Date.now() - mtimeMs < LIVE_IDLE_MS ? "live" : "interrupted";
}

export function summarize(ep: Episode, mtimeMs: number): RunSummary {
  const states = latestStates(ep);
  const outcomes = ep.end?.outcomes;
  const statusFor = (id: string) => outcomes?.[id]?.status ?? states.find((s) => s.id === id)?.status ?? "on_field";
  const ids = ep.playerIds.length ? ep.playerIds : states.map((s) => s.id);
  const count = (st: string) => ids.filter((id) => statusFor(id) === st).length;
  return {
    dir: ep.dir,
    episode: ep.episode,
    startedAt: ep.startedAt,
    lastTs: ep.lastTs,
    mtimeMs,
    status: statusOf(ep, mtimeMs),
    turn: ep.turns.length,
    timeLimit: ep.field.timeLimit,
    finish: ep.field.finish,
    width: ep.field.width,
    height: ep.field.height,
    players: ids.length,
    alive: count("on_field"),
    passed: count("crossed"),
    eliminated: count("eliminated"),
    costUsd: ep.costUsd,
    calls: ep.calls,
    stopped: ep.end?.stopped ?? (ep.stops[0]?.type ?? null),
  };
}

export async function listRuns(): Promise<RunSummary[]> {
  const names = await runIds();
  const out: RunSummary[] = [];
  await Promise.all(
    names.map(async (n) => {
        const r = await loadEpisode(n).catch(() => null);
        if (!r) return;
        const hasAnalyst = (await readAnalyst(n)).state === "ok";
        out.push({ ...summarize(r.ep, r.mtimeMs), hasAnalyst });
      }),
  );
  const rank = (s: RunSummary) => (s.status === "live" ? 0 : 1);
  out.sort((a, b) => rank(a) - rank(b) || (b.startedAt ?? b.mtimeMs / 1000) - (a.startedAt ?? a.mtimeMs / 1000));
  return out;
}

// Analysis per log, recomputed only when the cached episode has grown.
const behaviourCache: Map<string, { offset: number; b: EpisodeBehaviour }> = ((globalThis as unknown as { __lasBehaviour?: Map<string, { offset: number; b: EpisodeBehaviour }> }).__lasBehaviour ??= new Map());

/** Behaviour analysis for every run in which all players are LLMs, newest first. */
export async function listBehaviour(): Promise<RunBehaviour[]> {
  const names = await runIds();
  const out: RunBehaviour[] = [];
  await Promise.all(
    names.map(async (n) => {
        const r = await loadEpisode(n).catch(() => null);
        if (!r) return;
        let c = behaviourCache.get(n);
        if (!c || c.offset !== r.offset) {
          c = { offset: r.offset, b: analyzeEpisode(r.ep) };
          behaviourCache.set(n, c);
        }
        if (!c.b.allLlm) return;
        const analyst = briefOf(await readAnalyst(n));
        out.push({ ...c.b, signals: [], status: statusOf(r.ep, r.mtimeMs), pilot: isPilot(n), startedAt: r.ep.startedAt, analyst });
      }),
  );
  out.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  return out;
}

async function readText(file: string): Promise<string | null> {
  try {
    return await fsp.readFile(file, "utf8");
  } catch {
    return null;
  }
}


/**
 * The model's reply text from a call record: the claude CLI envelope's `result`, an OpenAI-style
 * `choices[0].message.content` (ollama), the CLI's `structured_output`, or else the engine's `parsed_reply`.
 */
function replyText(raw: unknown, parsed: unknown): string | null {
  try {
    const env = typeof raw === "string" ? JSON.parse(raw) : null;
    if (typeof env?.result === "string" && env.result.trim()) return env.result;
    const content = env?.choices?.[0]?.message?.content;
    if (typeof content === "string" && content.trim()) return content;
    if (env?.structured_output && typeof env.structured_output === "object") return JSON.stringify(env.structured_output);
  } catch {}
  return parsed && typeof parsed === "object" ? JSON.stringify(parsed) : typeof parsed === "string" ? parsed : null;
}

/** Heavy per-player data (prompts, raw output, files), read on demand from the log and the player folder. */
export async function playerDetail(id: string, player: string, turn: number | null): Promise<PlayerDetail | null> {
  const dir = safeDir(id);
  if (!dir || !/^[\w-]+$/.test(player)) return null;
  const file = path.join(dir, "log.jsonl");
  let text: string;
  try {
    text = await fsp.readFile(file, "utf8");
  } catch {
    return null;
  }
  const d: PlayerDetail = {
    player,
    turn,
    prompt: null,
    estimatedTokens: null,
    rawOutput: null,
    result: null,
    usage: null,
    attempts: null,
    system: null,
    recap: null,
    memory: null,
    persona: null,
    memoryCalls: [],
  };
  const pidRe = new RegExp(`"player":\\s*"${player}"`);
  const typeRe = /^\{"type":\s*"(observation|call|memory_call)"/;
  for (const line of text.split("\n")) {
    const m = typeRe.exec(line);
    if (!m || !pidRe.test(line)) continue;
    const isObs = m[1] === "observation";
    const isMem = m[1] === "memory_call";
    const r = parseLine(line);
    if (!r || r.player !== player) continue;
    if (isMem) {
      d.memoryCalls.push({ kind: r.kind, turn: r.turn, parsed: typeof r.parsed === "string" ? r.parsed : JSON.stringify(r.parsed), prompt: r.prompt ?? null });
      continue;
    }
    if (turn === null || r.turn !== turn) continue;
    if (isObs) {
      d.prompt = r.prompt ?? null;
      d.estimatedTokens = r.estimated_tokens ?? null;
    } else {
      d.rawOutput = r.raw_output ?? null;
      d.usage = r.usage ?? null;
      d.attempts = Array.isArray(r.attempts) ? r.attempts.length : null;
      d.result = replyText(r.raw_output, r.parsed_reply);
    }
  }
  const pdir = path.join(dir, "players", player);
  [d.system, d.recap, d.memory] = await Promise.all([
    readText(path.join(pdir, "system.txt")),
    readText(path.join(pdir, "recap.md")),
    readText(path.join(pdir, "memory.md")),
  ]);
  const cached = await loadEpisode(id);
  d.persona = cached?.ep.players[player]?.persona ?? null;
  return d;
}
