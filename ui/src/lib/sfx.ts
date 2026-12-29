/*
 * Sound effects for the replays: the gunshots, the falls and the drama of a red light (the doll's creaking turn, the
 * hit as she faces the field, a heartbeat under the stare, a riser into the first shot, the shock after the kills).
 * `sfxCues` turns one TurnScript into timed cues (turn ms); `SfxPlayer.update` fires each cue as the replay clock
 * passes it. Clips come from art/audio/sfx/make_sfx.py -> /audio/sfx. Browser only (the player).
 */
import type { TurnScript } from "./pixel";

const BASE = "/audio/sfx";
/** a cue is skipped (not started late) when the clock jumped past it by more than this (a seek) */
const LATE_MS = 250;
/** cues with an end fade out over this */
const FADE_MS = 180;
/** the riser's length: it is timed to end on the first shot */
const RISER_MS = 1600;

export interface SfxManifest {
  format: string[];
  clips: Record<string, { duration_ms: number; gain: number }>;
}

export interface SfxCue {
  /** unique within the turn */
  key: string;
  clip: string;
  at: number;
  /** turn ms the clip is faded out and stopped (null = plays out) */
  until: number | null;
  gain: number;
  /** starting this cue cuts any playing cue of the same choke group */
  choke?: string;
}

/** every victim gets its own shot; consecutive shots never repeat a take */
const SHOTS = ["shot_1", "shot_2", "shot_3", "shot_4", "shot_5"];
/** a new shot cuts the last one's echo this fast ("crack, crack, crack", not a wash) */
const CHOKE_MS = 70;

/** The sound cues of one turn, from its script (timings only; no randomness, so a replay always sounds the same). */
export function sfxCues(sc: TurnScript): SfxCue[] {
  const cues: SfxCue[] = [];
  const cue = (key: string, clip: string, at: number, until: number | null = null, gain = 1, choke?: string) =>
    cues.push({ key, clip, at: Math.max(0, at), until, gain, choke });
  const b = sc.beats;
  if (b) {
    const lead = sc.redLead;
    // she swings round (the light changed this turn): the neck creaks for the whole turn, then the hit as she faces us
    if (b.turned) {
      cue("creak", "creak", lead, b.turnEnd);
      cue("boom", "boom", b.turnEnd - 60);
    }
    const first = sc.shots.length ? Math.min(...sc.shots.map((k) => k.at)) : null;
    cue("heart", "heartbeat", b.turnEnd + 250, first ?? b.frozenEnd + 400, 1);
    if (first !== null) {
      cue("riser", "riser", Math.max(b.stareEnd, first - RISER_MS), first);
      cue("shock", "shock", b.killEnd);
    } else cue("relief", "relief", b.frozenEnd - 200);
  }
  sc.shots.forEach((k, i) => {
    cue(`shot:${k.id}`, SHOTS[i % SHOTS.length], k.at, null, 1, "shot");
    // the body hits the ground at the end of its fall
    const fall = (sc.actors[k.id] ?? []).find((s) => s.kind === "fall" && s.t0 >= k.at - 1 && !s.loop);
    if (fall) cue(`thud:${k.id}`, i % 2 ? "thud_2" : "thud_1", fall.t1 - 90, null, k.group ? 0.7 : 1);
  });
  if (sc.sideways !== null) cue("tick", "tick", sc.sideways);
  if (sc.turnBack) cue("creak-back", "creak", 0, sc.turnBack.end, 0.6);
  return cues.sort((a, b2) => a.at - b2.at);
}

export async function loadSfxManifest(): Promise<SfxManifest | null> {
  try {
    const r = await fetch(`${BASE}/manifest.json`);
    return r.ok ? ((await r.json()) as SfxManifest) : null;
  } catch {
    return null;
  }
}

interface Playing { key: string; el: HTMLAudioElement; until: number | null; vol: number; fade: number; choke?: string }

