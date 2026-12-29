/*
 * Sound for the Bridge replay: the cue lists (pure, deterministic) and a small Web Audio player with a looping chasm
 * ambience that ducks under falls and title stings. Clips come from art/audio/bridge/make_bridge_sfx.py ->
 * /audio/bridge. Video mode schedules cues on the video clock (so fast-forwarded turns get a few light steps, not a pile
 * of turn-time cues); live mode schedules them on each turn's own clock. The Freeze sfx player (sfx.ts) is untouched.
 */
import { TIMING, type BridgeEpisode, type PhaseScript } from "./bridge";
import { mapInv, type Video, type VSeg } from "./bridge-video";

const BASE = "/audio/bridge";
/** a cue is skipped (not started late) when the clock jumped past it by more than this */
const LATE_MS = 250;
/** ambience level relative to its clip gain, and while ducked */
const AMB_DUCKED = 0.4;
/** each cue fades out over this when its picture moment ends (fast playback) */
const END_FADE_S = 0.07;
/** at 4x and faster only these play (one scream per fall burst); footsteps, rope, groan, debris, heartbeat drop out */
const KEY_CLIPS = /^(snap|scream_|pa_chime|sting_|swell_relief|meanwhile|knock_hit)/;
/** at 4x: a scream this close (clock ms) after another one is skipped */
const SCREAM_GAP_MS = 1500;

export interface BCue {
  key: string;
  clip: string;
  /** ms on the clock it is scheduled on (video ms or turn ms) */
  at: number;
  gain: number;
  /** duck the ambience for this long (ms on that clock) */
  duck?: number;
}
export interface BridgeSoundManifest { format: string[]; screams?: string; clips: Record<string, { duration_ms: number; gain: number }> }

/** Deterministic small hash (variants per player and turn). */
export function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const SCREAMS = ["scream_m_1", "scream_m_2", "scream_f_1"];
const stepClip = (player: string, turn: number) => `step_wood_${(hashStr(`${player}:${turn}`) % 4) + 1}`;
const stoneClip = (player: string) => `step_stone_${(hashStr(player) % 2) + 1}`;
const screamClip = (player: string) => SCREAMS[hashStr(`scream:${player}`) % SCREAMS.length];

/** A sound event of a phase, in phase (turn) ms. */
interface Ev { kind: "step" | "cross" | "block" | "groan" | "snap" | "drop" | "chime" | "jump" | "land" | "knock" | "jostle"; at: number; player: string; group: number }

/** The sound events of one phase (turn) for the given groups (all when `groups` is empty). */
export function phaseEvents(ep: BridgeEpisode, sc: PhaseScript, groups: number[] = []): Ev[] {
  const out: Ev[] = [];
  const want = (g: number) => !groups.length || groups.includes(g);
  const n = sc.phase;
  if (n < 1 || n > ep.turns.length) return out;
  const turn = ep.turns[n - 1];
  for (const g of ep.groups) {
    if (!want(g.group)) continue;
    for (const id of g.members) {
      for (const s of sc.actors[id] ?? []) {
        if (s.jump) {
          // a jump (line bridge): the push-off, then the landing (a heavy plank thump) or the far ledge
          const crossed = sc.crossings.some((c) => c.player === id);
          out.push({ kind: "jump", at: s.t0 + 30, player: id, group: g.group });
          out.push({ kind: crossed ? "cross" : "land", at: s.t1 - 40, player: id, group: g.group });
        } else if (s.kind === "walk" && s.hop) {
          const crossed = sc.crossings.some((c) => c.player === id);
          out.push({ kind: crossed ? "cross" : "step", at: s.t1 - 40, player: id, group: g.group });
        } else if (s.kind === "bump") out.push({ kind: "block", at: s.t0 + 160, player: id, group: g.group });
        else if (s.drop) out.push({ kind: "drop", at: s.t0, player: id, group: g.group });
      }
    }
    for (const b of sc.breaks) if (b.group === g.group) {
      out.push({ kind: "groan", at: b.at - TIMING.crackMs + 20, player: b.player, group: b.group });
      out.push({ kind: "snap", at: b.at, player: b.player, group: b.group });
    }
  }
  for (const k of sc.knocks) if (want(k.group)) out.push({ kind: k.knocked ? "knock" : "jostle", at: k.at, player: k.over, group: k.group });
  if (turn.announcements.length) out.push({ kind: "chime", at: TIMING.bannerAt - 120, player: "", group: 0 });
  return out.sort((a, b) => a.at - b.at || a.player.localeCompare(b.player));
}

