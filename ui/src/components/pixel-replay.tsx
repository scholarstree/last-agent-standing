"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { Pixelify_Sans } from "next/font/google";
import { Button } from "@/components/ui/button";
import { useSongAudio } from "@/lib/use-song-audio";
import { castIds, castMap, DIGITS, showsBack, buildTurnScript, corpsesByTurn, dirsByTurn, frameAt, pickTag, poseAt, watcherAt, speechHighlights, planShots, shotAt, reverseTag, reverseWatcherTag, parsePace, turnRateOf, headOf, carrySongs, type Anims, type Focus, type Speech, type SpeechMode, type TurnScript } from "@/lib/pixel";
import type { Episode } from "@/lib/types";
import {
  animsOver, assignShots, charDoubles, charIds, isCharSheet, lookFor, lookTarget, LookHold, playerSeg, playerSheet, stareSweep, victimsOf, wardenPoseAt, wardenPosts,
  charGeom, charPortrait, WARDEN_MUZZLE, type CharMeta, type WatcherFigure,
} from "@/lib/figures";

const CELL = 32; // logical px per field cell (matches the 32x32 field tiles)
const BAND_LANTERN = 96; // logical px above the field for the Watcher figure (old doll frames are up to ~88 px tall)
const BAND_DOLLY = 112; // the 96x144 dolly drawn at DOLLY_K
const DOLLY_K = 0.75; // the doll is scaled down to fit the band (108 px)
const ART_K = 0.75; // Wardens (40x64) are drawn at this scale: 1.4 cells tall
const CHAR_FIG_PX = 48; // per-player characters are drawn with their figure (CharGeom.figH, ~72 px) this tall: 1.5 cells
const MX = 30; // logical px left and right of the field for the Wardens' posts
const SIDE = 224; // logical px right of the field for the dialogue panel
const FEET_Y = 35; // feet bottom inside a 32x40 player frame
const FEET_IN_CELL = 26; // where the feet sit inside the cell

interface Frame { x: number; y: number; w: number; h: number; dur: number }
interface Sheet { img: CanvasImageSource; frames: Frame[]; tags: Record<string, [number, number]>; character: CharMeta | null }

/** Aseprite tags exported from our sheets can overrun into the next tag (walk_*: every `to` is the last frame); cut each tag at the next tag's start. */
function normalizeTags(raw: { name: string; from: number; to: number }[]): Record<string, [number, number]> {
  const starts = [...new Set(raw.map((t) => t.from))].sort((a, b) => a - b);
  const out: Record<string, [number, number]> = {};
  for (const t of raw) {
    const next = starts.find((s) => s > t.from);
    out[t.name] = [t.from, next !== undefined ? Math.min(t.to, next - 1) : t.to];
  }
  return out;
}

async function loadSheet(name: string): Promise<Sheet | null> {
  try {
    const [json, img] = await Promise.all([
      fetch(`/sprites/${name}.json`).then((r) => r.json()),
      new Promise<HTMLImageElement>((res, rej) => {
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = rej;
        i.src = `/sprites/${name}.png`;
      }),
    ]);
    const frames: Frame[] = json.frames.map((f: { frame: { x: number; y: number; w: number; h: number }; duration: number }) => ({ ...f.frame, dur: f.duration }));
    return { img, frames, tags: normalizeTags(json.meta.frameTags ?? []), character: json.meta.character ?? null };
  } catch {
    return null;
  }
}

type Sheets = Record<string, Sheet>;

function useSheets() {
  const [sheets, setSheets] = useState<Sheets | null>(null);
  useEffect(() => {
    let dead = false;
    (async () => {
      const man = await fetch("/sprites/manifest.json").then((r) => r.json()).catch(() => ({ sheets: [] }));
      const out: Sheets = {};
      await Promise.all((man.sheets as string[]).map(async (n) => { const s = await loadSheet(n); if (s) out[n] = s; }));
      if (!dead) setSheets(out);
    })();
    return () => { dead = true; };
  }, []);
  return sheets;
}

/** Availability of an animation kind (sheet suffix) and tag over the players' own char sheets and the chibi casts. */
function animsFor(sheets: Sheets, cast: string[], chars: string[]): Anims {
  return animsOver(sheets, [...chars.map((id) => `char_${id}`), ...cast.map((c) => `chibi_${c}`)]);
}

/** The player's number in white 3x5 digits, centred on x, top at y (jacket back: x=16, y=23 in a 32x40 frame). */
/**
 * Sharp-bilinear drawImage for pixel art at a non-integer scale (nearest at a fractional scale drops or doubles rows).
 * The frame is pre-scaled with nearest by m = ceil(device scale) into a cached offscreen canvas, then drawn with
 * smoothing to the exact size: texel interiors stay solid, only texel borders blend over about one device pixel.
 * Whole-number scales draw nearest directly.
 */
