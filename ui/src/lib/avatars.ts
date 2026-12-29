/*
 * Player avatars: a head-and-shoulders crop of each player's front idle frame, from the same sprite sheets and with the
 * same sheet choice and crop as the 3D stage's chat portraits (figures.ts: playerSheet, charGeom, charPortrait).
 * Own character sheets (char_<id>) first, then a drawn character's double, then the chibi cast.
 */
import { charDoubles, charGeom, charIds, charPortrait, isCharSheet, playerSheet } from "./figures";
import { castIds, castMap, pickTag } from "./pixel";
import type { SpriteSheets } from "./sprites";

export interface AvatarCrop {
  url: string;
  sheetW: number;
  sheetH: number;
  x: number; // square crop, in sheet pixels
  y: number;
  size: number;
}

/** Sheet name per player and kind (idle_frozen, fall, celebrate), as the replays pick it. */
export function sheetPicker(sheets: SpriteSheets, playerIds: string[]) {
  const names = Object.keys(sheets);
  const cast = castMap(playerIds, castIds(names));
  const doubles = charDoubles(playerIds, charIds(names));
  const has = (n: string) => Boolean(sheets[n]);
  return (id: string, kind: string) => playerSheet(has, cast, id, kind, doubles);
}

export function avatarCrops(sheets: SpriteSheets, playerIds: string[]): Record<string, AvatarCrop> {
  const pick = sheetPicker(sheets, playerIds);
  const cg = charGeom(sheets);
  const out: Record<string, AvatarCrop> = {};
  for (const id of playerIds) {
    const name = pick(id, "idle_frozen");
    const s = sheets[name];
    if (!s) continue;
    const tag = pickTag(s.tags, "idle_s") ?? pickTag(s.tags, "idle_front");
    const f = s.frames[tag ? s.tags[tag][0] : 0];
    if (!f) continue;
    const [ox, oy, size] = isCharSheet(name) ? charPortrait(cg) : [4, 1, 24]; // chibi: the head and shoulders
    out[id] = { url: s.url, sheetW: s.w, sheetH: s.h, x: f.x + ox, y: f.y + oy, size };
  }
  return out;
}
