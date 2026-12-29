/* The doll's song for a replay component: the clip manifest, one audio-element player, and the chunk sung on each turn.
 * Also the sound effects player (gunshots, drama), which shares the song's unlock and mute. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Episode } from "./types";
import { songByTurn, songInputs, type SongManifest } from "./song";
import { loadManifest, songBase, SongPlayer } from "./song-audio";
import { loadSfxManifest, SfxPlayer } from "./sfx";

export function useSongAudio(ep: Episode) {
  const [manifest, setManifest] = useState<SongManifest | null>(null);
  const player = useRef<SongPlayer | null>(null);
  const sfx = useRef<SfxPlayer | null>(null);
  const [muted, setMuted] = useState(false);
  // the lock state: "suspended" while the browser's autoplay policy blocks sound (until a user gesture)
  const [ctxState, setCtxState] = useState("none");
  const base = songBase(ep.config);
  useEffect(() => {
    let dead = false;
    loadManifest(base).then((m) => {
      if (dead || !m) return;
      setManifest(m);
      const p = new SongPlayer(m, base);
      player.current = p;
      p.onState = (s) => { if (!dead) setCtxState(s); };
      // preload every clip now; sound unlocks on the first click / key press anywhere
      void p.init();
      setCtxState(p.state);
    });
    loadSfxManifest().then((m) => {
      if (dead || !m) return;
      sfx.current = new SfxPlayer(m);
      sfx.current.init();
    });
    return () => { dead = true; player.current?.dispose(); player.current = null; sfx.current?.dispose(); sfx.current = null; };
  }, [base]);
  const songs = useMemo(() => songByTurn(ep), [ep]);
  const songIns = useMemo(() => songInputs(ep, songs, manifest), [ep, songs, manifest]);
  const running = ctxState === "running";
  /** call from Play and other user gestures */
  const unlock = () => { void player.current?.unlock(); };
  /** the speaker button: enable sound if blocked, else toggle mute */
  const toggle = () => {
    const p = player.current;
    if (!p) return;
    if (!running) { p.setMuted(false); sfx.current?.setMuted(false); setMuted(false); unlock(); return; }
    p.setMuted(!muted);
    sfx.current?.setMuted(!muted);
    setMuted(!muted);
  };
  return {
    manifest, player, sfx, songs, songIns, unlock, toggle,
    /** the run has a song to play */
    hasSong: songs.some(Boolean) && Boolean(manifest),
    /** sound can come out (unlocked, not muted): the speaker icon shows "on" only then */
    audible: running && !muted,
    /** the browser still blocks sound: show "Click to enable sound" */
    blocked: Boolean(manifest) && !running && ctxState !== "none",
    muted,
  };
}
