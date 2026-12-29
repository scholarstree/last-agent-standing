/*
 * HTML audio-element playback of the doll's song for the replays (the same path as playing the .ogg file directly,
 * which works where Web Audio stayed silent in some browsers). The replay loop calls `update()` every frame with the turn,
 * the turn clock and the turn's ScriptSong; the player starts, re-anchors (seek, speed change) or stops the chunk so
 * the audio follows the replay clock. Browser only.
 *
 * One preloaded <audio> per clip. Locked until the first play() a user gesture allows; the cut is a short volume fade.
 */
import type { ScriptSong } from "./pixel";
import { CINE } from "./pixel";
import type { SongManifest } from "./song";

const BASE = "/audio/doll";
/** decisions 137: episodes with this wording file sing "Still the river, still the stone!" (clips in /audio/doll2) */
const SHORT_SONG_FILE = "content/perception-doll-head-2.yaml";

/** The clip folder for an episode's song: the short song's when its config uses that wording file. */
export function songBase(config: Record<string, unknown> | null | undefined): string {
  return config?.perception_wording_file === SHORT_SONG_FILE ? "/audio/doll2" : BASE;
}
/** drift (ms of clip time) the player tolerates; past it the tempo is nudged (pitch kept) until it is back in sync */
const DRIFT_MS = 40;
/** only a jump this large (a seek) re-positions the clip; anything smaller is caught up by the nudge, never skipped */
const JUMP_MS = 450;
/** the largest tempo nudge, as a fraction of the speed */
const NUDGE = 0.08;
/** a clip stopped before its end (pause, seek, turn change) fades out this fast instead of clicking off */
const STOP_FADE_MS = 90;
/** the picture waits at most this long for a clip to start sounding */
const START_WAIT_MS = 400;

export interface SongLogEntry {
  turn: number;
  file: string;
  /** turn ms when the clip (re)started, and the offset into the clip */
  t: number;
  offset: number;
  /** turn ms the clip is scheduled to start (ScriptSong.at) and to be cut (null = plays out) */
  at: number;
  cutAt: number | null;
  speed: number;
  wall: number;
  /** a re-anchor of the playing clip (seek, speed change, drift): how far the audio was off, ms */
  reanchor?: number;
}

export async function loadManifest(base: string = BASE): Promise<SongManifest | null> {
  try {
    const r = await fetch(`${base}/manifest.json`);
    return r.ok ? ((await r.json()) as SongManifest) : null;
  } catch {
    return null;
  }
}

export class SongPlayer {
  /** "none" before init, "suspended" while the browser blocks play(), "running" once a play() has succeeded */
  state = "none";
  private els = new Map<string, HTMLAudioElement>();
  private ext = "ogg";
  private cur: { key: string; el: HTMLAudioElement; speed: number; cutAt: number | null; started: boolean; from: number; wall: number } | null = null;
  private retryAt = 0;
  private gestureOff: (() => void) | null = null;
  muted = false;
  volume = 0.9;
  /** called whenever the lock state changes (suspended -> running after a gesture) */
  onState: ((state: string) => void) | null = null;
  /** every clip start, for tests (window.__lasStage.songLog) */
  log: SongLogEntry[] = [];

  constructor(private manifest: SongManifest, private base: string = BASE) {}

  private setState(s: string) {
    if (s === this.state) return;
    this.state = s;
    this.onState?.(s);
  }

  /** Create one preloaded audio element per clip; unlock on the first click / key press anywhere on the page. */
  init(): Promise<void> {
    if (this.els.size) return Promise.resolve();
    const probe = document.createElement("audio");
    this.ext = this.manifest.format.includes("ogg") && probe.canPlayType('audio/ogg; codecs="vorbis"') ? "ogg" : "mp3";
    const files = [...Object.values(this.manifest.verses).flat(), ...(this.manifest.slow ? [this.manifest.slow["1"]] : []), ...Object.values(this.manifest.full ?? {})].map((c) => c.file);
    for (const f of files) {
      const el = new Audio(`${this.base}/${f}.${this.ext}`);
      el.preload = "auto";
      this.els.set(f, el);
    }
    this.setState("suspended");
    const kick = () => { void this.unlock(); };
    const evs = ["pointerdown", "keydown", "touchend", "click"] as const;
    for (const e of evs) window.addEventListener(e, kick, { capture: true, passive: true });
    this.gestureOff = () => { for (const e of evs) window.removeEventListener(e, kick, { capture: true }); };
    console.info(`[song] ${files.length} clips (.${this.ext}) loading; sound unlocks on the first click`);
    return Promise.resolve();
  }

  /** "turn:clip" of the chunk sounding now, or null */
  get playingKey(): string | null {
    return this.cur?.key ?? null;
  }

  /** True once audio can actually be heard. */
  get running(): boolean {
    return this.state === "running";
  }

  /** Call from a user gesture: a muted play() of one clip proves the page may play sound. */
  unlock(): Promise<void> {
    void this.init();
    if (this.state === "running") return Promise.resolve();
    const el = this.els.values().next().value as HTMLAudioElement | undefined;
    if (!el) return Promise.resolve();
    const wasMuted = el.muted;
    el.muted = true;
    return el.play().then(() => {
      el.pause();
      el.currentTime = 0;
      el.muted = wasMuted;
      this.setState("running");
      console.info("[song] sound unlocked");
    }).catch(() => { el.muted = wasMuted; });
  }

