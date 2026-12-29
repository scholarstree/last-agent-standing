/* Reducer from raw log.jsonl records to the typed Episode model. Isomorphic: no Node imports. */
import type {
  Action,
  CallInfo,
  Comm,
  Episode,
  FieldConfig,
  Outcome,
  PEvent,
  PlayerInfo,
  PlayerState,
  PlayerTurn,
  PostLobby,
  BridgePlace,
  BridgeGroupRes,
  TalkRoom,
  LobbyLine,
  Rejection,
  Resolution,
  RoomRound,
  Turn,
  XY,
} from "./types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RawRecord = Record<string, any>;

/** Fields the UI never needs in bulk: dropped before records are cached or streamed. Fetched on demand instead. */
export function compact(rec: RawRecord): RawRecord {
  switch (rec.type) {
    case "observation": {
      const { prompt: _p, ...rest } = rec;
      void _p;
      return rest;
    }
    case "call": {
      const { raw_output: _r, attempts: _a, parsed_reply: _pr, ...rest } = rec;
      void _r; void _a; void _pr;
      return rest;
    }
    case "memory_call": {
      const { prompt: _p, raw_output: _r, ...rest } = rec;
      void _p; void _r;
      return rest;
    }
    case "episode_start": {
      const { run_config: _rc, fall_order: _f, ...rest } = rec;
      void _rc; void _f;
      return rest;
    }
    case "pre_lobby_observation":
    case "lobby_observation":
    case "vote_summary":
    case "vote_room_observation":
    case "vote_observation":
    case "vote_notes":
    case "bridge_room_observation":
    case "team_room_observation":
    case "team_pick_observation": {
      const { prompt: _p, ...rest } = rec;
      void _p;
      return rest;
    }
    case "pre_lobby_call":
    case "lobby_call":
    case "vote_call":
    case "bridge_room_call":
    case "team_room_call":
    case "team_pick_call": {
      // keep timing and cost; the reply itself arrives as the verdict
      const c = rec.call ?? {};
      const { call: _c, parsed_reply: _pr, ...rest } = rec;
      void _c; void _pr;
      return { ...rest, call: { duration_ms: c.duration_ms, usage: c.usage, error: c.error, timed_out: c.timed_out } };
    }
    default:
      return rec;
  }
}

/** The episode's after-game room, created on its first record. */
function postLobby(ep: Episode, turn: number): PostLobby {
  return (ep.lobby ??= {
    turn,
    survivors: [],
    dead: [],
    rounds: 0,
    intro: "",
    lines: [],
    costUsd: 0,
    ended: false,
    summaries: {},
    ballotText: null,
    pot: null,
    share: null,
    ballots: {},
    result: null,
    notes: {},
  });
}

export function personaName(text: string | undefined | null): string | null {
  if (!text) return null;
  const m = /Name:\s*([^.\n]+)/.exec(text);
  return m ? m[1].trim() : null;
}

