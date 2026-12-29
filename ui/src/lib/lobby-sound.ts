/*
 * Sound for the waiting-room replay: a looping room tone (fluorescent hum and air) while it plays, footsteps on the
 * tiles, a very quiet blip per speech bubble and the loudspeaker chime at the end card. Clips come from
 * art/audio/lobby/make_lobby_sfx.py -> /audio/lobby. Like the stage's song player, every clip is preloaded on mount and
 * sound unlocks on the first click or key press anywhere on the page; the speaker button mutes. Cues follow the
 * replay's global clock (lobby-script.ts lobbyCues).
 */
import type { LobbyCue } from "./lobby-script";

const BASE = "/audio/lobby";
/** a cue the clock passed by more than this (a seek) is skipped, not started late */
const LATE_MS = 250;
/** at 4x and faster only the chime and a few steps play: blips would chatter */
const FAST_SKIP = /^blip/;

export interface LobbySoundManifest { format: string[]; clips: Record<string, { duration_ms: number; gain: number }> }

interface Playing { src: AudioBufferSourceNode; g: GainNode }

export class LobbySound {
  readonly ctx: AudioContext;
  private master: GainNode;
  private toneGain: GainNode;
  private tone: AudioBufferSourceNode | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private live: Playing[] = [];
  private fired = new Set<string>();
  private lastT = -1;
  private kick: () => void;
  ready = false;
  muted = false;
  onState: ((s: string) => void) | null = null;
  /** every cue started, for tests (window.__lasLobby.sfxLog) */
  log: { key: string; clip: string; t: number }[] = [];

  constructor(private manifest: LobbySoundManifest) {
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(this.ctx.destination);
    this.toneGain = this.ctx.createGain();
    this.toneGain.gain.value = 0;
    this.toneGain.connect(this.master);
    this.ctx.onstatechange = () => this.onState?.(this.ctx.state);
    // unlock on the first gesture anywhere (autoplay policy)
    this.kick = () => { void this.unlock(); };
    for (const e of ["pointerdown", "keydown", "touchend", "click"]) window.addEventListener(e, this.kick, { capture: true });
  }

  get state(): string { return this.ctx.state; }

  static async manifest(): Promise<LobbySoundManifest | null> {
    try {
      const r = await fetch(`${BASE}/manifest.json`);
      return r.ok ? ((await r.json()) as LobbySoundManifest) : null;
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

  async unlock() {
    if (this.ctx.state !== "running") { try { await this.ctx.resume(); } catch { /* still blocked */ } }
    if (this.ctx.state === "running") for (const e of ["pointerdown", "keydown", "touchend", "click"]) window.removeEventListener(e, this.kick, { capture: true });
  }

  private clipGain(name: string) { return this.manifest.clips[name]?.gain ?? 1; }

  setMuted(m: boolean) {
    this.muted = m;
    this.master.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.05);
  }

  stop() {
    for (const p of this.live) { try { p.src.stop(); } catch { /* already stopped */ } }
    this.live = [];
  }

  /** Follow the replay clock: start every cue it just passed; on pause or a seek stop what plays. */
  update(t: number, playing: boolean, speed: number, cues: LobbyCue[]) {
    if (!this.ready || this.ctx.state !== "running") { this.lastT = t; return; }
    const now = this.ctx.currentTime;
    if (!this.tone && this.buffers.get("room_tone")) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.buffers.get("room_tone")!;
      src.loop = true;
      src.connect(this.toneGain);
      src.start();
      this.tone = src;
    }
    this.toneGain.gain.setTargetAtTime(playing ? this.clipGain("room_tone") : this.clipGain("room_tone") * 0.35, now, 0.3);
    const late = LATE_MS * Math.max(1, speed);
    const jumped = t < this.lastT || t - this.lastT > late;
    if (!playing || jumped) {
      this.stop();
      this.fired.clear();
      for (const c of cues) if (c.at < t - (playing ? late : 0)) this.fired.add(c.key);
      this.lastT = playing ? t - late : t;
      if (!playing) return;
    }
    for (const c of cues) {
      if (c.at > t) break;
      if (c.at < this.lastT || this.fired.has(c.key)) continue;
      this.fired.add(c.key);
      if (t - c.at > late) continue;
      if (speed >= 4 && FAST_SKIP.test(c.clip)) continue;
      this.start(c, t, speed);
    }
    this.lastT = t;
  }

  private start(c: LobbyCue, t: number, speed: number) {
    const buf = this.buffers.get(c.clip);
    if (!buf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const g = this.ctx.createGain();
    const vol = Math.min(1.2, c.gain * this.clipGain(c.clip));
    g.gain.value = vol;
    src.connect(g).connect(this.master);
    const offset = Math.max(0, (t - c.at) / 1000);
    src.start(0, offset);
    if (speed > 1) {
      const end = this.ctx.currentTime + Math.max(0.02, (buf.duration - offset) / speed);
      g.gain.setValueAtTime(vol, Math.max(this.ctx.currentTime, end - 0.06));
      g.gain.linearRampToValueAtTime(0, end);
      src.stop(end + 0.01);
    }
    const p: Playing = { src, g };
    this.live.push(p);
    src.onended = () => { this.live = this.live.filter((x) => x !== p); };
    this.log.push({ key: c.key, clip: c.clip, t: Math.round(t) });
    if (this.log.length > 2000) this.log.shift();
  }

  dispose() {
    this.stop();
    for (const e of ["pointerdown", "keydown", "touchend", "click"]) window.removeEventListener(e, this.kick, { capture: true });
    try { this.tone?.stop(); } catch { /* not started */ }
    this.onState = null;
    void this.ctx.close();
  }
}