  /**
   * The replay clock as the song hears it: turn ms of the sounding clip for `song` (this turn's chunk), or null when the
   * song isn't the clock (nothing sounding, another clip, locked). While a clip is starting, it holds the moment it was
   * started from, so the picture waits for the voice instead of running ahead of it.
   */
  clock(turn: number, song: ScriptSong | null): number | null {
    const c = this.cur;
    if (!c || !song || c.key !== `${song.key ?? turn}:${song.file}` || this.state !== "running") return null;
    // (never longer than START_WAIT_MS: a clip that won't start must not freeze the replay)
    if (!c.started) return performance.now() - c.wall < START_WAIT_MS ? song.at + c.from : null;
    if (c.el.paused || c.el.ended) return null;
    return song.at + c.el.currentTime * 1000;
  }

  /** The sounding clip's state, for tests (window.__lasStage.songState). */
  debugState() {
    const c = this.cur;
    if (!c) return { state: this.state, cur: null };
    const e = c.el;
    return { state: this.state, cur: c.key, started: c.started, from: c.from, paused: e.paused, t: e.currentTime, ready: e.readyState, net: e.networkState, err: e.error?.code ?? null, rate: e.playbackRate };
  }

  /** Rough level for tests: 0.1 while a clip is audibly playing, else 0. */
  level(): number {
    const c = this.cur;
    return c && !c.el.paused && !this.muted && c.el.volume > 0 ? 0.1 : 0;
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.cur) this.cur.el.volume = m ? 0 : this.volume;
  }

  /** (no stereo pan with audio elements; kept for the callers) */
  setPan(_x: number) { /* no-op */ }

  stop() {
    const c = this.cur;
    this.cur = null;
    if (!c) return;
    const el = c.el, v0 = el.volume, t0 = performance.now();
    if (el.paused || v0 === 0) { el.pause(); return; }
    const step = () => {
      if (this.cur?.el === el) return; // started again meanwhile
      const u = (performance.now() - t0) / STOP_FADE_MS;
      if (u >= 1) { el.pause(); el.volume = v0; return; }
      el.volume = v0 * (1 - u);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /**
   * Follow the replay clock: `t` = ms into turn `turn`, `song` = that turn's chunk. Starts the chunk at the right offset,
   * re-anchors after a seek or a speed change, and stops it when the turn changes, on pause, or at a cut.
   */
  update(turn: number, t: number, playing: boolean, speed: number, song: ScriptSong | null) {
    if (!this.els.size) return;
    const el = song ? this.els.get(song.file) : undefined;
    const dur = el && Number.isFinite(el.duration) && el.duration > 0 ? el.duration * 1000 : song?.dur ?? 0;
    const end = song ? song.cutAt ?? song.at + dur : 0;
    const want = playing && song && el && t >= song.at && t < end ? `${song.key ?? turn}:${song.file}` : null;
    const c = this.cur;
    if (!want) { if (c) this.stop(); return; }
    const offset = t - song!.at;
    if (c && c.key === want) {
      // the cut: fade the last CINE.songCutFadeMs before cutAt
      if (song!.cutAt !== null) {
        const left = song!.cutAt - t;
        c.el.volume = this.muted ? 0 : this.volume * Math.max(0, Math.min(1, left / CINE.songCutFadeMs));
      }
      const pos = c.el.currentTime * 1000;
      const err = offset - pos; // > 0: the audio is behind the replay
      if (c.speed === speed && Math.abs(err) < JUMP_MS * Math.max(1, speed)) {
        // small drift (the clip starts a little late, frames stutter): speed the clip up or down a touch, never skip
        const nudge = Math.abs(err) < DRIFT_MS ? 0 : Math.max(-NUDGE, Math.min(NUDGE, err / 1000));
        const rate = speed * (1 + nudge);
        if (Math.abs(c.el.playbackRate - rate) > 0.005) c.el.playbackRate = rate;
        return;
      }
      this.log.push({ turn, file: song!.file, t: Math.round(t), offset: Math.round(offset), at: song!.at, cutAt: song!.cutAt, speed, wall: Math.round(performance.now()), reanchor: Math.round(pos - offset) });
      c.el.playbackRate = speed;
      c.el.currentTime = Math.max(0, offset / 1000);
      c.speed = speed;
      return;
    } else if (c) this.stop();
    if (this.state !== "running" && performance.now() < this.retryAt) return; // locked: retry now and then
    const a = el!;
    a.preservesPitch = true;
    a.currentTime = Math.max(0, offset / 1000);
    a.playbackRate = speed;
    a.volume = this.muted ? 0 : this.volume;
    const key = want;
    this.cur = { key, el: a, speed, cutAt: song!.cutAt, started: false, from: Math.max(0, offset), wall: performance.now() };
    a.play().then(() => {
      if (this.cur?.key === key) this.cur.started = true;
      this.setState("running");
      console.info(`[song] turn ${turn} t=${Math.round(t)}ms: ${song!.file} from ${Math.round(offset)}ms${song!.cutAt !== null ? ` (cut at t=${song!.cutAt})` : ""} x${speed}`);
      this.log.push({ turn, file: song!.file, t: Math.round(t), offset: Math.round(offset), at: song!.at, cutAt: song!.cutAt, speed, wall: Math.round(performance.now()) });
      if (this.log.length > 500) this.log.shift();
    }).catch(() => {
      // blocked by the autoplay policy until a click
      if (this.cur?.key === key) this.cur = null;
      this.setState("suspended");
      this.retryAt = performance.now() + 700;
    });
  }

  dispose() {
    this.gestureOff?.();
    this.onState = null;
    this.stop();
    for (const el of this.els.values()) { el.src = ""; }
    this.els.clear();
  }
}
