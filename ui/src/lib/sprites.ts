/*
 * Sprite sheets for the static pixel board (components/board.tsx with `pixel`). Reads the same /public/sprites
 * sheets as the pixel replay (Aseprite JSON + PNG, listed in manifest.json); only the still poses are needed here.
 */
"use client";

import { useEffect, useState } from "react";
import type { CharMeta } from "./figures";

export interface SpriteFrame {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SpriteSheet {
  url: string;
  /** char_* sheets: frame geometry from meta.character (feet, figure height) */
  character: CharMeta | null;
  w: number;
  h: number;
  frames: SpriteFrame[];
  tags: Record<string, [number, number]>;
}

export type SpriteSheets = Record<string, SpriteSheet>;

/** Sheets the still board and avatars use: field tiles, Watcher figures, lamp, and per-player (char_<id>) and
 * fallback cast (chibi_<cast>) idle/frozen, fall and celebrate. */
const WANTED = /^(field_tiles|dolly|doll|watcher|lamp|(?:chibi|char)_[^_]+_(idle_frozen|fall|celebrate))$/;

async function loadSheet(name: string): Promise<SpriteSheet | null> {
  try {
    const json = await fetch(`/sprites/${name}.json`).then((r) => r.json());
    const frames: SpriteFrame[] = json.frames.map((f: { frame: SpriteFrame }) => f.frame);
    const tags: Record<string, [number, number]> = {};
    for (const t of json.meta?.frameTags ?? []) tags[t.name] = [t.from, t.to];
    return { url: `/sprites/${name}.png`, character: json.meta?.character ?? null, w: json.meta.size.w, h: json.meta.size.h, frames, tags };
  } catch {
    return null;
  }
}

let cache: Promise<SpriteSheets> | null = null;

function loadAll(): Promise<SpriteSheets> {
  cache ??= (async () => {
    const man = await fetch("/sprites/manifest.json")
      .then((r) => r.json())
      .catch(() => ({ sheets: [] }));
    const names = (man.sheets as string[]).filter((n) => WANTED.test(n));
    const out: SpriteSheets = {};
    await Promise.all(
      names.map(async (n) => {
        const s = await loadSheet(n);
        if (s) out[n] = s;
      }),
    );
    return out;
  })();
  return cache;
}

/** The sheets, once loaded; null while loading (or when `enabled` is false). */
export function useSpriteSheets(enabled: boolean): SpriteSheets | null {
  const [sheets, setSheets] = useState<SpriteSheets | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    loadAll().then((s) => alive && setSheets(s));
    return () => {
      alive = false;
    };
  }, [enabled]);
  return enabled ? sheets : null;
}

/** First frame of a tag, or null when the sheet or tag is missing. */
export function tagFrame(sheet: SpriteSheet | undefined, tag: string): SpriteFrame | null {
  const r = sheet?.tags[tag];
  return sheet && r ? (sheet.frames[r[0]] ?? null) : null;
}