/** Cues of one event at time `at` on the target clock. `light`: a fast-forwarded turn (quiet steps, no rope). */
function evCues(e: Ev, at: number, n: number, key: string, light = false, broke = false): BCue[] {
  const c: BCue[] = [];
  switch (e.kind) {
    case "step":
      c.push({ key: `${key}:step:${e.player}`, clip: stepClip(e.player, n), at, gain: light ? 0.45 : 0.9 });
      if (!light && hashStr(`rope:${e.player}:${n}`) % 3 === 0) c.push({ key: `${key}:rope:${e.player}`, clip: `rope_sway_${(hashStr(e.player) % 2) + 1}`, at: at + 90, gain: 0.8 });
      break;
    case "cross":
      c.push({ key: `${key}:stone:${e.player}`, clip: stoneClip(e.player), at, gain: 1 });
      c.push({ key: `${key}:relief:${e.player}`, clip: "swell_relief", at: at + 120, gain: 0.8 });
      break;
    case "block":
      c.push({ key: `${key}:block:${e.player}`, clip: stepClip(e.player, n + 7), at, gain: 0.35 });
      break;
    case "groan":
      c.push({ key: `${key}:groan:${e.player}`, clip: "groan", at, gain: 1 });
      break;
    case "snap":
      c.push({ key: `${key}:snap:${e.player}`, clip: "snap", at, gain: 1, duck: 3500 });
      c.push({ key: `${key}:debris:${e.player}`, clip: "debris", at: at + 140, gain: 0.9 });
      break;
    case "drop":
      c.push({ key: `${key}:whoosh:${e.player}`, clip: "fall_whoosh", at: at + 60, gain: 0.9, duck: broke ? undefined : 3000 });
      c.push({ key: `${key}:scream:${e.player}`, clip: screamClip(e.player), at: at + 180, gain: 1 });
      break;
    case "chime":
      c.push({ key: `${key}:chime`, clip: "pa_chime", at, gain: 1 });
      break;
    case "jump":
      c.push({ key: `${key}:jump:${e.player}`, clip: "jump_launch", at, gain: light ? 0.5 : 1 });
      break;
    case "land":
      c.push({ key: `${key}:land:${e.player}`, clip: "land_thud", at, gain: light ? 0.5 : 1 });
      if (!light) c.push({ key: `${key}:landrope:${e.player}`, clip: `rope_sway_${(hashStr(e.player) % 2) + 1}`, at: at + 60, gain: 0.9 });
      break;
    case "knock":
      c.push({ key: `${key}:knock:${e.player}`, clip: "knock_hit", at, gain: 1, duck: 2500 });
      break;
    case "jostle":
      c.push({ key: `${key}:jostle:${e.player}`, clip: "knock_hit", at, gain: 0.45 });
      c.push({ key: `${key}:jrope:${e.player}`, clip: `rope_sway_${(hashStr(e.player) % 2) + 1}`, at: at + 40, gain: 1 });
      break;
  }
  return c;
}