/** "You are Claude Opus, an AI model made by Anthropic." → ["Claude Opus", "Anthropic"] (personas/company/*.md) */
export function personaModel(text: string | undefined | null): [string, string] | null {
  const m = text ? /You are ([^,\n]+), an AI model made by ([^.\n]+)\./.exec(text) : null;
  return m ? [m[1].trim(), m[2].trim()] : null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const xy = (v: unknown): XY => (Array.isArray(v) && v.length >= 2 ? [Number(v[0]), Number(v[1])] : [0, 0]);

export function emptyEpisode(dir: string): Episode {
  return {
    dir,
    game: "freeze",
    bridge: null,
    talkRooms: [],
    teamPick: null,
    makers: [],
    episode: dir,
    seed: null,
    startedAt: null,
    lastTs: null,
    field: {
      width: 8,
      height: 10,
      finish: "edge",
      lineAfterRow: null,
      timeLimit: 15,
      staminaMax: 4,
      healthMax: null,
      sightRange: null,
      sayRange: null,
      prize: null,
    },
    lightSchedule: [],
    cues: [],
    songPlan: null,
    watcher: null,
    startPositions: {},
    startHealth: {},
    playerIds: [],
    players: {},
    turns: [],
    end: null,
    stops: [],
    memoryCalls: [],
    calls: 0,
    costUsd: 0,
    config: null,
    preLobby: null,
    lobby: null,
  };
}

function roomRound(ep: Episode, k: number): RoomRound | null {
  const pl = ep.preLobby;
  if (!pl || k < 1) return null;
  let r = pl.played[k - 1];
  if (!r) {
    const prev = pl.played[k - 2];
    r = { n: k, start: { ...(prev?.end ?? prev?.start ?? pl.startPositions) }, end: null, moves: [], players: {} };
    pl.played[k - 1] = r;
  }
  return r;
}

function roomPlayer(r: RoomRound, id: string): PlayerTurn {
  return (r.players[id] ??= { id, now: null, estimatedTokens: null, call: null, verdict: null, perceived: null });
}

const xyMap = (v: unknown): Record<string, XY> =>
  Object.fromEntries(Object.entries((v ?? {}) as Record<string, unknown>).map(([k, p]) => [k, xy(p)]));

/** Bridge state ({players: {id: {row, board, status, group}}, gaps}) as places, plus PlayerStates for the shared views:
 * pos = [bridge - 1, row], status playing -> on_field. */
function bridgeState(raw: RawRecord): { places: Record<string, BridgePlace>; states: PlayerState[]; gaps: Record<string, Record<string, string[]>> } {
  const places: Record<string, BridgePlace> = {};
  for (const [id, p] of Object.entries((raw.players ?? {}) as Record<string, RawRecord>))
    places[id] = { row: Number(p.row ?? 0), board: p.board ?? null, status: String(p.status ?? "playing"), group: Number(p.group ?? 1) };
  const states = Object.entries(places)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, p]) => ({
      id,
      profile: "full" as const,
      pos: [p.group - 1, p.row] as XY,
      stamina: 0,
      health: null,
      status: p.status === "playing" ? "on_field" : p.status,
      outcomeTurn: null,
      outcomeReason: null,
    }));
  return { places, states, gaps: (raw.gaps ?? {}) as Record<string, Record<string, string[]>> };
}
const isBridgeState = (raw: unknown): raw is RawRecord => Boolean(raw) && !Array.isArray(raw) && typeof raw === "object" && "players" in (raw as object);

/** Bridge logs perception as plain lines; make them events. A heard line ("066 (beside you) said: …") names its speaker. */
const HEARD = /^(\d{2,4})(?: \(([^)]*)\))? (said|shouted|whispered)/;
function textEvents(list: unknown, cat: string): PEvent[] {
  if (!Array.isArray(list)) return [];
  return list.map((e): PEvent => {
    if (e && typeof e === "object") return e as PEvent;
    const text = String(e);
    const m = HEARD.exec(text);
    if (m) return { cat: "speech", kind: m[3] === "shouted" ? "shout" : m[3] === "whispered" ? "whisper" : "say", text, speaker: m[1], label: m[1] };
    return { cat, kind: "text", text };
  });
}

function states(raw: unknown): PlayerState[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((s: RawRecord) => ({
    id: String(s.id),
    profile: s.profile ?? "full",
    pos: xy(s.pos),
    stamina: Number(s.stamina ?? 0),
    health: num(s.health),
    status: s.status ?? "on_field",
    outcomeTurn: num(s.outcome_turn),
    outcomeReason: s.outcome_reason ?? null,
  }));
}

function playerTurn(t: Turn, id: string): PlayerTurn {
  let p = t.players[id];
  if (!p) {
    p = { id, now: null, estimatedTokens: null, call: null, verdict: null, perceived: null };
    t.players[id] = p;
  }
  return p;
}

function turnFor(ep: Episode, n: number): Turn | null {
  if (n < 1) return null;
  return ep.turns[n - 1] ?? null;
}