const sharpCache = new Map<string, HTMLCanvasElement>();
const imgIds = new WeakMap<CanvasImageSource, number>();
let imgSeq = 0;
function sharpDraw(ctx: CanvasRenderingContext2D, img: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number) {
  const m0 = ctx.getTransform();
  const scale = Math.max(Math.hypot(m0.a, m0.b) * (dw / sw), Math.hypot(m0.c, m0.d) * (dh / sh));
  const m = Math.ceil(scale - 1e-3);
  if (!(scale > 0) || Math.abs(scale - Math.round(scale)) < 1e-3 || scale < 1) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
    return;
  }
  let id = imgIds.get(img);
  if (id === undefined) { id = ++imgSeq; imgIds.set(img, id); }
  const key = `${id}:${sx},${sy},${sw},${sh}:${m}`;
  let c = sharpCache.get(key);
  if (!c) {
    if (sharpCache.size > 3000) sharpCache.clear();
    c = document.createElement("canvas");
    c.width = sw * m; c.height = sh * m;
    const x = c.getContext("2d")!;
    x.imageSmoothingEnabled = false;
    x.drawImage(img, sx, sy, sw, sh, 0, 0, sw * m, sh * m);
    sharpCache.set(key, c);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "low"; // plain bilinear
  ctx.drawImage(c, 0, 0, c.width, c.height, dx, dy, dw, dh);
  ctx.imageSmoothingEnabled = false;
}

function drawNumber(ctx: CanvasRenderingContext2D, text: string, x: number, y: number) {
  const x0 = Math.round(x - (text.length * 4 - 1) / 2);
  ctx.fillStyle = "#f4f6f4";
  [...text].forEach((ch, i) => {
    DIGITS[ch]?.forEach((row, gy) => {
      for (let gx = 0; gx < 3; gx++) if (row[gx] === "1") ctx.fillRect(x0 + i * 4 + gx, y + gy, 1, 1);
    });
  });
}

const LIGHT_HEX = { green: "#3fbf6a", red: "#e0463c" } as const;

/**
 * figure: which Watcher sheet to draw: "dolly" (default), "watcher" (the original lantern figure) or "doll" (the old
 * prototype); falls back to whichever exists.
 */