/** Live mode: one turn's cues on the turn clock (all bridges; screams for at most two falls, steps a little quieter). */
export function liveCues(ep: BridgeEpisode, sc: PhaseScript): BCue[] {
  const evs = phaseEvents(ep, sc);
  const out: BCue[] = [];
  let screams = 0;
  const fall = evs.some((e) => e.kind === "drop");
  const once = new Set(["groan", "snap", "debris", "fall_whoosh"]);
  for (const e of evs) {
    const cs = evCues(e, e.at, sc.phase, `p${sc.phase}`, false, sc.breaks.some((b) => b.player === e.player));
    for (const c of cs) {
      if (c.clip.startsWith("scream")) { if (screams++ >= 2) continue; }
      // simultaneous breaks on two bridges: one crack, one whoosh (stacked copies only get louder)
      if (once.has(c.clip) && out.some((o) => o.clip === c.clip && Math.abs(o.at - c.at) < 250)) continue;
      if (c.clip === "pa_chime" && fall) { c.at += 900; c.gain = 0.7; }
      if (c.clip.startsWith("step_wood")) c.gain *= 0.7;
      // many bridges at once: at most two of a kind (steps, jumps, landings, ropes, knocks) within 200 ms
      const fam = c.clip.replace(/_\d+$/, "");
      if (out.filter((o) => o.clip.replace(/_\d+$/, "") === fam && Math.abs(o.at - c.at) < 200).length >= 2) continue;
      out.push(c);
    }
  }
  if (sc.breaks.length) out.push({ key: `p${sc.phase}:heart`, clip: "heartbeat_slow", at: Math.max(0, sc.breaks[0].at - 2100), gain: 0.8 });
  return dedupe(out).sort((a, b) => a.at - b.at);
}

/** Video mode: every cue of the whole video on the video clock. */
export function videoCues(ep: BridgeEpisode, video: Video, scripts: PhaseScript[]): BCue[] {
  const out: BCue[] = [];
  const toV = (seg: VSeg, phaseMs: number) => seg.start + mapInv(seg.map, phaseMs);
  for (const seg of video.segments) {
    const k = `v${seg.i}`;
    const sc = scripts[seg.phase];
    switch (seg.kind) {
      case "opening": out.push({ key: `${k}:sting`, clip: "sting_title", at: seg.start + 250, gain: 1, duck: 3000 }); break;
      case "title": out.push({ key: `${k}:sting`, clip: "sting_title", at: seg.start + 80, gain: 0.85, duck: 2500 }); break;
      case "finale": out.push({ key: `${k}:swell`, clip: "swell_relief", at: seg.start + 200, gain: 1 }); break;
      case "end": out.push({ key: `${k}:sting`, clip: "sting_end", at: seg.start + 80, gain: 1, duck: 3000 }); break;
      case "meanwhile": {
        const b = sc.breaks.find((x) => x.group === seg.group);
        let at = b?.at ?? null;
        if (at === null) for (const id of ep.groups.find((x) => x.group === seg.group)?.members ?? []) for (const s of sc.actors[id] ?? []) if (s.drop && at === null) at = s.t0;
        out.push({ key: `${k}:far`, clip: "meanwhile", at: Math.max(seg.start, toV(seg, at ?? 0)), gain: 1 });
        break;
      }
      case "teams": out.push({ key: `${k}:sting`, clip: "sting_title", at: seg.start + 80, gain: 0.7, duck: 2500 }); break;
      case "montage": {
        // the montage: light cues only (the key ones of its bridges: snaps, knocks, one scream a turn)
        if (seg.phase === 0) { out.push({ key: `${k}:sting`, clip: "sting_title", at: seg.start + 60, gain: 0.6, duck: 1500 }); break; }
        let screams = 0;
        for (const e of phaseEvents(ep, sc, seg.focus)) {
          if (!["snap", "drop", "knock", "chime", "cross"].includes(e.kind)) continue;
          for (const c of evCues(e, toV(seg, e.at), seg.phase, k, true)) {
            if (c.clip.startsWith("scream_") && screams++ >= 1) continue;
            if (c.clip === "debris" || c.clip === "swell_relief") continue;
            out.push({ ...c, gain: c.gain * 0.75 });
          }
        }
        break;
      }
      case "turn": case "routine": case "wait": {
        const evs = phaseEvents(ep, sc, [seg.group]);
        if (seg.kind === "turn") {
          if (seg.fallAt !== null) out.push({ key: `${k}:heart`, clip: "heartbeat_slow", at: seg.start + seg.fallAt + 50, gain: 1 });
          const fall = evs.some((e) => e.kind === "drop");
          for (const e of evs) {
            const cs = evCues(e, toV(seg, e.at), seg.phase, k, false, sc.breaks.some((b) => b.player === e.player));
            if (e.kind === "chime" && fall) for (const c of cs) { c.at += 900; c.gain = 0.7; }
            out.push(...cs);
          }
        } else {
          // fast-forwarded: the chime (it is a real event), and at most two light footsteps
          let steps = 0;
          for (const e of evs) {
            if (e.kind === "chime") out.push(...evCues(e, toV(seg, e.at), seg.phase, k));
            else if ((e.kind === "step" || e.kind === "block" || e.kind === "land") && steps++ < 2) out.push(...evCues(e, toV(seg, e.at), seg.phase, k, true));
          }
        }
        break;
      }
    }
  }
  return dedupe(out).sort((a, b) => a.at - b.at);
}

