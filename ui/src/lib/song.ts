/*
 * The doll's sung song (perception.lyrics, decisions 64, 65, 95): which chunk of the line is sung on each turn, read
 * from the log. Isomorphic: no DOM, no Node imports. Playback lives in song-audio.ts.
 *
 * Source, best first:
 *   1. episode_start `song_plan` (logged with perception.tempo_noise: the plan after the rough tempo was applied);
 *   2. the "sung" event in any hearing player's NOW block (`{kind: "song", key: "sung", verse: L, chunk: i, words}`);
 *   3. with perception.lyrics on but nobody hearing: the plan recomputed from the light schedule and cues
 *      (light.py song_verses; exact when tempo_noise is off).
 * A verse of L turns sings chunks 0..L-1; chunk L-1 is the final one ("...turn to bone!", or "...still the stone!"
 * with the short song of decisions 137), sung on the warning turn.
 * An unwarned red cuts the verse: that red turn still sings a non-final chunk, then "The song stopped suddenly."
 */
import type { Episode } from "./types";
import type { SongIn } from "./pixel";

export interface SongTurn {
  /** planned verse length L (1..5): picks the lyric and the tempo */
  verseLen: number;
  /** 0-based chunk index */
  chunk: number;
  words: string | null;
  /** the line's last chunk ("...bone!"): the doll turns next (or, on a false alarm, the song carries on) */
  final: boolean;
  /** sung on an unwarned red: the song stops suddenly part way through */
  cut: boolean;
  /** a final chunk followed by another green turn */
  falseAlarm: boolean;
}

/** One clip of public/audio/doll/manifest.json. */
export interface SongClip {
  file: string;
  text: string;
  duration_ms: number;
  final: boolean;
  /** ms into the clip where the last word ("bone") starts (final chunks only) */
  last_word_ms?: number;
  /** ms into the verse's whole take (SongManifest.full) where this chunk starts */
  full_at_ms?: number;
}
export interface SongManifest {
  format: string[];
  verses: Record<string, SongClip[]>;
  /** the one-turn verse sung slowly and whole: used for the first `count` one-turn verses of an episode (a replay
   * choice, so the crushed line isn't the first thing heard), the crushed clip after */
  slow?: { "1": SongClip; count: number };
  /** each verse's whole take (verse length -> clip), played straight through across the verse's turns */
  full?: Record<string, { file: string; duration_ms: number }>;
}

/** light.py song_verses: (L, chunk) per turn from the schedule and the song cues. */
function recompute(ep: Episode): ([number, number] | null)[] {
  const sch = ep.lightSchedule;
  const T = sch.length;
  const cue = (t: number) => Boolean(ep.cues[t - 1]?.song);
  const singing = (t: number) => {
    if (sch[t - 1] === "green") return true;
    const prevRed = t >= 2 && sch[t - 2] === "red";
    return !prevRed && !(t >= 2 && cue(t - 1)); // an unwarned red still sings ("playing")
  };
  const out: ([number, number] | null)[] = new Array(T).fill(null);
  let i = 0;
  while (i < T) {
    if (!singing(i + 1)) { i++; continue; }
    let j = i;
    while (!cue(j + 1) && sch[j] !== "red" && j + 1 < T) j++;
    const n = j - i + 1;
    const planned = cue(j + 1) ? n : n + 1;
    for (let k = i; k <= j; k++) out[k] = [planned, k - i];
    i = j + 1;
  }
  return out;
}

const lyricsOn = (ep: Episode) =>
  Boolean((ep.config as { perception?: { lyrics?: boolean } } | null)?.perception?.lyrics);

/** The song chunk sung on each turn (index 0 = turn 1), or null when the doll is silent (or the run has no lyrics). */
export function songByTurn(ep: Episode): (SongTurn | null)[] {
  const heard = ep.turns.some((t) => t?.sung);
  const fallback = !ep.songPlan && !heard && lyricsOn(ep) ? recompute(ep) : null;
  return ep.turns.map((t, i) => {
    if (!t) return null;
    const plan = ep.songPlan?.[i] ?? null;
    const v: [number, number] | null = plan ?? (t.sung ? [t.sung.verse, t.sung.chunk] : null) ?? fallback?.[i] ?? null;
    if (!v) return null;
    const [L, k] = v;
    const final = k === L - 1;
    const next = ep.turns[i + 1]?.light ?? ep.lightSchedule[i + 1];
    return {
      verseLen: L,
      chunk: k,
      words: t.sung && t.sung.verse === L && t.sung.chunk === k ? t.sung.words : null,
      final,
      cut: t.light === "red" && !final,
      falseAlarm: final && next === "green",
    };
  });
}

/** The manifest clip for a sung chunk, or null when the manifest has no such verse. */
export function clipFor(man: SongManifest | null, s: SongTurn | null): SongClip | null {
  if (!man || !s) return null;
  return man.verses[String(s.verseLen)]?.[s.chunk] ?? null;
}

/** buildTurnScript's song input for every turn (index 0 = turn 1): the clip and the head cues. */
export function songInputs(ep: Episode, songs: (SongTurn | null)[], man: SongManifest | null): SongIn[] {
  let oneTurn = 0;
  return ep.turns.map((t, i) => {
    const sg = songs[i] ?? null;
    let clip = clipFor(man, sg);
    let slow = false;
    if (sg && sg.verseLen === 1 && man?.slow && oneTurn++ < man.slow.count) { clip = man.slow["1"]; slow = true; }
    // a verse of 2+ turns plays its whole take: this chunk's place in it, and the next chunk's (the turn's span)
    const take = sg && !slow ? man?.full?.[String(sg.verseLen)] : undefined;
    const nextAt = sg ? man?.verses[String(sg.verseLen)]?.[sg.chunk + 1]?.full_at_ms : undefined;
    const full = take && clip?.full_at_ms !== undefined
      ? { file: take.file, at: clip.full_at_ms, span: nextAt !== undefined ? nextAt - clip.full_at_ms : null, dur: take.duration_ms, key: `v${sg!.verseLen}@${i + 1 - sg!.chunk}` }
      : undefined;
    const song = sg && clip
      ? { file: clip.file, words: slow ? clip.text : sg.words ?? clip.text, dur: clip.duration_ms, final: sg.final, cut: sg.cut, lastWordMs: clip.last_word_ms ?? null, full }
      : null;
    const prevGreen = (ep.turns[i - 1]?.light ?? "red") === "green";
    return {
      song, headCue: t?.light === "green" && Boolean(ep.cues[i]?.head), prevHeadCue: prevGreen && Boolean(ep.cues[i - 1]?.head),
      nextRed: ep.turns[i + 1]?.light === "red",
    };
  });
}