export function PixelReplay({ ep, figure: figureWanted = "dolly" }: { ep: Episode; figure?: WatcherFigure }) {
  const [speechMode, setSpeechMode] = useState<SpeechMode>("all");
  const [camera, setCamera] = useState<"auto" | "wide">("auto");
  const [pace, setPace] = useState(1);
  const sheets = useSheets();
  const cast = useMemo(() => castMap(ep.playerIds, castIds(Object.keys(sheets ?? {}))), [ep.playerIds, sheets]);
  const usedCast = useMemo(() => [...new Set(Object.values(cast))], [cast]);
  const chars = useMemo(() => { const c = charIds(Object.keys(sheets ?? {})); return ep.playerIds.filter((id) => c.has(id)); }, [ep.playerIds, sheets]);
  const doubles = useMemo(() => charDoubles(ep.playerIds, charIds(Object.keys(sheets ?? {}))), [ep.playerIds, sheets]);
  const figure = useMemo(() => (sheets ? [figureWanted, "dolly", "watcher"].find((f) => sheets[f]) ?? figureWanted : figureWanted), [sheets, figureWanted]);
  const wardenVariants = useMemo(() => ["W1", "W2"].filter((v) => sheets?.[`wardens/warden_${v}_front`]), [sheets]);
  const cg = useMemo(() => charGeom(sheets ?? {}), [sheets]);
  const posts = useMemo(() => wardenPosts(ep.field.width, ep.field.height, ep.field.lineAfterRow, wardenVariants), [ep.field, wardenVariants]);
  const BAND = figure === "dolly" ? BAND_DOLLY : BAND_LANTERN;
  const maxTurn = ep.turns.length;
  const { manifest, player, songs, songIns, unlock: unlockAudio, toggle: toggleAudio, audible, blocked, muted, hasSong } = useSongAudio(ep);
  const scripts: TurnScript[] = useMemo(() => {
    if (!sheets) return [];
    const anims = animsFor(sheets, usedCast, chars);
    const facings = dirsByTurn(ep);
    // red turns follow the cinematic beats (pixel.ts CINE); the Watcher sheet gives the turn and gun-open lengths
    const ws = sheets[figure] ?? sheets["watcher"];
    const durOf = (tag: string) => { const r = ws?.tags[tag]; return r ? ws!.frames.slice(r[0], r[1] + 1).reduce((a, f) => a + f.dur, 0) : 0; };
    const doll = { turning: durOf("turning"), gunOpen: durOf("gun_fire") ? durOf("gun_open") : 0, pace, turnBack: durOf("turn_back") };
    const corpses = corpsesByTurn(ep, anims);
    const hl = speechHighlights(ep);
    return carrySongs(ep.turns.map((t, i) => buildTurnScript(ep, t, facings[i], anims, doll, corpses[i], speechMode, hl, ep.turns[i - 1]?.light ?? t.light, songIns[i])));
  }, [ep, sheets, usedCast, chars, figure, speechMode, pace, songIns]);
  const shots = useMemo(() => {
    return scripts.map((sc) => camera === "auto"
      ? planShots(sc)
      : [{ t0: 0, t1: sc.total, view: "wide" as const, z0: 1, z1: 1, focus: "center" as const }]);
  }, [scripts, camera]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const st = useRef({ turn: 1, t: 0, playing: true, speed: 1, scale: 2 });
  const [ui, setUi] = useState({ turn: 1, playing: true, speed: 1 });
  const sync = () => setUi({ turn: st.current.turn, playing: st.current.playing, speed: st.current.speed });

  const edge = ep.field.finish === "edge";
  const W = ep.field.width, H = ep.field.height;
  const beyond = edge ? 1 : 0;
  const gridTop = BAND + beyond * CELL;
  const LW = W * CELL + 2 * MX, FIELD_H = gridTop + H * CELL, LH = FIELD_H, CW = LW + SIDE;

  // URL knobs for screenshots: ?turn=N&t=MS&paused=1
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const n = Number(q.get("turn")), t = Number(q.get("t"));
    if (n >= 1) st.current.turn = Math.min(n, Math.max(1, maxTurn));
    if (t >= 0 && q.has("t")) st.current.t = t;
    if (q.get("paused") === "1") st.current.playing = false;
    if (q.get("camera") === "wide") setCamera("wide");
    setPace(parsePace(q.get("pace")));
    const sm = q.get("speech");
    if (sm === "all" || sm === "highlights" || sm === "off") setSpeechMode(sm);
    sync();
  }, [maxTurn]);

  const fit = useCallback(() => {
    const w = wrapRef.current?.clientWidth ?? CW * 2;
    const h = Math.max(300, window.innerHeight - 120);
    const fitS = Math.min(4, Math.floor(w / CW), Math.floor(h / LH));
    st.current.scale = Math.max(1, w >= CW * 2 ? Math.max(2, fitS) : fitS); // never below 2x when the width allows; the page scrolls
    const c = canvasRef.current;
    if (c) {
      c.width = CW * st.current.scale;
      c.height = LH * st.current.scale;
      c.style.width = `${c.width}px`;
      c.style.height = `${c.height}px`;
    }
  }, [CW, LH]);
  useEffect(() => {
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [fit]);

  const go = useCallback((n: number, play?: boolean) => {
    st.current.turn = Math.min(Math.max(1, n), Math.max(1, maxTurn));
    st.current.t = 0;
    if (play !== undefined) st.current.playing = play;
    sync();
  }, [maxTurn]);

  // draw + advance loop
  useEffect(() => {
    if (!sheets) return;
    let raf = 0, last = performance.now();
    const eyes = new LookHold();
    const has = (n: string) => Boolean(sheets[n]);
    const draw = (now: number) => {
      const c = canvasRef.current;
      const ctx = c?.getContext("2d");
      if (!c || !ctx) return;
      const s = st.current;
      const script = scripts[s.turn - 1];
      const turn = ep.turns[s.turn - 1];
      const sc = s.scale;
      const light = turn?.light ?? "green";
      const prevLight = ep.turns[s.turn - 2]?.light ?? light;
      const t = s.t;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.imageSmoothingEnabled = false;
      ctx.setTransform(sc, 0, 0, sc, 0, 0);

      // camera: the world is drawn in its own logical layout (wide or reverse), then zoomed onto the focus
      const cam = shotAt(shots[s.turn - 1] ?? [], t);
      const rev = cam?.shot.view === "reverse";
      const RTOP = CELL; // reverse layout: back wall on top, start row first, the Watcher in the foreground below
      const rowTop = (r: number) => (rev ? RTOP + r * CELL : gridTop + (H - 1 - r) * CELL);
      const colX = (c: number) => MX + (rev ? (W - 1 - c) * CELL : c * CELL);
      const wxWide = ep.watcher ? MX + (ep.watcher[0] + 0.5) * CELL : LW / 2;
      /** field units (x across 0..W, y along 0..; row r spans r..r+1) -> logical px, ground level */
      const fieldPt = (x: number, y: number): [number, number] => [MX + (rev ? W - x : x) * CELL, rev ? RTOP + y * CELL : gridTop + (H - y) * CELL];
      const wx = rev ? LW - wxWide : wxWide;
      const focusXY = (f: Focus): [number, number] => {
        if (f === "center") return rev ? [LW / 2, LH * 0.6] : [LW / 2, LH / 2]; // reverse: keep the silhouette in frame
        if (f === "watcher") return rev ? [wx, LH - 40] : [wx, BAND - 40];
        return [colX(f[0]) + CELL / 2, rowTop(f[1]) + CELL / 2];
      };
      const z = cam?.zoom ?? 1;
      let [fx, fy] = focusXY(cam?.shot.focus ?? "center");
      fx = Math.min(LW - LW / (2 * z), Math.max(LW / (2 * z), fx));
      fy = Math.min(LH - LH / (2 * z), Math.max(LH / (2 * z), fy));
      const toScreen = (x: number, y: number): [number, number] => [(x - fx) * z + LW / 2, (y - fy) * z + LH / 2];
      ctx.fillStyle = "#14171c";
      ctx.fillRect(0, 0, CW, LH);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, LW, LH);
      ctx.clip();
      ctx.setTransform(sc * z, 0, 0, sc * z, sc * (LW / 2 - fx * z), sc * (LH / 2 - fy * z));
      // the Wardens' walkways beside the field
      ctx.fillStyle = "#2b2533";
      ctx.fillRect(0, 0, MX, LH);
      ctx.fillRect(LW - MX, 0, MX, LH);
      ctx.fillStyle = "#8f6526";
      ctx.fillRect(MX - 2, 0, 1, LH);
      ctx.fillRect(LW - MX + 1, 0, 1, LH);

      // field
      const tiles = sheets["field_tiles"];
      const tile = (name: string, x: number, y: number) => {
        const rg = tiles?.tags[name];
        if (!tiles || !rg) return false;
        const f = tiles.frames[rg[0]];
        ctx.drawImage(tiles.img, f.x, f.y, f.w, f.h, x, y, CELL, CELL);
        return true;
      };
      const line = ep.field.lineAfterRow;
      for (let r = 0; r < H; r++) {
        for (let col = 0; col < W; col++) {
          const x = colX(col), y = rowTop(r);
          const past = line !== null && r > line;
          const a = (r + col) % 2 === 0;
          const name = line !== null && r === line + 1 ? "finish" : (["ground_a", "ground_b", "ground_c"] as const)[(col * 7 + r * 13) % 3];
          if (!tile(name, x, y)) {
            ctx.fillStyle = past ? (a ? "#4a4660" : "#454159") : a ? "#4f7a46" : "#487141";
            ctx.fillRect(x, y, CELL, CELL);
          }
          if (past) { ctx.fillStyle = "rgba(70,50,110,0.28)"; ctx.fillRect(x, y, CELL, CELL); }
        }
      }
      if (edge) {
        const y = rev ? rowTop(H) : BAND;
        for (let col = 0; col < W; col++) {
          if (!tile("finish", MX + col * CELL, y)) { ctx.fillStyle = "#2a2d36"; ctx.fillRect(MX + col * CELL, y, CELL, CELL); }
        }
      }
      if (rev) {
        // the Watcher's platform fills the foreground below the field
        for (let y = rowTop(H + beyond); y < LH; y += CELL) for (let col = 0; col * CELL < LW; col++) tile("wall_back", col * CELL, y);
      }
      if (line !== null) {
        ctx.fillStyle = "#d8453b";
        ctx.fillRect(MX, (rev ? rowTop(line) + CELL : rowTop(line)) - 1, LW - 2 * MX, 3);
      }
      for (let col = 0; col * CELL < LW; col++) tile("wall_back", col * CELL, rev ? 0 : BAND - CELL);

      // Wardens on their posts (on the walkways), and who each one shoots this turn
      const victims = script ? victimsOf(script) : [];
      const assign = assignShots(posts, victims);
      const tracers: { x0: number; y0: number; x1: number; y1: number }[] = [];
      posts.forEach((post, i) => {
        const targets = assign.get(i) ?? [];
        const wp = wardenPoseAt(t, targets.map((v) => v.at));
        const [gx, gy] = fieldPt(post.x, post.y);
        const px = gx < LW / 2 ? MX / 2 : LW - MX / 2;
        const view = rev ? "back" : wp.view === "ease" ? "front" : wp.view;
        const sh = sheets[`wardens/warden_${post.variant}_${view}`] ?? sheets[`wardens/warden_${post.variant}_front`];
        const f = sh?.frames[0];
        if (!sh || !f) return;
        const tg = wp.target >= 0 ? targets[wp.target] : null;
        const tp = tg ? fieldPt(tg.x + 0.5, tg.y + 0.5) : null;
        const mirror = tp ? tp[0] < px : px > LW / 2;
        const w2 = f.w * ART_K, h2 = f.h * ART_K;
        const dx = Math.round(px - w2 / 2), dy = Math.round(gy - h2);
        ctx.save();
        if (mirror) { ctx.translate(dx * 2 + w2, 0); ctx.scale(-1, 1); }
        sharpDraw(ctx, sh.img, f.x, f.y, f.w, f.h, dx, dy, w2, h2);
        ctx.restore();
        if (tp && wp.tracer) {
          const mx = px + (WARDEN_MUZZLE.x - f.w / 2) * ART_K * (mirror ? -1 : 1);
          tracers.push({ x0: mx, y0: dy + WARDEN_MUZZLE.y * ART_K, x1: tp[0], y1: tp[1] - 12 });
        }
      });

      // actors, far rows first
      const labels: { x: number; y: number; text: string; color: string }[] = [];
      const heads: Record<string, { x: number; y: number }> = {};
      if (script) {
        const items = Object.entries(script.actors).map(([id, segs]) => ({ id, p: poseAt(segs, t) })).filter((i) => i.p && i.p.seg.kind !== "none");
        items.sort((a, b) => (rev ? a.p!.y - b.p!.y : b.p!.y - a.p!.y));
        for (const { id, p } of items) {
          // a wounded player's `hit` falls back to the plain standing pose on sheets without it
          const ps = playerSeg(has, cast, id, p!.seg, doubles, (n) => sheets[n]?.tags);
          const sheetName = ps.sheet;
          const sheet = sheets[sheetName];
          const big = isCharSheet(sheetName);
          const k = big ? CHAR_FIG_PX / cg.figH : 1;
          // world facing = sprite view here (camera at the start edge); the reverse shot turns every view 180 degrees
          const want = rev ? reverseTag(ps.tag) : ps.tag;
          const tag = sheet ? pickTag(sheet.tags, want) ?? pickTag(sheet.tags, ps.tag) : null;
          const range = tag ? sheet!.tags[tag] : undefined;
          if (!sheet || !tag || !range) continue;
          const fr = sheet.frames.slice(range[0], range[1] + 1);
          // standing is one still frame (a player moves only when the log says it moved); so is a wounded hunch
          const still = ps.kind === "idle_frozen";
          const held = !ps.alt && p!.seg.last === true;
          const f = fr[frameAt(fr.map((x) => x.dur), still ? 0 : held ? 1e9 : p!.elapsed, still || held ? false : p!.seg.loop)];
          let ox = 0, oy = 0;
          if (p!.seg.lunge) {
            const k = Math.sin(Math.PI * p!.u) * 8 * (rev ? -1 : 1);
            ox = p!.seg.lunge[0] * k;
            oy = -p!.seg.lunge[1] * k;
          }
          const feetX = colX(p!.x) + CELL / 2 + ox;
          const feetY = rowTop(p!.y) + FEET_IN_CELL + oy;
          // standing char frames: feet centre at the frame's centre (31.5 of 64), soles on cg.feetY; falls share the soles row
          const dx = Math.round(feetX - (f.w * k) / 2), dy = Math.round(feetY - (big ? cg.feetY : FEET_Y) * k);
          ctx.globalAlpha = Math.max(0, Math.min(1, p!.alpha));
          sharpDraw(ctx, sheet.img, f.x, f.y, f.w, f.h, dx, dy, f.w * k, f.h * k);
          if (f.w === 32 && showsBack(tag)) drawNumber(ctx, id, dx + 16, dy + 23);
          ctx.globalAlpha = 1;
          const top = dy + (big ? (cg.feetY - cg.figH) * k : 0); // the air above a char's head
          heads[id] = { x: feetX, y: top + (p!.seg.kind === "fall" ? (big ? cg.figH - 31 : 20) * k : 2) }; // a body lies ~31 px over its soles row
          const dead = p!.seg.kind === "fall";
          if (!dead && p!.alpha > 0.5) {
            const hurt = script.wounded.some((w) => w.id === id && t >= w.at);
            labels.push({ x: feetX, y: top + 3, text: id, color: hurt ? "#ff8a80" : "#f2f2f2" });
          }
        }
      }

      // tracers: muzzle to victim
      for (const tr of tracers) {
        ctx.strokeStyle = "rgba(255,236,170,0.95)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(tr.x0, tr.y0);
        ctx.lineTo(tr.x1, tr.y1);
        ctx.stroke();
        ctx.fillStyle = "rgba(255,200,90,0.85)";
        ctx.fillRect(Math.round(tr.x0) - 2, Math.round(tr.y0) - 2, 4, 4);
      }

      // light overlay
      const fieldY0 = rev ? 0 : BAND, fieldY1 = rev ? rowTop(H + beyond) : FIELD_H;
      ctx.fillStyle = light === "red" ? "rgba(200,30,30,0.16)" : "rgba(60,200,100,0.06)";
      ctx.fillRect(0, fieldY0, LW, fieldY1 - fieldY0);
      // shot flash
      if (script?.shots.some((k) => t >= k.at && t < k.at + 120)) {
        ctx.fillStyle = "rgba(255,255,255,0.28)";
        ctx.fillRect(0, fieldY0, LW, fieldY1 - fieldY0);
      }

      // Watcher: on its stand above the field, or (reverse) a dark silhouette in the foreground, seen from behind
      const ws = sheets[figure] ?? sheets["watcher"];
      if (ws) {
        const durOf = (tag: string) => { const r = ws.tags[tag]; return r ? ws.frames.slice(r[0], r[1] + 1).reduce((a, f) => a + f.dur, 0) : 0; };
        const w = watcherAt(light, prevLight, t, script?.shotAt ?? null, durOf, turnRateOf(script), headOf(script));
        let wtag = rev ? reverseWatcherTag(w.tag) : w.tag;
        // eye tracking: facing the field, the doll looks left/centre/right towards her target
        if (wtag === "facing" && ws.tags["look_c"] && script) {
          // the stare sweeps across the crowd; otherwise she follows her target
          const sweep = stareSweep(script, t);
          const id = sweep ? null : lookTarget(script, t);
          const hd = id ? heads[id] : null;
          if (sweep) wtag = rev ? ({ look_l: "look_r", look_c: "look_c", look_r: "look_l" } as const)[sweep] : sweep;
          else if (hd) wtag = eyes.update(lookFor(hd.x - wx, CELL * 0.75), now);
        }
        const r = ws.tags[wtag] ?? ws.tags["away"];
        if (c.dataset.watcher !== wtag) c.dataset.watcher = wtag; // for tests and screenshots
        if (r) {
          const fr = ws.frames.slice(r[0], r[1] + 1);
          const f = fr[frameAt(fr.map((x) => x.dur), w.elapsed, w.loop)];
          const fk = figure === "dolly" ? DOLLY_K : 1;
          if (rev) {
            const k = 2.2 * fk;
            ctx.filter = "brightness(0.35)";
            sharpDraw(ctx, ws.img, f.x, f.y, f.w, f.h, Math.round(wx - (f.w * k) / 2), Math.round(LH + 60 - f.h * k), Math.round(f.w * k), Math.round(f.h * k));
            ctx.filter = "none";
          } else {
            sharpDraw(ctx, ws.img, f.x, f.y, f.w, f.h, Math.round(wx - (f.w * fk) / 2), Math.round(BAND + 1 - f.h * fk), f.w * fk, f.h * fk);
          }
        }
        const ns = sheets["notes"];
        // notes while a chunk is sung (runs without lyrics: all through a green turn once she has turned away)
        const sung = script?.song ?? null;
        const singing = sung
          ? t >= sung.at && t < (sung.cutAt ?? sung.at + sung.dur + 150)
          : light === "green" && t >= (script?.songAt ?? 0) && !songs.some(Boolean);
        const nr = ns?.tags[sung?.final && ns.tags["notes_final"] ? "notes_final" : "notes_playing"];
        if (!rev && ns && nr && singing) {
          const fr = ns.frames.slice(nr[0], nr[1] + 1);
          const f = fr[frameAt(fr.map((x) => x.dur), t, true)];
          const fk = figure === "dolly" ? DOLLY_K : 1;
          const half = figure === "dolly" ? 26 * fk : (ws.frames[0]?.w ?? 48) / 2; // the doll's figure is ~50 px of her 96 px frame
          ctx.drawImage(ns.img, f.x, f.y, f.w, f.h, Math.round(wx + half - 2), Math.round(BAND + 10 - (ws.frames[0]?.h ?? 64) * fk) + (figure === "dolly" ? 14 : 0) - Math.round(Math.sin(t / 250) * 2), f.w, f.h);
        }
      } else if (!rev) {
        drawWatcher(ctx, wx, BAND, light, prevLight, t);
      }

      // icons over everyone who just spoke
      for (const l of script?.speech ?? []) {
        if (t >= l.t0 && t < l.t0 + 1800 && heads[l.id]) drawSpeakerIcon(ctx, l.type, heads[l.id].x, heads[l.id].y, t);
      }

      // labels at device resolution so the text stays crisp
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const fs = Math.max(8, Math.round(sc * 4 * Math.min(z, 1.6)));
      ctx.font = `${fs}px ui-monospace, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      for (const l of labels) {
        const [lx, ly] = toScreen(l.x, l.y);
        const x = Math.round(lx * sc), y = Math.round(ly * sc);
        ctx.fillStyle = "rgba(0,0,0,0.75)";
        ctx.fillText(l.text, x + 1, y + 1);
        ctx.fillStyle = l.color;
        ctx.fillText(l.text, x, y);
      }
      ctx.restore();

      // chat panel beside the field (never zoomed)
      ctx.setTransform(sc, 0, 0, sc, 0, 0);
      const portrait = (id: string, x: number, y: number, size: number) => {
        const pn = playerSheet(has, cast, id, "idle_frozen", doubles);
        const ps = sheets[pn];
        const pt = ps ? pickTag(ps.tags, "idle_s") : null;
        const pf = ps?.frames[pt ? ps.tags[pt][0] : 0];
        const [ox, oy, cw] = isCharSheet(pn) ? charPortrait(cg) : [4, 1, 24]; // head and shoulders
        if (ps && pf) ctx.drawImage(ps.img, pf.x + ox, pf.y + oy, cw, cw, x, y, size, size);
      };
      drawChat(ctx, script?.speech ?? [], script?.hiddenSpeech ?? 0, t, sc, LW + 10, BAND - 80, SIDE - 16, LH - 6, portrait);
    };
    let wasAudible = player.current?.running ?? false;
    const tick = (now: number) => {
      const dt = Math.min(100, now - last);
      last = now;
      const s = st.current;
      const script = scripts[s.turn - 1];
      if (s.playing && script) {
        s.t += dt * s.speed;
        if (s.t >= script.total) {
          if (s.turn < maxTurn) { s.turn += 1; s.t = 0; } else { s.t = script.total; s.playing = false; }
          sync();
        }
      }
      // sound just became available (first click on an auto-playing page): replay the current chunk from its start
      const audible = player.current?.running ?? false;
      if (audible && !wasAudible && s.playing && script?.song && script.song.at >= 0 && s.t > script.song.at + 150 && s.t < script.song.at + script.song.dur + 1500) {
        s.t = script.song.at;
      }
      wasAudible = audible;
      try { player.current?.update(s.turn, s.t, s.playing, s.speed, scripts[s.turn - 1]?.song ?? null); } catch { /* audio must never stop the replay */ }
      draw(now);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [sheets, scripts, shots, figure, ep, cast, maxTurn, LW, LH, CW, FIELD_H, gridTop, edge, beyond, H, W, BAND, posts, cg, songs]);

  const turn = ep.turns[ui.turn - 1];
  const light = turn?.light ?? "green";
  const alive = turn ? turn.start.filter((p) => p.status === "on_field").length : 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => go(ui.turn - 1)} disabled={ui.turn <= 1} aria-label="Previous turn"><ChevronLeft className="size-4" /></Button>
        <Button size="sm" onClick={() => { unlockAudio(); if (!st.current.playing && st.current.t >= (scripts[st.current.turn - 1]?.total ?? 0) - 1 && st.current.turn >= maxTurn) go(1, true); else { st.current.playing = !st.current.playing; sync(); } }} aria-label={ui.playing ? "Pause" : "Play"}>
          {ui.playing ? <Pause className="size-4" /> : <Play className="size-4" />}
          {ui.playing ? "Pause" : "Play"}
        </Button>
        <Button size="sm" variant="outline" onClick={() => go(ui.turn + 1)} disabled={ui.turn >= maxTurn} aria-label="Next turn"><ChevronRight className="size-4" /></Button>
        <Button size="sm" variant="outline" onClick={() => { st.current.speed = st.current.speed >= 4 ? 1 : st.current.speed * 2; sync(); }} className="w-12 font-mono">{ui.speed}x</Button>
        <Button
          size="sm" variant="outline" disabled={!manifest} onClick={toggleAudio}
          title={blocked ? "The browser blocks sound until you click: click to enable the doll's song" : muted ? "Unmute the doll's song" : "Mute the doll's song"}
          aria-label={audible ? "Mute song" : "Enable song sound"}
        >
          {audible ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
        </Button>
        <Button
          size="sm" variant="outline" className="w-32"
          title="Which lines the chat shows: all, highlights (shouts, whispers, first lines, lines naming a player), or none"
          onClick={() => setSpeechMode((m) => (m === "all" ? "highlights" : m === "highlights" ? "off" : "all"))}
        >
          Speech: {speechMode}
        </Button>
        <Button
          size="sm" variant="outline" className="w-32"
          title="auto: cuts, push-ins and a reverse shot from behind the Watcher on red lights; wide: the whole field, always"
          onClick={() => setCamera((c) => (c === "auto" ? "wide" : "auto"))}
        >
          Camera: {camera}
        </Button>
        <input
          type="range" min={1} max={Math.max(1, maxTurn)} value={ui.turn}
          onChange={(e) => go(Number(e.target.value))}
          className="min-w-40 max-w-md flex-1 accent-current" aria-label="Turn"
        />
        <div className="flex items-center gap-2 font-mono text-xs">
          <span>turn {ui.turn}/{ep.field.timeLimit}</span>
          <span className="inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-white" style={{ background: LIGHT_HEX[light as "green" | "red"] ?? "#666" }}>
            {light.toUpperCase()}
          </span>
          <span className="text-muted-foreground">{alive} on field</span>
        </div>
      </div>
      <div ref={wrapRef} className="relative w-full">
        {blocked && hasSong && !muted && (
          <button
            type="button" onClick={unlockAudio} data-sound-badge=""
            className="absolute right-3 top-3 z-10 flex items-center gap-1.5 rounded-md border border-white/40 bg-black/75 px-2.5 py-1.5 text-xs font-medium text-white shadow hover:bg-black/90"
          >
            <VolumeX className="size-3.5" /> Click to enable sound
          </button>
        )}
        {!sheets && <p className="text-sm text-muted-foreground">Loading sprites...</p>}
        <canvas ref={canvasRef} className="mx-auto rounded-md border-[0.5px] border-border" style={{ imageRendering: "pixelated", display: sheets ? "block" : "none" }} />
      </div>
    </div>
  );
}

const pixelFont = Pixelify_Sans({ subsets: ["latin"], weight: ["400", "700"] });
const FONT = pixelFont.style.fontFamily;

/** Dialogue box look per speech type: say = cream border, shout = yellow and shaking, whisper = dim with a dashed border. */
const DLG_STYLE = {
  say: { border: "#e9e5d6", text: "#f4f1e6", name: "#8fe0c4", verb: "says" },
  shout: { border: "#ffd43b", text: "#fff3b0", name: "#ff6b5b", verb: "SHOUTS" },
  whisper: { border: "#7d8296", text: "#b9bccb", name: "#9fb4d8", verb: "whispers" },
} as const;

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const w of text.split(/\s+/)) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && ctx.measureText(next).width > maxW) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * Chat panel beside the field (logical px x0, y0, width w, down to maxY): each line pops in at its t0 with the
 * speaker's face, number and verb; the newest is at the bottom and older ones scroll off the top.
 */
function drawChat(
  ctx: CanvasRenderingContext2D, speech: Speech[], hidden: number, t: number, sc: number,
  x0: number, y0: number, w: number, maxY: number, portrait: (id: string, x: number, y: number, size: number) => void,
) {
  const shown = speech.filter((l) => t >= l.t0);
  const fs = 9 * sc, lh = 11 * sc, pad = 5, ps = 16;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.font = `400 ${fs}px ${FONT}`;
  const tw = (w - pad * 2) * sc;
  const msgs = shown.map((l) => {
    const lines = wrap(ctx, l.type === "shout" ? l.text.toUpperCase() : l.text, tw);
    return { l, lines, h: (pad + ps + 3) * sc + lines.length * lh + pad * sc };
  });
  // newest at the bottom of what fits
  let start = msgs.length;
  let used = hidden ? 16 * sc : 0;
  while (start > 0 && used + msgs[start - 1].h + 6 * sc <= (maxY - y0) * sc) { start--; used += msgs[start].h + 6 * sc; }
  let y = y0 * sc;
  if (hidden) {
    ctx.fillStyle = "#6b7080";
    ctx.fillText(`+${hidden} other line${hidden > 1 ? "s" : ""} (highlights mode)`, x0 * sc, y);
    y += 16 * sc;
  }
  for (let k = start; k < msgs.length; k++) {
    const { l, lines, h } = msgs[k];
    const stl = DLG_STYLE[l.type];
    const age = t - l.t0;
    const pop = Math.min(1, age / 180);
    const shake = l.type === "shout" && age < 450 ? Math.round(Math.sin(age / 18) * 1.5) * sc : 0;
    const x = x0 * sc + shake + Math.round((1 - pop) * 12 * sc);
    ctx.globalAlpha = pop * (k === msgs.length - 1 ? 1 : 0.85);
    ctx.fillStyle = "#0d1016";
    ctx.fillRect(x, y, w * sc, h);
    ctx.strokeStyle = stl.border;
    ctx.lineWidth = k === msgs.length - 1 ? 2 * sc / 2 + 1 : 1;
    ctx.setLineDash(l.type === "whisper" ? [3 * sc, 2 * sc] : []);
    ctx.strokeRect(x + 0.5, y + 0.5, w * sc - 1, h - 1);
    ctx.setLineDash([]);
    ctx.save();
    ctx.setTransform(sc, 0, 0, sc, x, y);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = "#1c212b";
    ctx.fillRect(pad, pad, ps, ps);
    portrait(l.id, pad, pad, ps);
    ctx.restore();
    ctx.font = `700 ${10 * sc}px ${FONT}`;
    ctx.fillStyle = stl.name;
    ctx.fillText(l.id, x + (pad + ps + 5) * sc, y + (pad + 3) * sc);
    const nw = ctx.measureText(l.id + " ").width;
    ctx.font = `400 ${fs}px ${FONT}`;
    ctx.fillStyle = "#8a90a0";
    ctx.fillText(l.type === "whisper" && l.to ? `whispers to ${l.to}` : stl.verb, x + (pad + ps + 5) * sc + nw, y + (pad + 4) * sc);
    ctx.fillStyle = stl.text;
    lines.forEach((ln, i) => ctx.fillText(ln, x + pad * sc, y + (pad + ps + 3) * sc + i * lh));
    y += h + 6 * sc;
  }
  ctx.restore();
}

/** Icon over the current speaker's head: speech bubble with dots (say), red "!" (shout), small grey dots (whisper). */
function drawSpeakerIcon(ctx: CanvasRenderingContext2D, type: Speech["type"], x: number, y: number, t: number) {
  const bx = Math.round(x - 6), by = Math.round(y - 13 - (Math.floor(t / 250) % 2));
  const fill = type === "shout" ? "#e03b2f" : type === "whisper" ? "#b9bccb" : "#f7f5ee";
  ctx.fillStyle = "#14171c";
  ctx.fillRect(bx - 1, by - 1, 14, 11);
  ctx.fillRect(bx + 4, by + 9, 3, 3);
  ctx.fillStyle = fill;
  ctx.fillRect(bx, by, 12, 9);
  ctx.fillRect(bx + 5, by + 9, 1, 2);
  ctx.fillStyle = type === "shout" ? "#fff3b0" : "#14171c";
  if (type === "shout") { ctx.fillRect(bx + 5, by + 1, 2, 5); ctx.fillRect(bx + 5, by + 7, 2, 1); }
  else for (const k of [0, 1, 2]) if (type !== "whisper" || k !== 1) ctx.fillRect(bx + 2 + k * 3, by + 4, 2, 2);
}

/** Placeholder Watcher: a dark figure with its back to the field on green, turning, then facing it on red. Lamp beside it. */
function drawWatcher(ctx: CanvasRenderingContext2D, cx: number, bandH: number, light: string, prevLight: string, t: number) {
  const turning = prevLight !== light && t < 250;
  const facing = turning ? "turn" : light === "red" ? "front" : "back";
  const x = Math.round(cx), base = bandH - 6;
  ctx.fillStyle = "#0c0d10";
  ctx.fillRect(x - 12, base - 38, 40, 36); // shadow-ish backdrop for lamp
  // body
  ctx.fillStyle = "#1c2230";
  ctx.fillRect(x - 6, base - 22, 12, 20);
  ctx.fillStyle = "#2b3550";
  ctx.fillRect(x - 6, base - 22, 12, 4);
  // head
  ctx.fillStyle = "#c9a27a";
  ctx.fillRect(x - 4, base - 32, 8, 9);
  if (facing === "back") {
    ctx.fillStyle = "#2a1d14";
    ctx.fillRect(x - 4, base - 32, 8, 9);
  } else if (facing === "front") {
    ctx.fillStyle = "#e0463c";
    ctx.fillRect(x - 3, base - 29, 2, 2);
    ctx.fillRect(x + 1, base - 29, 2, 2);
  } else {
    ctx.fillStyle = "#2a1d14";
    ctx.fillRect(x - 4, base - 32, 4, 9);
    ctx.fillStyle = "#c9a27a";
    ctx.fillRect(x, base - 32, 4, 9);
  }
  // lamp
  const lc = light === "red" ? "#e0463c" : "#3fbf6a";
  ctx.fillStyle = "#3a3d46";
  ctx.fillRect(x + 15, base - 6, 2, 6);
  ctx.fillStyle = lc;
  ctx.globalAlpha = 0.25;
  ctx.fillRect(x + 8, base - 22, 18, 16);
  ctx.globalAlpha = 1;
  ctx.fillRect(x + 12, base - 18, 10, 10);
  ctx.fillStyle = "#ffffff55";
  ctx.fillRect(x + 14, base - 16, 3, 3);
}