function dedupe(cs: BCue[]): BCue[] {
  const seen = new Set<string>();
  return cs.filter((c) => (seen.has(c.key) ? false : (seen.add(c.key), true)));
}

/* ---------- the player ---------- */

interface Playing { key: string; src: AudioBufferSourceNode; g: GainNode }

export class BridgeSound {
  readonly ctx: AudioContext;
  private master: GainNode;
  private ambGain: GainNode;
  private amb: AudioBufferSourceNode | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private live: Playing[] = [];
  private fired = new Set<string>();
  private lastKey = "";
  private lastT = 0;
  private duckUntil = 0;
  private lastScream = -1e9;
  ready = false;
  muted = false;
  /** every cue started, for tests (window.__lasBridge.sfxLog) */
  log: { clock: string; key: string; clip: string; t: number }[] = [];

  constructor(private manifest: BridgeSoundManifest) {
    this.ctx = new AudioContext();
    const comp = this.ctx.createDynamicsCompressor(); // a gentle limiter: nothing clips when falls stack up
    comp.threshold.value = -10; comp.knee.value = 6; comp.ratio.value = 8; comp.attack.value = 0.003; comp.release.value = 0.25;
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.85;
    this.master.connect(comp).connect(this.ctx.destination);
    this.ambGain = this.ctx.createGain();
    this.ambGain.gain.value = 0;
    this.ambGain.connect(this.master);
  }

  static async manifest(): Promise<BridgeSoundManifest | null> {
    try {
      const r = await fetch(`${BASE}/manifest.json`);
      return r.ok ? ((await r.json()) as BridgeSoundManifest) : null;
    } catch {
      return null;
    }
  }

  async load() {
    const probe = document.createElement("audio");
    const ext = this.manifest.format.includes("ogg") && probe.canPlayType('audio/ogg; codecs="vorbis"') ? "ogg" : "mp3";
    await Promise.all(Object.keys(this.manifest.clips).map(async (name) => {
      try {
        const data = await fetch(`${BASE}/${name}.${ext}`).then((r) => r.arrayBuffer());
        this.buffers.set(name, await this.ctx.decodeAudioData(data));
      } catch { /* a missing clip stays silent */ }
    }));
    this.ready = true;
  }

  private clipGain(name: string) { return this.manifest.clips[name]?.gain ?? 1; }

  setMuted(m: boolean) {
    this.muted = m;
    this.master.gain.setTargetAtTime(m ? 0 : 0.85, this.ctx.currentTime, 0.05);
    if (!m && this.ctx.state !== "running") void this.ctx.resume();
  }