export class SfxPlayer {
  private base = new Map<string, HTMLAudioElement>();
  private ext = "ogg";
  private live: Playing[] = [];
  private fired = new Set<string>();
  private lastTurn = -1;
  private lastT = 0;
  muted = false;
  volume = 0.9;
  /** every cue started, for tests (window.__lasStage.sfxLog) */
  log: { turn: number; key: string; clip: string; t: number }[] = [];

  constructor(private manifest: SfxManifest) {}

  /** One preloaded element per clip; each cue plays a clone, so shots can overlap. */
  init() {
    if (this.base.size) return;
    const probe = document.createElement("audio");
    this.ext = this.manifest.format.includes("ogg") && probe.canPlayType('audio/ogg; codecs="vorbis"') ? "ogg" : "mp3";
    for (const name of Object.keys(this.manifest.clips)) {
      const el = new Audio(`${BASE}/${name}.${this.ext}`);
      el.preload = "auto";
      this.base.set(name, el);
    }
  }

  setMuted(m: boolean) {
    this.muted = m;
    for (const p of this.live) p.el.volume = m ? 0 : p.vol;
  }

  stop() {
    for (const p of this.live) p.el.pause();
    this.live = [];
  }

  /** Follow the replay clock: start every cue the clock just passed; stop all on pause or a seek (cues skipped over stay silent). */
  update(turn: number, t: number, playing: boolean, speed: number, cues: SfxCue[]) {
    if (!this.base.size) return;
    const late = LATE_MS * Math.max(1, speed);
    const newTurn = turn !== this.lastTurn;
    // the replay rolling into the next turn is not a jump (its first cues still play; the last turn's tails ring out)
    const jumped = newTurn ? t > late : t < this.lastT || t - this.lastT > late;
    if (newTurn) {
      this.fired.clear();
      this.lastTurn = turn;
      this.lastT = Math.min(t, -1);
      this.live = this.live.filter((p) => p.until === null || (p.el.pause(), false));
    }
    if (!playing || jumped) {
      this.stop();
      // after a seek, cues already behind the clock stay silent
      for (const c of cues) if (c.at < t) this.fired.add(c.key);
      this.lastTurn = turn;
      this.lastT = t;
      return;
    }
    for (const c of cues) {
      if (c.at > t || c.at < this.lastT || this.fired.has(c.key)) continue;
      this.fired.add(c.key);
      if (t - c.at > LATE_MS * Math.max(1, speed) || (c.until !== null && t >= c.until)) continue;
      this.start(turn, c, t, speed);
    }
    this.live = this.live.filter((p) => {
      if (p.el.ended) return false;
      if (p.until === null) return true;
      const left = p.until - t;
      if (left <= 0) { p.el.pause(); return false; }
      p.el.volume = this.muted ? 0 : p.vol * Math.min(1, left / p.fade);
      return true;
    });
    for (const p of this.live) if (p.el.playbackRate !== speed) p.el.playbackRate = speed;
    this.lastT = t;
  }

  private start(turn: number, c: SfxCue, t: number, speed: number) {
    const src = this.base.get(c.clip);
    if (!src) return;
    const el = src.cloneNode() as HTMLAudioElement;
    const vol = Math.min(1, this.volume * c.gain * (this.manifest.clips[c.clip]?.gain ?? 1));
    el.volume = this.muted ? 0 : vol;
    el.playbackRate = speed;
    el.currentTime = Math.max(0, (t - c.at) / 1000);
    if (c.choke) for (const q of this.live) if (q.choke === c.choke) { q.until = t + CHOKE_MS * speed; q.fade = CHOKE_MS * speed; }
    const p: Playing = { key: c.key, el, until: c.until, vol, fade: FADE_MS, choke: c.choke };
    this.live.push(p);
    el.play().then(() => {
      this.log.push({ turn, key: c.key, clip: c.clip, t: Math.round(t) });
      if (this.log.length > 500) this.log.shift();
    }).catch(() => { this.live = this.live.filter((x) => x !== p); }); // still locked (no click yet)
  }

  dispose() {
    this.stop();
    for (const el of this.base.values()) el.src = "";
    this.base.clear();
  }
}