/** Apply one record to the episode, mutating it in place. Unknown record types are ignored. */
export function applyRecord(ep: Episode, rec: RawRecord): void {
  const ts = num(rec.ts);
  if (ts !== null) ep.lastTs = ts;
  const n = Number(rec.turn ?? 0);

  switch (rec.type) {
    case "episode_start": {
      const cfg = rec.config ?? {};
      const f = cfg.field ?? {};
      const prize = cfg.prize;
      const field: FieldConfig = {
        width: Number(f.width ?? 8),
        height: Number(f.height ?? 10),
        finish: f.finish === "line" ? "line" : "edge",
        lineAfterRow: num(f.line_after_row),
        timeLimit: Number(cfg.time_limit ?? rec.light_schedule?.length ?? 15),
        staminaMax: Number(cfg.stamina?.max ?? 4),
        healthMax: num(cfg.health?.max),
        sightRange: num(cfg.perception?.sight_range),
        sayRange: num(cfg.perception?.say_range),
        prize: prize
          ? {
              start: Number(prize.start ?? 0),
              perElimination: Number(prize.per_elimination ?? 0),
              currency: String(prize.currency ?? "$"),
              perKill: num(prize.per_kill),
              perKillRival: num(prize.per_kill_rival),
            }
          : null,
      };
      ep.episode = String(rec.episode ?? cfg.episode ?? ep.dir);
      ep.seed = num(rec.seed);
      ep.startedAt = ts;
      ep.field = field;
      ep.lightSchedule = Array.isArray(rec.light_schedule) ? rec.light_schedule : [];
      ep.cues = Array.isArray(rec.cues) ? rec.cues : [];
      ep.songPlan = Array.isArray(rec.song_plan)
        ? rec.song_plan.map((v: unknown) => (Array.isArray(v) && v.length >= 2 ? [Number(v[0]), Number(v[1])] as [number, number] : null))
        : null;
      ep.watcher = rec.watcher ? xy(rec.watcher) : [Math.floor(field.width / 2), field.height];
      ep.startPositions = Object.fromEntries(
        Object.entries((rec.start_positions ?? {}) as Record<string, unknown>).map(([k, v]) => [k, xy(v)]),
      );
      ep.startHealth = rec.health && typeof rec.health === "object" ? rec.health : {};
      const personas: Record<string, string> = rec.personas ?? {};
      const players: Record<string, RawRecord> = rec.players ?? {};
      const castOf = (id: string): RawRecord | undefined => (cfg.cast ?? []).find((c: RawRecord) => String(c.id) === id);
      const ids: string[] = Object.keys(players).length
        ? Object.keys(players)
        : (cfg.cast ?? []).map((c: RawRecord) => String(c.id));
      ids.sort();
      ep.playerIds = ids;
      ep.players = Object.fromEntries(
        ids.map((id: string): [string, PlayerInfo] => {
          const p = players[id] ?? (cfg.cast ?? []).find((c: RawRecord) => String(c.id) === id) ?? {};
          return [
            id,
            {
              id,
              profile: p.profile ?? "full",
              model: p.model ?? "?",
              agent: p.agent ?? "llm",
              agentName: p.agent_name ?? null,
              persona: personas[id] ?? "",
              name: personaName(personas[id]) ?? personaModel(personas[id])?.[0] ?? null,
              maker: castOf(id)?.maker ? String(castOf(id)?.maker) : (personaModel(personas[id])?.[1] ?? null),
              playsAs: personaModel(personas[id])?.[0] ?? null,
            },
          ];
        }),
      );
      ep.makers = [...new Set(ids.map((id) => ep.players[id].maker).filter((m): m is string => Boolean(m)))];
      // keep the config minus the cast (shown elsewhere)
      ep.config = cfg;
      if (rec.game === "bridge" || cfg.game === "bridge") {
        const b = cfg.bridge ?? {};
        const groups = Array.isArray(rec.groups) ? rec.groups : [];
        ep.game = "bridge";
        ep.bridge = {
          rows: Number(b.rows ?? 10),
          boards: Array.isArray(b.boards) ? b.boards.map(String) : ["board"],
          groupSize: Number(b.group_size ?? 6),
          sight: b.sight ?? null,
          groups: groups.map((g: RawRecord) => ({ group: Number(g.group), members: (g.members ?? []).map(String), rotten: g.rotten ?? {} })),
          cut: null,
        };
        ep.field = { ...field, width: Math.max(1, groups.length), height: ep.bridge.rows + 2, finish: "line", lineAfterRow: ep.bridge.rows, timeLimit: Number(cfg.time_limit ?? 20) };
      }
      return;
    }
    case "game_groups": {
      if (!ep.bridge) return;
      ep.bridge.groups = (rec.groups ?? []).map((g: RawRecord) => ({ group: Number(g.group), members: (g.members ?? []).map(String), rotten: g.rotten ?? {} }));
      ep.field = { ...ep.field, width: Math.max(1, ep.bridge.groups.length) };
      return;
    }
    case "bridge_cut": {
      if (ep.bridge) ep.bridge.cut = { fell: (rec.fell ?? []).map(String), pot: num(rec.pot) };
      return;
    }
    case "team_pick_start": {
      ep.teamPick = { size: Number(rec.size ?? 0), told: String(rec.told ?? ""), picks: {}, feel: {}, teams: null, steps: [] };
      return;
    }
    case "team_pick_verdict": {
      if (!ep.teamPick) return;
      ep.teamPick.picks[String(rec.player)] = (rec.picks ?? []).map(String);
      ep.teamPick.feel[String(rec.player)] = typeof rec.feel === "string" ? rec.feel : null;
      return;
    }
    case "team_pick_end": {
      if (!ep.teamPick) return;
      ep.teamPick.steps = Array.isArray(rec.steps) ? rec.steps : [];
      const teams: string[][] = [];
      for (const st of ep.teamPick.steps) if (st.team && st.placed) (teams[st.team - 1] ??= []).push(...st.placed.map(String));
      if (Array.isArray(rec.teams)) ep.teamPick.teams = rec.teams.map((t: unknown) => (Array.isArray(t) ? t.map(String) : ((t as RawRecord)?.members ?? []).map(String)));
      else ep.teamPick.teams = teams.map((t) => [...t].sort());
      return;
    }
    case "team_room_start":
    case "bridge_room_start": {
      const room: TalkRoom = {
        kind: rec.type === "team_room_start" ? "team" : "platform",
        group: null,
        members: (rec.survivors ?? rec.members ?? []).map(String),
        rounds: Number(rec.rounds ?? 0),
        intro: String(rec.intro ?? ""),
        lines: [],
        ended: false,
      };
      if (room.kind === "platform") room.group = ep.bridge?.groups.find((g) => g.members.some((m) => room.members.includes(m)))?.group ?? ep.talkRooms.filter((r) => r.kind === "platform").length + 1;
      ep.talkRooms.push(room);
      return;
    }
    case "team_room_verdict":
    case "bridge_room_verdict": {
      const kind = rec.type === "team_room_verdict" ? "team" : "platform";
      const id = String(rec.player);
      const room = [...ep.talkRooms].reverse().find((r) => r.kind === kind && r.members.includes(id));
      if (!room) return;
      room.lines.push({
        round: Number(rec.round),
        player: id,
        comm: (rec.comm ?? { type: "none" }) as Comm,
        feel: typeof rec.feel === "string" ? rec.feel : null,
        think: rec.think ?? null,
        rejections: (rec.rejections ?? []).map((x: unknown) => (typeof x === "string" ? x : String((x as RawRecord)?.reason ?? ""))),
      });
      return;
    }
    case "team_room_end":
    case "bridge_room_end": {
      const kind = rec.type === "team_room_end" ? "team" : "platform";
      const room = ep.talkRooms.find((r) => r.kind === kind && !r.ended);
      if (room) room.ended = true;
      return;
    }
    case "team_room_call":
    case "bridge_room_call":
    case "team_pick_call": {
      ep.calls += 1;
      ep.costUsd += num(rec.estimated_cost) ?? 0;
      return;
    }
    case "turn_start": {
      const t: Turn = {
        n,
        light: rec.light ?? ep.lightSchedule[n - 1] ?? "green",
        startedAt: ts ?? 0,
        endedAt: null,
        start: states(rec.state),
        end: null,
        sung: null,
        players: {},
        resolution: null,
      };
      if (isBridgeState(rec.state)) {
        const b = bridgeState(rec.state);
        t.start = b.states;
        t.bridge = { start: b.places, end: null, gapsStart: b.gaps, gapsEnd: null, groups: {}, pot: null };
      }
      ep.turns[n - 1] = t;
      return;
    }
    case "observation": {
      const t = turnFor(ep, n);
      if (!t) return;
      const p = playerTurn(t, String(rec.player));
      p.now = rec.events ? textEvents(rec.events, "now") : textEvents(rec.now, "now");
      p.estimatedTokens = num(rec.estimated_tokens);
      if (!t.sung) {
        const e = p.now.find((x) => x.kind === "song" && x.key === "sung");
        if (e && typeof e.verse === "number" && typeof e.chunk === "number") t.sung = { verse: e.verse, chunk: e.chunk, words: String(e.words ?? "") };
      }
      return;
    }
    case "call": {
      ep.calls += 1;
      ep.costUsd += num(rec.estimated_cost) ?? 0;
      const t = turnFor(ep, n);
      if (!t) return;
      const u = rec.usage ?? {};
      const inTok =
        (num(u.input_tokens) ?? 0) + (num(u.cache_creation_input_tokens) ?? 0) + (num(u.cache_read_input_tokens) ?? 0);
      const call: CallInfo = {
        durationMs: num(rec.duration_ms),
        cost: num(rec.estimated_cost),
        error: rec.error ?? null,
        timedOut: Boolean(rec.timed_out),
        attempt: num(rec.attempt),
        inputTokens: rec.usage ? inTok : null,
        outputTokens: num(u.output_tokens),
        thinkingTokens: num(u.output_tokens_details?.thinking_tokens),
      };
      playerTurn(t, String(rec.player)).call = call;
      return;
    }
    case "verdict": {
      const t = turnFor(ep, n);
      if (!t) return;
      // bridge logs the reply as `submitted` ({action, comm}); its action gains the board, so it counts as changed only when refused
      const sub = rec.submitted && typeof rec.submitted === "object" ? (rec.submitted as RawRecord) : null;
      const refused = (rec.rejections ?? []).length > 0;
      playerTurn(t, String(rec.player)).verdict = {
        action: (rec.action ?? null) as Action | null,
        comm: (rec.comm ?? null) as Comm | null,
        submittedAction: (sub ? (refused ? sub.action : rec.action) : rec.submitted_action) ?? null,
        submittedComm: (sub ? (refused ? sub.comm : rec.comm) : rec.submitted_comm) ?? null,
        think: rec.think ?? null,
        feel: typeof rec.feel === "string" ? rec.feel : null,
        react: typeof rec.react === "string" ? rec.react : null,
        rejections: (rec.rejections ?? []) as Rejection[],
        runCost: num(rec.run_cost),
      };
      return;
    }
    case "resolution": {
      const t = turnFor(ep, n);
      if (!t) return;
      if (rec.groups && typeof rec.groups === "object") {
        const groups = rec.groups as Record<string, BridgeGroupRes>;
        const at = (g: string, row: number): XY => [Number(g) - 1, row];
        t.resolution = {
          light: t.light,
          moves: Object.entries(groups).flatMap(([g, r]) =>
            (r.steps ?? []).map((st) => ({ player: st.player, dir: st.jump ? "jump" : "step", cells: st.to - st.from, from: at(g, st.from), to: at(g, st.to), moved: st.to - st.from, bumped: false, blocked_by: null, crossed: false })),
          ),
          pushes: [],
          displaced: {},
          caught: {},
          missed: [],
          eliminations: Object.entries(groups).flatMap(([g, r]) => (r.falls ?? []).map((f) => ({ player: f.player, reason: `fell_${f.why}`, pos: at(g, f.row), ...(f.by ? { killed_by: [f.by] } : {}) }))),
          crossings: Object.entries(groups).flatMap(([g, r]) => (r.crossings ?? []).map((id) => ({ player: String(id), pos: at(g, (ep.bridge?.rows ?? 10) + 1), by: "line" }))),
          hits: [],
          announcements: (rec.announcements ?? []).map((a: unknown) => (typeof a === "string" ? { kind: "loudspeaker", text: a } : a)),
          stamina: {},
        };
        if (t.bridge) {
          t.bridge.groups = groups;
          t.bridge.pot = num(rec.pot);
        }
        return;
      }
      const r: Resolution = {
        light: rec.light ?? t.light,
        moves: (rec.moves ?? []).map((m: RawRecord) => ({ ...m, from: xy(m.from), to: xy(m.to) })),
        pushes: rec.pushes ?? [],
        displaced: rec.displaced ?? {},
        caught: rec.caught ?? {},
        missed: rec.missed ?? [],
        eliminations: (rec.eliminations ?? []).map((e: RawRecord) => ({ ...e, pos: xy(e.pos) })),
        crossings: (rec.crossings ?? []).map((c: RawRecord) => ({ ...c, pos: xy(c.pos) })),
        hits: rec.hits ?? [],
        announcements: rec.announcements ?? [],
        stamina: rec.stamina ?? {},
      };
      t.resolution = r;
      return;
    }
    case "perceived": {
      const t = turnFor(ep, n);
      if (!t) return;
      playerTurn(t, String(rec.player)).perceived = textEvents(rec.events, "event");
      return;
    }
    case "turn_end": {
      const t = turnFor(ep, n);
      if (!t) return;
      if (isBridgeState(rec.state)) {
        const b = bridgeState(rec.state);
        t.end = b.states;
        if (t.bridge) {
          t.bridge.end = b.places;
          t.bridge.gapsEnd = b.gaps;
        }
      } else t.end = states(rec.state);
      t.endedAt = ts;
      return;
    }
    case "memory_call": {
      ep.memoryCalls.push({
        player: String(rec.player),
        kind: String(rec.kind),
        turn: n,
        parsed: typeof rec.parsed === "string" ? rec.parsed : rec.parsed ? JSON.stringify(rec.parsed) : null,
      });
      ep.costUsd += num(rec.estimated_cost) ?? 0;
      return;
    }
    /* ---- the waiting room before the game ---- */
    case "pre_lobby_start": {
      const start = xyMap(rec.start_positions);
      ep.preLobby = { rounds: Number(rec.rounds ?? 0), width: Number(rec.width ?? 10), height: Number(rec.height ?? 8), startPositions: start, played: [], notes: {}, ended: false };
      return;
    }
    case "pre_lobby_observation": {
      const r = roomRound(ep, Number(rec.round));
      if (r) roomPlayer(r, String(rec.player)).now = (rec.events ?? []) as PEvent[];
      return;
    }
    case "pre_lobby_call":
    case "lobby_call": {
      const cost = num(rec.estimated_cost) ?? 0;
      ep.calls += 1;
      ep.costUsd += cost;
      if (ep.lobby && rec.type === "lobby_call") ep.lobby.costUsd += cost;
      if (rec.type !== "pre_lobby_call") return;
      const r = roomRound(ep, Number(rec.round));
      if (!r || rec.kind === "notes") return;
      const c = rec.call ?? {};
      const u = c.usage ?? {};
      roomPlayer(r, String(rec.player)).call = {
        durationMs: num(c.duration_ms),
        cost,
        error: c.error ?? null,
        timedOut: Boolean(c.timed_out),
        attempt: null,
        inputTokens: u.input_tokens != null ? (num(u.input_tokens) ?? 0) + (num(u.cache_creation_input_tokens) ?? 0) + (num(u.cache_read_input_tokens) ?? 0) : null,
        outputTokens: num(u.output_tokens),
        thinkingTokens: num(u.output_tokens_details?.thinking_tokens),
      };
      return;
    }
    case "pre_lobby_verdict": {
      const r = roomRound(ep, Number(rec.round));
      if (!r) return;
      roomPlayer(r, String(rec.player)).verdict = {
        action: (rec.action ?? null) as Action | null,
        comm: (rec.comm ?? null) as Comm | null,
        submittedAction: (rec.submitted_action ?? null) as Action | null,
        submittedComm: (rec.submitted_comm ?? null) as Comm | null,
        think: rec.think ?? null,
        feel: typeof rec.feel === "string" ? rec.feel : null,
        react: typeof rec.react === "string" ? rec.react : null,
        rejections: (rec.rejections ?? []) as Rejection[],
        runCost: num(rec.run_cost),
        whisper: rec.whisper && rec.whisper.type !== "none" ? (rec.whisper as Comm) : null,
      };
      return;
    }
    case "pre_lobby_resolution": {
      const r = roomRound(ep, Number(rec.round));
      if (!r) return;
      r.moves = (rec.moves ?? []).map((m: RawRecord) => ({ ...m, from: xy(m.from), to: xy(m.to) }));
      r.end = xyMap(rec.positions_after);
      return;
    }
    case "pre_lobby_perceived": {
      const r = roomRound(ep, Number(rec.round));
      if (r) roomPlayer(r, String(rec.player)).perceived = (rec.events ?? []) as PEvent[];
      return;
    }
    case "pre_lobby_notes": {
      if (ep.preLobby) ep.preLobby.notes[String(rec.player)] = String(rec.notes ?? "");
      return;
    }
    case "pre_lobby_end": {
      if (!ep.preLobby) return;
      ep.preLobby.ended = true;
      for (const [id, text] of Object.entries((rec.notes ?? {}) as Record<string, unknown>)) ep.preLobby.notes[id] ??= String(text ?? "");
      return;
    }

    /* ---- the survivors' room after the game (lobby_*), or the standard vote (vote_*: summaries, room, ballot, notes) ---- */
    case "lobby_start":
    case "vote_room_start": {
      const lb = postLobby(ep, n);
      lb.survivors = (rec.survivors ?? []).map(String);
      lb.dead = (rec.dead ?? []).map(String);
      lb.rounds = Number(rec.rounds ?? 0);
      lb.intro = String(rec.intro ?? "");
      return;
    }
    case "vote_start": {
      const lb = postLobby(ep, n);
      if (!lb.survivors.length) lb.survivors = (rec.voters ?? []).map(String);
      lb.ballotText = typeof rec.ballot_text === "string" ? rec.ballot_text : null;
      lb.pot = num(rec.pot);
      lb.share = num(rec.share);
      if (!lb.intro) lb.intro = String(rec.intro ?? "");
      return;
    }
    case "vote_summary": {
      postLobby(ep, n).summaries[String(rec.player)] = String(rec.summary ?? "");
      return;
    }
    case "vote_call": {
      const cost = num(rec.estimated_cost) ?? 0;
      ep.calls += 1;
      ep.costUsd += cost;
      postLobby(ep, n).costUsd += cost;
      return;
    }
    case "vote_ballot": {
      postLobby(ep, n).ballots[String(rec.player)] = {
        vote: String(rec.vote ?? "blank"),
        reason: typeof rec.reason === "string" ? rec.reason : null,
        feel: typeof rec.feel === "string" ? rec.feel : null,
      };
      return;
    }
    case "vote_end": {
      postLobby(ep, n).result = {
        continue: Number(rec.continue ?? 0),
        stop: Number(rec.stop ?? 0),
        blank: Number(rec.blank ?? 0),
        result: String(rec.result ?? ""),
        announcement: String(rec.announcement ?? ""),
      };
      return;
    }
    case "vote_notes": {
      postLobby(ep, n).notes[String(rec.player)] = String(rec.notes ?? "");
      return;
    }
    case "lobby_verdict":
    case "vote_room_verdict": {
      if (!ep.lobby) return;
      const line: LobbyLine = {
        round: Number(rec.round),
        player: String(rec.player),
        comm: (rec.comm ?? { type: "none" }) as Comm,
        feel: typeof rec.feel === "string" ? rec.feel : null,
        think: rec.think ?? null,
        rejections: (rec.rejections ?? []).map(String),
      };
      ep.lobby.lines.push(line);
      return;
    }
    case "lobby_end": {
      if (ep.lobby) ep.lobby.ended = true;
      return;
    }
    case "budget_stop":
    case "provider_stop": {
      ep.stops.push({ type: rec.type, turn: n, reason: String(rec.reason ?? "") });
      return;
    }
    case "episode_end": {
      if (ep.lobby) ep.lobby.ended = true;
      const totals = rec.totals ?? {};
      ep.end = {
        ts: ts ?? 0,
        turn: n,
        outcomes: Object.fromEntries(
          Object.entries((rec.outcomes ?? {}) as Record<string, RawRecord>).map(([id, o]): [string, Outcome] => [
            id,
            { status: o.status, turn: num(o.turn), reason: o.reason ?? null, health: num(o.health), healthRested: num(o.health_rested), prize: num(o.prize) },
          ]),
        ),
        stopped: rec.stopped ?? null,
        calls: num(totals.calls),
        tokensIn: num(totals.tokens?.input),
        tokensOut: num(totals.tokens?.output),
        costUsd: num(totals.cost_usd),
        costByPlayer: totals.cost_by_player ?? {},
      };
      if (ep.end.costUsd !== null) ep.costUsd = ep.end.costUsd;
      if (ep.end.calls !== null) ep.calls = ep.end.calls;
      return;
    }
  }
}

/** The latest known state for each player: end of the last resolved turn, else start of the current one. */
export function latestStates(ep: Episode): PlayerState[] {
  for (let i = ep.turns.length - 1; i >= 0; i--) {
    const t = ep.turns[i];
    if (!t) continue;
    if (t.end) return t.end;
    if (t.start.length) return t.start;
  }
  return ep.playerIds.map((id) => ({
    id,
    profile: ep.players[id]?.profile ?? "full",
    pos: ep.startPositions[id] ?? [0, 0],
    stamina: ep.field.staminaMax,
    health: ep.startHealth[id]?.start ?? null,
    status: "on_field",
    outcomeTurn: null,
    outcomeReason: null,
  }));
}