  stop() {
    for (const p of this.live) { try { p.src.stop(); } catch { /* already stopped */ } }
    this.live = [];
  }

  /** Follow the replay clock (`clock` names it: "video" or a turn): start every cue it just passed; on pause or a seek stop. */
  update(clock: string, t: number, playing: boolean, speed: number, cues: BCue[]) {
    if (!this.ready) return;
    const now = this.ctx.currentTime;
    // the ambience loops while the replay plays, ducked under falls and stings
    if (playing && !this.amb && this.buffers.get("amb_chasm")) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.buffers.get("amb_chasm")!;
      src.loop = true;
      src.connect(this.ambGain);
      src.start();
      this.amb = src;
    }
    const ambTarget = playing ? this.clipGain("amb_chasm") * (now < this.duckUntil ? AMB_DUCKED : 1) : 0;
    this.ambGain.gain.setTargetAtTime(ambTarget, now, playing ? 0.25 : 0.12);

    const late = LATE_MS * Math.max(1, speed);
    const newClock = clock !== this.lastKey;
    const jumped = newClock ? t > late : t < this.lastT || t - this.lastT > late;
    if (newClock) {
      this.lastScream = -1e9;
      this.fired.clear();
      this.lastKey = clock;
      this.lastT = Math.min(t, -1);
    }
    if (!playing || jumped) {
      this.stop();
      // after a seek (either way) the cues behind the clock count as played, except those just behind it: a cue the
      // clock passed within the late window still starts (from its offset) once playback runs
      this.fired.clear();
      this.lastScream = -1e9;
      for (const c of cues) if (c.at < t - late) this.fired.add(c.key);
      this.lastT = playing ? t - late : t;
      if (!playing) return;
    }
    for (const c of cues) {
      if (c.at > t) break;
      if (c.at < this.lastT || this.fired.has(c.key)) continue;
      this.fired.add(c.key);
      if (t - c.at > late) continue;
      if (speed >= 4) {
        if (!KEY_CLIPS.test(c.clip)) continue;
        if (c.clip.startsWith("scream_")) { if (c.at - this.lastScream < SCREAM_GAP_MS) continue; this.lastScream = c.at; }
      }
      this.start(clock, c, t, speed);
    }
    this.lastT = t;
  }

  private start(clock: string, c: BCue, t: number, speed: number) {
    const buf = this.buffers.get(c.clip);
    if (!buf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const g = this.ctx.createGain();
    const vol = Math.min(1.2, c.gain * this.clipGain(c.clip));
    g.gain.value = vol;
    src.connect(g).connect(this.master);
    // always at the natural pitch and speed (no chipmunks at 2x, no stretching at 0.5x)
    const offset = Math.max(0, (t - c.at) / 1000);
    src.start(0, offset);
    if (speed > 1) {
      // faster playback: the picture moment the clip belongs to is over after (duration - offset) / speed real seconds
      const end = this.ctx.currentTime + Math.max(0.02, (buf.duration - offset) / speed);
      g.gain.setValueAtTime(vol, Math.max(this.ctx.currentTime, end - END_FADE_S));
      g.gain.linearRampToValueAtTime(0, end);
      src.stop(end + 0.01);
    }
    const p: Playing = { key: c.key, src, g };
    this.live.push(p);
    src.onended = () => { this.live = this.live.filter((x) => x !== p); };
    if (c.duck) this.duckUntil = Math.max(this.duckUntil, this.ctx.currentTime + c.duck / 1000 / Math.max(0.25, speed));
    this.log.push({ clock, key: c.key, clip: c.clip, t: Math.round(t) });
    if (this.log.length > 2000) this.log.shift();
  }

  dispose() {
    this.stop();
    try { this.amb?.stop(); } catch { /* not started */ }
    void this.ctx.close();
  }
}
