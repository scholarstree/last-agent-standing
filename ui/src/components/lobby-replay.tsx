"use client";

/*
 * The 3D waiting room (decisions 100-105): the pre-game room replayed in the Freeze stage's HD-2D look. Players stand
 * still (one idle frame) and move only when the log says so; the talk is the point: speech bubbles over the speakers,
 * a few at a time, typed out, the camera cutting from an establishing wide shot to each group of nearby speakers. What
 * players thought or wrote in their notes is never shown. Timeline and rules: lib/lobby-script.ts; the set:
 * lib/lobby-set.ts; sound: lib/lobby-sound.ts.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import * as THREE from "three";
import { ChevronLeft, ChevronRight, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { Pixelify_Sans } from "next/font/google";
import { Button } from "@/components/ui/button";
import { castIds, castMap, frameAt, pickTag, splitDirTag, type Dir8 } from "@/lib/pixel";
import { blobTexture, envQuadMaterial, makePost, screenSpriteMaterial, spriteShared, type Post, type SpriteShared } from "@/lib/stage-art";
import { charDoubles, charGeom, charIds, charPortrait, isCharSheet, playerSheet, CHIBI_FEET, type CharGeom, type CharMeta } from "@/lib/figures";
import { fixBib } from "@/lib/bridge-bib";
import { actorAt, buildLobbyScript, globalAt, lobbyCues, phaseAt, LOBBY_T, type Bubble, type LobbyData, type LobbyScript } from "@/lib/lobby-script";
import { buildLobbySet, ROOM, type LobbySet } from "@/lib/lobby-set";
import { LobbySound } from "@/lib/lobby-sound";

/* ---------- sprite sheets (same loading as stage-replay.tsx / bridge-replay.tsx) ---------- */

interface Frame { x: number; y: number; w: number; h: number; dur: number }
interface Sheet { img: HTMLImageElement; frames: Frame[]; tags: Record<string, [number, number]>; character: CharMeta | null }
type Sheets = Record<string, Sheet>;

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

/** Only the player sheets the room needs: standing, walking and bumping (char_* and chibi_*). */
function useSheets() {
  const [sheets, setSheets] = useState<Sheets | null>(null);
  useEffect(() => {
    let dead = false;
    (async () => {
      const man = await fetch("/sprites/manifest.json").then((r) => r.json()).catch(() => ({ sheets: [] }));
      const out: Sheets = {};
      const names = (man.sheets as string[]).filter((n) => (n.startsWith("char_") || n.startsWith("chibi_")) && /_(idle_frozen|walk|bump)$/.test(n));
      await Promise.all(names.map(async (n) => { const s = await loadSheet(n); if (s) out[n] = s; }));
      if (!dead) setSheets(out);
    })();
    return () => { dead = true; };
  }, []);
  return sheets;
}

/* ---------- constants ---------- */

const TARGET_H = 300; // internal render height (nearest-upscaled), as the stage
const CHIBI_U = 1 / 32;
const CHAR_U = (1.3 * 34 * CHIBI_U) / 64; // same as the Freeze stage
const CHAT_W = 360;
const LBL_W = 28, LBL_H = 15;
const POOL = 18; // speech bubble elements

type CamMode = "auto" | "wide" | "iso" | "top";
const CAM_MODES: CamMode[] = ["auto", "wide", "iso", "top"];
interface Pose { pos: THREE.Vector3; look: THREE.Vector3; fov: number }
const rad = (d: number) => (d * Math.PI) / 180;
const pixelFont = Pixelify_Sans({ subsets: ["latin"], weight: ["400", "700"] });
const FONT = pixelFont.style.fontFamily;

/* ---------- views ---------- */

const DIR_XZ: Record<Dir8, [number, number]> = (() => {
  const r = Math.SQRT1_2;
  return { n: [0, -1], ne: [r, -r], e: [1, 0], se: [r, r], s: [0, 1], sw: [-r, r], w: [-1, 0], nw: [-r, -r] };
})();
const VIEW8: Dir8[] = ["s", "se", "e", "ne", "n", "nw", "w", "sw"];
/** The sprite view of a figure facing `tag`'s direction as the camera at (cx, cz) sees it (as stage-replay viewTag). */
function viewTag(tag: string, px: number, pz: number, cx: number, cz: number): string {
  const sp = splitDirTag(tag);
  if (!sp) return tag;
  const [fx, fz] = DIR_XZ[sp.dir];
  let vx = px - cx, vz = pz - cz;
  const len = Math.hypot(vx, vz) || 1;
  vx /= len; vz /= len;
  const cos = -(fx * vx + fz * vz);
  const sin = fx * -vz + fz * vx;
  const i = ((Math.round(Math.atan2(sin, cos) / (Math.PI / 4)) % 8) + 8) % 8;
  return `${sp.anim}_${VIEW8[i]}`;
}

/* ---------- camera ---------- */

const scratchCam = new THREE.PerspectiveCamera();
const scratchV = new THREE.Vector3();
const fromAngles = (look: THREE.Vector3, az: number, pitch: number, d: number) =>
  new THREE.Vector3(look.x + Math.sin(az) * Math.cos(pitch) * d, look.y + Math.sin(pitch) * d, look.z + Math.cos(az) * Math.cos(pitch) * d);

/** The nearest camera on the (az, pitch) ray from `look` that shows every point inside the frame (margin = fraction kept free). */
function fitPose(look: THREE.Vector3, az: number, pitch: number, fov: number, aspect: number, pts: THREE.Vector3[], mx: number, my = mx, dMin = 1, dMax = 220): Pose {
  const c = scratchCam;
  c.fov = fov; c.aspect = aspect; c.near = 0.1; c.far = 400; c.updateProjectionMatrix();
  const fits = (d: number) => {
    c.position.copy(fromAngles(look, az, pitch, d));
    c.lookAt(look);
    c.updateMatrixWorld();
    return pts.every((p) => {
      scratchV.copy(p).project(c);
      return scratchV.z < 1 && Math.abs(scratchV.x) <= 1 - mx && Math.abs(scratchV.y) <= 1 - my;
    });
  };
  let lo = dMin, hi = dMax;
  if (fits(lo)) hi = lo;
  else for (let i = 0; i < 26; i++) { const m = (lo + hi) / 2; if (fits(m)) hi = m; else lo = m; }
  return { pos: fromAngles(look, az, pitch, hi), look: look.clone(), fov };
}

const cellPt = (x: number, y: number, h: number) => new THREE.Vector3(x + 0.5, h, -(y + 0.5));

interface Geo { W: number; H: number; set: LobbySet }

function presetPose(mode: Exclude<CamMode, "auto">, g: Geo, aspect: number): Pose {
  const { W, H } = g;
  const b = g.set.bounds;
  if (mode === "wide") {
    // the players' area and a little of the benches, from the south, a touch east, above the wall's stub
    const pts = [-0.4, W + 0.4].flatMap((x) => [0.6, -H - 0.2].flatMap((z) => [0, 1.9].map((h) => new THREE.Vector3(x, h, z))));
    return fitPose(new THREE.Vector3(W / 2, 0.7, -H / 2 + 0.2), rad(14), rad(36), 36, aspect, pts, 0.05, 0.07);
  }
  if (mode === "iso") {
    const pts = [b.xL, b.xR].flatMap((x) => [b.zFront, b.zBack].flatMap((z) => [0, 1.6].map((h) => new THREE.Vector3(x, h, z))));
    return fitPose(new THREE.Vector3((b.xL + b.xR) / 2, 0.6, (b.zFront + b.zBack) / 2), rad(36), rad(35), 24, aspect, pts, 0.03);
  }
  const pts = [b.xL, b.xR].flatMap((x) => [b.zFront, b.zBack].map((z) => new THREE.Vector3(x, 0, z)));
  return fitPose(new THREE.Vector3((b.xL + b.xR) / 2, 0, (b.zFront + b.zBack) / 2 + 0.3), 0, rad(70), 34, aspect, pts, 0.03);
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A group of speakers (and whoever they address): close, from the south side, angle picked per shot; heads low in frame so the bubbles fit above. */
function groupPose(cells: [number, number][], key: string, aspect: number): Pose {
  const xs = cells.map((c) => c[0] + 0.5), ys = cells.map((c) => c[1] + 0.5);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const look = new THREE.Vector3(cx, 1.35, -cy);
  const azs = [-26, 14, 32, -10, 24];
  const az = rad(azs[hash(key) % azs.length]);
  const pts = cells.flatMap(([x, y]) => [cellPt(x, y, 0), cellPt(x, y, 1.75)]);
  // room above the heads for the bubbles: a virtual point well over the group
  pts.push(new THREE.Vector3(cx, 3.4, -cy));
  return fitPose(look, az, rad(24), 32, aspect, pts, 0.14, 0.06, 8.5, 22);
}

const dolly = (p: Pose, z: number): Pose => ({ ...p, pos: p.look.clone().add(p.pos.clone().sub(p.look).multiplyScalar(z)) });
/** An eased push-in: from `from` to 1 over `ms`, then still (a moving camera would make still sprites step). */
const pushIn = (t: number, ms: number, from: number) => { const u = Math.min(1, Math.max(0, t / ms)); const e = u * u * (3 - 2 * u); return from + (1 - from) * e; };

/* ---------- world ---------- */

interface Billboard {
  quad: THREE.Mesh; shadow: THREE.Mesh; cv: HTMLCanvasElement; ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture; mat: THREE.ShaderMaterial;
  key: string; cw: number; ch: number; shown: boolean;
}
interface World {
  renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; fog: THREE.FogExp2; post: Post; set: LobbySet;
  screen: THREE.Scene; screenCam: THREE.OrthographicCamera; envQuad: THREE.Mesh; shared: SpriteShared;
  players: Record<string, Billboard>; px: { w: number; h: number; f: number }; aspect: number; geo: Geo;
  dispose(): void;
}

function makeBillboard(cw: number, ch: number, shared: SpriteShared, blob: THREE.Texture): Billboard {
  const cv = document.createElement("canvas");
  cv.width = cw; cv.height = ch;
  const ctx = cv.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = false;
  const tex = new THREE.CanvasTexture(cv);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.premultiplyAlpha = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = screenSpriteMaterial(tex, cw, ch, shared);
  const g = new THREE.PlaneGeometry(1, 1);
  g.translate(0.5, 0.5, 0);
  const quad = new THREE.Mesh(g, mat);
  quad.frustumCulled = false;
  quad.visible = false;
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ map: blob, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.visible = false;
  return { quad, shadow, cv, ctx, tex, mat, key: "", cw, ch, shown: false };
}

function buildWorld(canvas: HTMLCanvasElement, data: LobbyData, cg: CharGeom): World {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1d2125);
  const fog = new THREE.FogExp2(0xdfe4e4, 0.0045);
  scene.fog = fog;
  const camera = new THREE.PerspectiveCamera(36, 16 / 9, 0.1, 400);
  const set = buildLobbySet(scene, data.width, data.height);
  const post = makePost(renderer, scene, camera);
  const gu = post.grade.uniforms;
  gu.sat.value = 1.06;
  gu.vig.value = 0.2;
  (gu.toneLo.value as THREE.Vector3).set(0.0, 0.01, 0.032);
  (gu.toneHi.value as THREE.Vector3).set(0.018, 0.01, -0.008);
  post.bloom.strength = 0.42;
  post.bloom.threshold = 0.96;
  post.bloom.radius = 0.5;

  const screen = new THREE.Scene();
  const screenCam = new THREE.OrthographicCamera(0, 1, 1, 0, -10, 10);
  const envMat = envQuadMaterial();
  const eg = new THREE.PlaneGeometry(1, 1);
  eg.translate(0.5, 0.5, 0);
  const envQuad = new THREE.Mesh(eg, envMat);
  envQuad.frustumCulled = false;
  envQuad.renderOrder = -1e6;
  screen.add(envQuad);
  const shared = spriteShared(post.grade, post.depth);
  const blob = blobTexture([58, 56, 62]);
  const players: Record<string, Billboard> = {};
  for (const id of data.ids) {
    const b = makeBillboard(Math.max(cg.w, 64), Math.max(cg.h, 88), shared, blob);
    scene.add(b.shadow);
    screen.add(b.quad);
    players[id] = b;
  }
  return {
    renderer, scene, camera, fog, post, set, screen, screenCam, envQuad, shared, players, px: { w: 1, h: 1, f: 1 }, aspect: 16 / 9,
    geo: { W: data.width, H: data.height, set },
    dispose() {
      set.dispose();
      blob.dispose();
      envMat.dispose(); eg.dispose();
      for (const b of Object.values(players)) { b.tex.dispose(); b.mat.dispose(); b.quad.geometry.dispose(); b.shadow.geometry.dispose(); (b.shadow.material as THREE.Material).dispose(); }
      post.dispose();
      renderer.dispose();
    },
  };
}

/* ---------- labels and bubbles ---------- */

interface LabelCand { id: string; x: number; y: number }
const LBL_TRY: [number, number][] = [[0, 0], [0, -LBL_H], [-LBL_W + 4, -7], [LBL_W - 4, -7], [0, -2 * LBL_H]];
function placeLabels(cands: LabelCand[]): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  const placed: { x: number; y: number }[] = [];
  for (const c of [...cands].sort((a, b) => b.y - a.y)) {
    for (const [dx, dy] of LBL_TRY) {
      const x = c.x + dx, y = c.y + dy;
      if (placed.every((p) => Math.abs(p.x - x) >= LBL_W || Math.abs(p.y - y) >= LBL_H)) {
        placed.push({ x, y });
        out.set(c.id, { x, y });
        break;
      }
    }
  }
  return out;
}

interface Rect { x: number; y: number; w: number; h: number }
const hits = (a: Rect, b: Rect, gap = 5) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/**
 * Place a bubble of w x h whose tail points at (hx, hy): above the head if free, else nudged sideways or stacked above
 * the bubbles already there (older bubbles keep their place). Returns the top-left corner.
 */
function placeBubble(w: number, h: number, hx: number, hy: number, placed: Rect[], SW: number): Rect {
  let best: Rect | null = null, bestScore = Infinity;
  for (const dx of [0, -(w / 2 + 6), w / 2 + 6, -(w + 10), w + 10]) {
    let x = Math.round(hx - w / 2 + dx);
    x = Math.max(6, Math.min(SW - w - 6, x));
    let y = Math.round(hy - h);
    for (let k = 0; k < 8; k++) {
      const hit = placed.filter((p) => hits({ x, y, w, h }, p));
      if (!hit.length) break;
      y = Math.min(...hit.map((p) => p.y)) - h - 6;
    }
    const score = Math.abs(dx) * 0.7 + (hy - h - y) + (y < 4 ? 1000 : 0);
    if (score < bestScore) { bestScore = score; best = { x, y: Math.max(4, y), w, h }; }
  }
  return best!;
}

interface BubbleEl { root: HTMLDivElement; meta: HTMLDivElement; ghost: HTMLSpanElement; typed: HTMLSpanElement; tail: HTMLDivElement; leader: HTMLDivElement; key: string; style: string }

function makeBubbleEl(host: HTMLElement): BubbleEl {
  const leader = document.createElement("div");
  leader.style.cssText = "position:absolute;z-index:1;left:0;top:0;height:2px;background:#14171c;opacity:0.75;transform-origin:0 50%;display:none;";
  host.appendChild(leader);
  const root = document.createElement("div");
  root.style.cssText = "position:absolute;left:0;top:0;display:none;width:max-content;max-width:250px;box-shadow:0 2px 0 rgba(0,0,0,0.45);white-space:normal;transform-origin:50% 100%;";
  const meta = document.createElement("div");
  meta.style.cssText = "font-family:ui-monospace,monospace;font-size:10px;font-weight:700;letter-spacing:0.02em;line-height:1;margin-bottom:3px;";
  const stack = document.createElement("div");
  stack.style.cssText = "display:grid;";
  const ghost = document.createElement("span");
  ghost.style.cssText = "grid-area:1/1;visibility:hidden;height:0;overflow:hidden;";
  const typed = document.createElement("span");
  typed.style.cssText = "grid-area:1/1;";
  stack.append(ghost, typed);
  const tail = document.createElement("div");
  tail.style.cssText = "position:absolute;bottom:-7px;width:11px;height:11px;margin-left:-5.5px;transform:rotate(45deg);border-right:2px solid;border-bottom:2px solid;border-color:inherit;background:inherit;";
  root.append(meta, stack, tail);
  host.appendChild(root);
  return { root, meta, ghost, typed, tail, leader, key: "", style: "" };
}

/** Bubble look per kind: the stage's last-words bubble for a say; whisper smaller, dashed, muted; shout red; gesture an action line. */
function styleBubble(el: BubbleEl, b: Bubble) {
  const st = el.root.style;
  const base = "position:absolute;z-index:2;left:0;top:0;width:max-content;white-space:normal;transform-origin:50% 100%;";
  if (b.type === "gesture") {
    st.cssText = `${base}max-width:220px;padding:3px 9px 4px;border-radius:999px;border:1px solid rgba(255,255,255,0.35);background:rgba(18,21,28,0.86);color:#f1ede2;font-size:12px;font-style:italic;line-height:1.3;box-shadow:0 2px 0 rgba(0,0,0,0.35);`;
    el.tail.style.display = "none";
  } else if (b.type === "whisper") {
    st.cssText = `${base}max-width:210px;padding:4px 8px 5px;border-radius:9px;border:2px dashed #7b8194;background:#eceef3;color:#4a5060;font-size:11.5px;font-style:italic;line-height:1.3;box-shadow:0 2px 0 rgba(0,0,0,0.3);`;
    el.tail.style.display = "block";
  } else if (b.type === "shout") {
    st.cssText = `${base}max-width:260px;padding:5px 9px 6px;border-radius:10px;border:2px solid #d2382c;background:#fff6f2;color:#1a1210;font-size:13px;font-weight:800;letter-spacing:0.02em;line-height:1.28;box-shadow:0 2px 0 rgba(0,0,0,0.45);`;
    el.tail.style.display = "block";
  } else {
    st.cssText = `${base}max-width:250px;padding:5px 9px 6px;border-radius:10px;border:2px solid #14171c;background:#fbf8f0;color:#14171c;font-size:13px;font-weight:600;line-height:1.3;box-shadow:0 2px 0 rgba(0,0,0,0.45);`;
    el.tail.style.display = "block";
  }
  const to = b.to.join(", ");
  el.meta.textContent = b.type === "whisper" ? `whispers → ${to || "?"}` : b.type === "say" && to ? `→ ${to}` : "";
  el.meta.style.display = el.meta.textContent ? "block" : "none";
  el.meta.style.color = b.type === "whisper" ? "#6a7186" : "#7a7466";
  el.meta.style.fontStyle = "normal";
  const text = b.type === "shout" ? b.text.toUpperCase() : b.text;
  el.ghost.textContent = text;
}

/* ---------- chat panel ---------- */

const CHAT = {
  say: { border: "#e9e5d6", text: "#f4f1e6", name: "#8fe0c4", verb: "says" },
  shout: { border: "#ff6b5b", text: "#fff3b0", name: "#ff6b5b", verb: "SHOUTS" },
  whisper: { border: "#7d8296", text: "#b9bccb", name: "#9fb4d8", verb: "whispers" },
  gesture: { border: "#4d5263", text: "#d9d4c4", name: "#e0c890", verb: "" },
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

/** The chat (as the stage's drawChat): newest at the bottom, a portrait, the number, the verb, the words. */
function drawChat(
  ctx: CanvasRenderingContext2D, title: string, lines: Bubble[], t: number, sc: number, W: number, Hh: number,
  portrait: (id: string) => HTMLCanvasElement | undefined, cache: Map<string, string[]>, empty: string,
) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#14171c";
  ctx.fillRect(0, 0, W, Hh);
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  const pad = 5 * sc, ps = 18 * sc, gap = 6 * sc, x0 = 6 * sc;
  const fs = 9 * sc, lh = 11.5 * sc;
  // header
  ctx.font = `700 ${10 * sc}px ${FONT}`;
  ctx.fillStyle = "#c9d1e6";
  ctx.fillText(title, x0, 7 * sc);
  ctx.fillStyle = "#2a2f3a";
  ctx.fillRect(0, 22 * sc, W, 1);
  const top = 28 * sc;
  if (!lines.length) {
    ctx.font = `400 ${fs}px ${FONT}`;
    ctx.fillStyle = "#5d6782";
    ctx.fillText(empty, x0, top + 4 * sc);
    return;
  }
  const bw = W - 2 * x0;
  const tw = bw - 2 * pad;
  ctx.font = `400 ${fs}px ${FONT}`;
  const msgs = lines.map((l) => {
    const ck = `${l.key}:${Math.round(tw)}`;
    let ls = cache.get(ck);
    if (!ls) { ls = wrap(ctx, l.type === "shout" ? l.text.toUpperCase() : l.text, tw); cache.set(ck, ls); }
    return { l, ls, h: pad + ps + 4 * sc + ls.length * lh + pad };
  });
  let start = msgs.length, used = 0;
  while (start > 0 && used + msgs[start - 1].h + gap <= Hh - top - 4 * sc) { start--; used += msgs[start].h + gap; }
  let y = top;
  for (let k = start; k < msgs.length; k++) {
    const { l, ls, h } = msgs[k];
    const s = CHAT[l.type];
    const age = t - l.t0;
    const pop = Math.min(1, Math.max(0, age / 180));
    const last = k === msgs.length - 1;
    const x = x0 + Math.round((1 - pop) * 12 * sc);
    ctx.globalAlpha = pop * (last ? 1 : 0.86);
    ctx.fillStyle = "#0d1016";
    ctx.fillRect(x, y, bw, h);
    ctx.strokeStyle = s.border;
    ctx.lineWidth = last ? 2 : 1;
    ctx.setLineDash(l.type === "whisper" ? [3 * sc, 2 * sc] : []);
    ctx.strokeRect(x + 0.5, y + 0.5, bw - 1, h - 1);
    ctx.setLineDash([]);
    ctx.fillStyle = "#1c212b";
    ctx.fillRect(x + pad, y + pad, ps, ps);
    const pc = portrait(l.id);
    if (pc) { ctx.imageSmoothingEnabled = false; ctx.drawImage(pc, x + pad, y + pad, ps, ps); }
    ctx.font = `700 ${10 * sc}px ${FONT}`;
    ctx.fillStyle = s.name;
    const nx = x + pad + ps + 5 * sc;
    ctx.fillText(l.id, nx, y + pad + 4 * sc);
    const nw = ctx.measureText(`${l.id} `).width;
    ctx.font = `400 ${fs}px ${FONT}`;
    ctx.fillStyle = "#8a90a0";
    const verb = l.type === "whisper" ? `whispers to ${l.to.join(", ") || "?"}` : l.type === "gesture" ? "gestures" : l.to.length ? `${s.verb} to ${l.to.join(", ")}` : s.verb;
    ctx.fillText(verb, nx + nw, y + pad + 5 * sc);
    ctx.fillStyle = s.text;
    ctx.font = `${l.type === "whisper" || l.type === "gesture" ? "italic " : ""}400 ${fs}px ${FONT}`;
    ls.forEach((ln, i) => ctx.fillText(ln, x + pad, y + pad + ps + 4 * sc + i * lh));
    y += h + gap;
  }
  ctx.globalAlpha = 1;
}

/* ---------- the component ---------- */

export function LobbyReplay({ data }: { data: LobbyData }) {
  const sheets = useSheets();
  const script: LobbyScript = useMemo(() => buildLobbyScript(data), [data]);
  const cues = useMemo(() => lobbyCues(script), [script]);
  const nR = script.rounds.length;
  const cast = useMemo(() => castMap(data.ids, castIds(Object.keys(sheets ?? {}))), [data.ids, sheets]);
  const doubles = useMemo(() => charDoubles(data.ids, charIds(Object.keys(sheets ?? {}))), [data.ids, sheets]);
  const cg = useMemo(() => charGeom(sheets ?? {}), [sheets]);
  const [camera, setCamera] = useState<CamMode>("auto");
  const camRef = useRef<CamMode>("auto");
  useEffect(() => { camRef.current = camera; }, [camera]);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chatRef = useRef<HTMLCanvasElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const introRef = useRef<HTMLDivElement>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<World | null>(null);
  const bubblesRef = useRef<BubbleEl[]>([]);
  const size = useRef({ w: 960, h: 540 });
  const st = useRef({ T: 0, playing: true, speed: 1 });
  const [ui, setUi] = useState({ phase: 0, playing: true, speed: 1, tq: 0 });
  const uiRef = useRef(ui);
  const sync = useCallback(() => {
    const s = st.current;
    const next = { phase: phaseAt(script, s.T).phase, playing: s.playing, speed: s.speed, tq: Math.floor(s.T / 250) };
    const u = uiRef.current;
    if (u.phase !== next.phase || u.playing !== next.playing || u.speed !== next.speed || u.tq !== next.tq) { uiRef.current = next; setUi(next); }
  }, [script]);

  // sound: preloaded on mount, unlocked by the first click anywhere; the speaker button mutes
  const sndRef = useRef<LobbySound | null>(null);
  const [snd, setSnd] = useState({ state: "none", muted: false });
  useEffect(() => {
    let dead = false;
    LobbySound.manifest().then((m) => {
      if (dead || !m) return;
      const p = new LobbySound(m);
      sndRef.current = p;
      p.onState = (s) => { if (!dead) setSnd((x) => ({ ...x, state: s })); };
      setSnd((x) => ({ ...x, state: p.state }));
      void p.load();
    });
    return () => { dead = true; sndRef.current?.dispose(); sndRef.current = null; };
  }, []);
  const running = snd.state === "running";
  const toggleSound = () => {
    const p = sndRef.current;
    if (!p) return;
    if (!running) { p.setMuted(false); setSnd((x) => ({ ...x, muted: false })); void p.unlock(); return; }
    p.setMuted(!snd.muted);
    setSnd((x) => ({ ...x, muted: !x.muted }));
  };

  // URL knobs for screenshots: ?round=N (0 = title, N+1 = end) &t=MS &paused=1 &camera=auto|wide|iso|top &speed=2
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.has("round")) st.current.T = globalAt(script, Number(q.get("round")) || 0, Number(q.get("t")) || 0);
    if (q.get("paused") === "1") st.current.playing = false;
    const c = q.get("camera") as CamMode | null;
    if (c && CAM_MODES.includes(c)) setCamera(c);
    const sp = Number(q.get("speed"));
    if (sp > 0) st.current.speed = sp;
    sync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // test hook: window.__lasLobby.seek(round, ms) pauses there (round 0 = title card, N+1 = end card)
  useEffect(() => {
    const hook = {
      seek: (round: number, ms = 0) => { st.current.T = globalAt(script, round, ms); st.current.playing = false; sync(); },
      play: (round: number, ms = 0) => { st.current.T = globalAt(script, round, ms); st.current.playing = true; sync(); },
      state: () => { const p = phaseAt(script, st.current.T); return { ...st.current, round: p.phase, t: p.t, rounds: nR, total: script.total, camera: camRef.current, shot: stageRef.current?.dataset.shot ?? "" }; },
      speed: (x: number) => { st.current.speed = x; sync(); },
      camera: (m: CamMode) => setCamera(m),
      script: () => script.rounds.map((r) => ({
        round: r.n, start: Math.round(r.start), total: Math.round(r.total), movers: r.movers,
        shots: r.shots.map((s) => ({ t0: Math.round(s.t0), t1: Math.round(s.t1), ids: s.ids })),
        bubbles: r.bubbles.map((b) => ({ id: b.id, type: b.type, to: b.to, t0: Math.round(b.t0), t1: Math.round(b.t1), group: b.group })),
      })),
      sfxLog: () => [...(sndRef.current?.log ?? [])],
      audioState: () => sndRef.current?.state ?? "none",
    };
    (window as unknown as { __lasLobby?: typeof hook }).__lasLobby = hook;
    return () => { delete (window as unknown as { __lasLobby?: typeof hook }).__lasLobby; };
  }, [script, nR, sync]);

  // chat portraits: the head and shoulders of each player's front idle frame, real number repainted on a borrowed sheet
  const portraits = useMemo(() => {
    const out: Record<string, HTMLCanvasElement> = {};
    if (!sheets || typeof document === "undefined") return out;
    const has = (n: string) => Boolean(sheets[n]);
    for (const id of data.ids) {
      const pn = playerSheet(has, cast, id, "idle_frozen", doubles);
      const ps = sheets[pn];
      const tg = ps ? pickTag(ps.tags, "idle_s") : null;
      const f = ps?.frames[tg ? ps.tags[tg][0] : 0];
      if (!ps || !f) continue;
      const [ox, oy, cw] = isCharSheet(pn) ? charPortrait(cg) : [4, 1, 24];
      const full = document.createElement("canvas");
      full.width = f.w; full.height = f.h;
      const fx = full.getContext("2d", { willReadFrequently: true })!;
      fx.drawImage(ps.img, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
      const dbl = doubles[id];
      if (dbl && pn.startsWith(`char_${dbl}_`)) fixBib(fx, 0, 0, f.w, f.h, `${ps.img.src}:${tg ? ps.tags[tg][0] : 0}`, dbl, id);
      const c = document.createElement("canvas");
      c.width = cw; c.height = cw;
      const x = c.getContext("2d")!;
      x.imageSmoothingEnabled = false;
      x.drawImage(full, ox, oy, cw, cw, 0, 0, cw, cw);
      out[id] = c;
    }
    return out;
  }, [sheets, data.ids, cast, doubles, cg]);

  // build the world once the sheets are in
  useEffect(() => {
    if (!sheets || !canvasRef.current) return;
    const w = buildWorld(canvasRef.current, data, cg);
    worldRef.current = w;
    const host = labelsRef.current!;
    host.innerHTML = "";
    for (const id of data.ids) {
      const l = document.createElement("div");
      l.dataset.label = id;
      l.className = "absolute left-0 top-0 hidden font-mono text-[11px] font-bold leading-none";
      l.style.cssText += ";padding:2px 3px 1px;border-radius:3px;border:1px solid rgba(212,162,69,0.65);background:rgba(22,14,28,0.78);color:#f6efe0;box-shadow:0 1px 0 rgba(0,0,0,0.5);";
      l.textContent = id;
      host.appendChild(l);
    }
    bubblesRef.current = Array.from({ length: POOL }, () => makeBubbleEl(host));
    fit();
    return () => { w.dispose(); worldRef.current = null; host.innerHTML = ""; bubblesRef.current = []; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheets, data, cg]);

  const fit = useCallback(() => {
    const w = worldRef.current, stage = stageRef.current;
    if (!stage) return;
    const total = stage.parentElement?.clientWidth ?? 1200;
    const wide = window.innerWidth >= 1024;
    const vw0 = Math.max(320, wide ? total - CHAT_W - 12 : total);
    const vh0 = Math.round(Math.min(Math.max(300, window.innerHeight - 150), vw0 * 9 / 16));
    const f = Math.max(1, Math.round(vh0 / TARGET_H));
    const iw = Math.floor(vw0 / f), ih = Math.floor(vh0 / f);
    const vw = iw * f, vh = ih * f;
    size.current = { w: vw, h: vh };
    stage.style.width = `${vw}px`;
    stage.style.height = `${vh}px`;
    const chat = chatRef.current;
    if (chat) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = wide ? CHAT_W : vw0, ch = wide ? vh : 300;
      chat.style.width = `${cw}px`;
      chat.style.height = `${ch}px`;
      chat.width = Math.round(cw * dpr);
      chat.height = Math.round(ch * dpr);
    }
    if (w) {
      w.renderer.setSize(vw, vh, false);
      w.post.setSize(iw, ih);
      w.px = { w: vw, h: vh, f };
      w.screenCam.right = vw; w.screenCam.top = vh;
      w.screenCam.updateProjectionMatrix();
      w.envQuad.scale.set(vw, vh, 1);
      w.shared.res.value.set(vw, vh);
      w.shared.f.value = f;
      w.camera.aspect = vw / vh;
      w.camera.updateProjectionMatrix();
      w.aspect = vw / vh;
    }
  }, []);
  useEffect(() => {
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [fit, sheets]);

  // draw + advance loop
  useEffect(() => {
    if (!sheets) return;
    let raf = 0, last = performance.now();
    const tmp = new THREE.Vector3();
    const has = (n: string) => Boolean(sheets[n]);
    const cm = { mode: "" as CamMode | "", t0: 0, from: null as Pose | null, cur: null as Pose | null, key: "" };
    const slotOf = new Map<string, number>();
    const chatCache = new Map<string, string[]>();
    let chatKey = "";

    const drawFrame = (b: Billboard, sheet: Sheet, idx: number, bib: [string, string] | null): Frame | null => {
      const f = sheet.frames[idx];
      if (!f) return null;
      const key = `${sheet.img.src}:${idx}:${bib ? bib[1] : ""}`;
      if (key !== b.key) {
        b.key = key;
        b.ctx.clearRect(0, 0, b.cv.width, b.cv.height);
        const ox = Math.round((b.cv.width - f.w) / 2), oy = b.cv.height - f.h;
        b.ctx.drawImage(sheet.img, f.x, f.y, f.w, f.h, ox, oy, f.w, f.h);
        if (bib) fixBib(b.ctx, ox, oy, f.w, f.h, `${sheet.img.src}:${idx}`, bib[0], bib[1]);
        b.tex.needsUpdate = true;
      }
      return f;
    };
    const tagFrame = (sheet: Sheet, tag: string, elapsed: number, loop: boolean): number | null => {
      const name = pickTag(sheet.tags, tag);
      if (!name) return null;
      const range = sheet.tags[name];
      const fr = sheet.frames.slice(range[0], range[1] + 1);
      return range[0] + frameAt(fr.map((x) => x.dur), elapsed, loop);
    };

    const draw = (now: number) => {
      const w = worldRef.current;
      if (!w) return;
      const s = st.current;
      const { phase, t } = phaseAt(script, s.T);
      const rs = phase >= 1 && phase <= nR ? script.rounds[phase - 1] : null;
      const cam = w.camera;
      const g = w.geo;

      // ----- where everyone is
      type P = { id: string; x: number; y: number; dir: Dir8; moving: ReturnType<typeof actorAt>["moving"]; elapsed: number };
      const people: P[] = [];
      const first = script.rounds[0], lastR = script.rounds[nR - 1];
      for (const id of data.ids) {
        if (rs) {
          const a = rs.actors[id];
          const pos = rs.startPos[id] ?? rs.endPos[id];
          if (!a || !pos) continue;
          const p = actorAt(a, pos, t);
          people.push({ id, x: p.x, y: p.y, dir: p.dir, moving: p.moving, elapsed: p.elapsed });
        } else if (phase === 0 && first) {
          const a = first.actors[id], pos = first.startPos[id];
          if (a && pos) people.push({ id, x: pos[0], y: pos[1], dir: a.face0, moving: null, elapsed: 0 });
        } else if (lastR) {
          const a = lastR.actors[id], pos = lastR.endPos[id];
          if (a && pos) people.push({ id, x: pos[0], y: pos[1], dir: a.face1, moving: null, elapsed: 0 });
        }
      }
      const posOf = new Map(people.map((p) => [p.id, p]));

      // ----- camera
      const mode = camRef.current;
      let pose: Pose;
      let shotKey: string = mode;
      if (mode === "auto") {
        const wide = presetPose("wide", g, w.aspect);
        if (phase === 0) { pose = dolly(wide, 1.45 - 0.35 * pushIn(t, LOBBY_T.introMs, 0)); shotKey = "intro"; }
        else if (!rs) { pose = dolly(wide, 1 + 0.12 * (1 - pushIn(t, 3200, 0))); shotKey = "end"; }
        else {
          const sh = rs.shots.find((x) => t >= x.t0 && t < x.t1 + LOBBY_T.groupGap) ?? null;
          if (!sh) {
            // the establishing shot: the whole room while the moves play, a short push-in, then still
            pose = dolly(wide, pushIn(t, 1500, 1.1));
            shotKey = `${rs.n}:wide`;
          } else {
            const cells = sh.ids.map((id) => rs.endPos[id]).filter(Boolean) as [number, number][];
            pose = dolly(groupPose(cells, sh.key, w.aspect), pushIn(t - sh.t0, 1300, 1.07));
            shotKey = sh.key;
          }
        }
        cm.from = null;
      } else {
        pose = presetPose(mode, g, w.aspect);
        if (mode !== cm.mode) { cm.from = cm.cur ? { pos: cm.cur.pos.clone(), look: cm.cur.look.clone(), fov: cm.cur.fov } : null; cm.t0 = now; }
        if (cm.from) {
          const u = Math.min(1, (now - cm.t0) / 900);
          const e = u * u * (3 - 2 * u);
          pose = { pos: cm.from.pos.clone().lerp(pose.pos, e), look: cm.from.look.clone().lerp(pose.look, e), fov: cm.from.fov + (pose.fov - cm.from.fov) * e };
          if (u >= 1) cm.from = null;
        }
      }
      cm.mode = mode;
      cm.cur = { pos: pose.pos.clone(), look: pose.look.clone(), fov: pose.fov };
      cam.position.copy(pose.pos);
      cam.fov = pose.fov;
      cam.updateProjectionMatrix();
      cam.lookAt(pose.look);
      cam.updateMatrixWorld();
      w.set.view(cam);
      // the clock on the wall runs with the replay (a quarter to ten when the room opens)
      w.set.update(now, 9 * 60 + 44 + s.T / 60000);
      const host = stageRef.current;
      if (host && host.dataset.shot !== shotKey) host.dataset.shot = shotKey;

      // ----- sprites, at their true perspective scale, foot points snapped to whole screen px (as the stage)
      const SW = w.px.w, SH = w.px.h;
      const tanH = Math.tan(rad(cam.fov) / 2);
      const depthOf = (x: number, y: number, z: number) => -tmp.set(x, y, z).applyMatrix4(cam.matrixWorldInverse).z;
      const ppu = (d: number) => SH / (2 * d * tanH);
      const fogD = w.fog.density;
      const place = (b: Billboard, x: number, y: number, z: number, wu: number, below: number) => {
        const d = depthOf(x, y, z);
        b.shown = false;
        b.quad.visible = false;
        if (d <= cam.near + 0.05) return null;
        const k = ppu(d) * wu;
        tmp.set(x, y, z).project(cam);
        const sx = Math.round((tmp.x * 0.5 + 0.5) * SW), sy = Math.round((-tmp.y * 0.5 + 0.5) * SH);
        const qw = b.cw * k, qh = b.ch * k;
        const left = sx - (b.cw / 2) * k, bottom = sy + below * k;
        if (left > SW || left + qw < 0 || bottom - qh > SH || bottom < 0) return { sx, sy, d, k };
        b.quad.position.set(left, SH - bottom, 0);
        b.quad.scale.set(qw, qh, 1);
        b.quad.renderOrder = -d;
        const u = b.mat.uniforms;
        u.zBot.value = d;
        u.zTop.value = depthOf(x, y + qh / ppu(d), z);
        u.zEps.value = 0.25 + 0.015 * d;
        u.fogAmt.value = Math.min(0.5, 1 - Math.exp(-fogD * fogD * d * d));
        u.scale.value = k;
        b.quad.visible = true;
        b.shown = true;
        return { sx, sy, d, k };
      };
      const heads: Record<string, { x: number; y: number }> = {};
      const cands: LabelCand[] = [];
      const seen = new Set<string>();
      for (const p of people) {
        const b = w.players[p.id];
        if (!b) continue;
        const x = p.x + 0.5, z = -(p.y + 0.5);
        let kind = "idle_frozen", tag = `idle_${p.dir}`, elapsed = 0, loop = false;
        if (p.moving?.kind === "walk") { kind = "walk"; tag = `walk_${p.dir}`; elapsed = p.elapsed; loop = true; }
        else if (p.moving?.kind === "bump") { kind = "bump"; tag = `bump_${p.dir}`; elapsed = p.elapsed / 0.75; loop = false; }
        let sheetName = playerSheet(has, cast, p.id, kind, doubles);
        let sheet = sheets[sheetName];
        const vt = viewTag(tag, x, z, cam.position.x, cam.position.z);
        let idx = sheet ? tagFrame(sheet, vt, elapsed, loop) : null;
        if (idx === null) {
          // no walk/bump sheet: stand (one still frame)
          sheetName = playerSheet(has, cast, p.id, "idle_frozen", doubles);
          sheet = sheets[sheetName];
          idx = sheet ? tagFrame(sheet, viewTag(`idle_${p.dir}`, x, z, cam.position.x, cam.position.z), 0, false) : null;
        }
        if (!sheet || idx === null) continue;
        const big = isCharSheet(sheetName);
        const dbl = doubles[p.id];
        const fr = drawFrame(b, sheet, idx, dbl && sheetName.startsWith(`char_${dbl}_`) ? [dbl, p.id] : null);
        if (!fr) continue;
        const below = Math.max(0, fr.h - (big ? cg.feetY : CHIBI_FEET));
        const at = place(b, x, 0, z, big ? CHAR_U : CHIBI_U, below);
        const u = b.mat.uniforms;
        u.opacity.value = 1;
        (u.tint.value as THREE.Color).setRGB(1.0, 1.0, 1.0);
        (u.rimColor.value as THREE.Color).setRGB(0.92, 0.96, 1.0);
        u.rimAmt.value = 0.14;
        (u.hurt.value as THREE.Color).setRGB(0, 0, 0);
        b.shadow.visible = true;
        b.shadow.position.set(x + 0.03, 0.02, z + 0.02);
        b.shadow.scale.set(big ? 1.0 : 0.85, big ? 0.6 : 0.5, 1);
        seen.add(p.id);
        if (!at || !b.shown) continue;
        const hp = { x: at.sx, y: at.sy - ((big ? cg.figH : CHIBI_FEET - 3) + 1) * at.k - 2 };
        heads[p.id] = hp;
        cands.push({ id: p.id, x: hp.x, y: hp.y - 3 });
      }
      for (const id of data.ids) if (!seen.has(id)) { const b = w.players[id]; b.quad.visible = false; b.shown = false; b.shadow.visible = false; }
      const views = people.map((p) => `${p.id}:${w.players[p.id]?.key.split(":").pop() ?? ""}`).length;
      if (host && host.dataset.people !== String(views)) host.dataset.people = String(views);

      // ----- the bubbles up now (and who is talking)
      const active: Bubble[] = rs ? rs.bubbles.filter((b) => t >= b.t0 && t < b.t1) : [];
      const talking = new Set(active.map((b) => b.id));
      const placed = placeLabels(cands);
      const labels = labelsRef.current;
      if (labels) {
        for (const id of data.ids) {
          const el = labels.querySelector<HTMLElement>(`[data-label="${id}"]`);
          if (!el) continue;
          const at = placed.get(id);
          if (!at || phase === 0) { el.style.display = "none"; continue; }
          el.style.display = "block";
          const on = talking.has(id);
          el.style.borderColor = on ? "#f6efe0" : "rgba(212,162,69,0.65)";
          el.style.background = on ? "rgba(40,26,50,0.92)" : "rgba(22,14,28,0.78)";
          el.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) translate(-50%, -100%)`;
        }
      }
      const pool = bubblesRef.current;
      // keep each bubble in its element while it lasts
      const live = new Set(active.map((b) => b.key));
      for (const [k, i] of [...slotOf]) if (!live.has(k)) { slotOf.delete(k); pool[i].key = ""; }
      const rects: Rect[] = [];
      const used = new Set<number>();
      for (const b of active) {
        let i = slotOf.get(b.key);
        if (i === undefined) {
          i = pool.findIndex((e, j) => !e.key && !used.has(j));
          if (i < 0) continue;
          slotOf.set(b.key, i);
          pool[i].key = b.key;
        }
        used.add(i);
        const el = pool[i];
        const sk = `${b.key}`;
        if (el.style !== sk) { styleBubble(el, b); el.style = sk; }
        const hp = heads[b.id];
        const lab = placed.get(b.id);
        if (!hp || phase === 0) { el.root.style.display = "none"; el.leader.style.display = "none"; continue; }
        // typed so far
        const full = el.ghost.textContent ?? "";
        const n = b.type === "gesture" ? full.length : Math.max(0, Math.min(full.length, Math.floor((t - b.t0 - LOBBY_T.leadMs) / Math.max(1, b.charMs)) + 1));
        const txt = full.slice(0, n);
        if (el.typed.textContent !== txt) el.typed.textContent = txt;
        el.root.style.display = "block";
        const bw = el.root.offsetWidth, bh = el.root.offsetHeight;
        const anchorY = (lab ? lab.y - LBL_H : hp.y) - 9;
        const r = placeBubble(bw, bh, hp.x, anchorY, rects, size.current.w);
        rects.push(r);
        const age = t - b.t0;
        const shake = b.type === "shout" && age < 480 ? Math.round(Math.sin(age / 17) * 2) : 0;
        const pop = Math.min(1, age / 140);
        const fade = t >= b.fade ? Math.max(0, 1 - (t - b.fade) / LOBBY_T.fadeMs) : 1;
        el.root.style.opacity = String(Math.min(pop * 1.4, 1) * fade);
        el.root.style.transform = `translate(${r.x + shake}px, ${r.y}px) scale(${(0.88 + 0.12 * pop).toFixed(3)})`;
        // the tail over the speaker; a leader line when the bubble had to move away
        const tx = Math.max(14, Math.min(bw - 14, hp.x - r.x));
        el.tail.style.left = `${Math.round(tx)}px`;
        const bx = r.x + tx, by = r.y + bh + 6;
        const ty = anchorY + 2;
        const len = Math.hypot(hp.x - bx, ty - by);
        if (b.type !== "gesture" && len > 10) {
          el.leader.style.display = "block";
          el.leader.style.width = `${Math.round(len)}px`;
          el.leader.style.opacity = String(0.75 * fade);
          el.leader.style.transform = `translate(${Math.round(bx)}px, ${Math.round(by)}px) rotate(${Math.atan2(ty - by, hp.x - bx)}rad)`;
        } else el.leader.style.display = "none";
      }
      pool.forEach((e, i) => { if (!used.has(i)) { e.root.style.display = "none"; e.leader.style.display = "none"; } });

      // ----- overlays: the title card fades out, the HUD
      const intro = introRef.current;
      if (intro) {
        const o = phase === 0 ? Math.min(1, Math.max(0, (LOBBY_T.introMs - t) / 700)) : 0;
        intro.style.opacity = String(o);
        intro.style.display = o > 0 ? "flex" : "none";
      }
      const hud = hudRef.current;
      if (hud) {
        const txt = rs ? `ROUND ${rs.n} / ${data.planned}` : "";
        if (hud.dataset.text !== txt) { hud.dataset.text = txt; (hud.lastElementChild as HTMLElement).textContent = txt; }
        hud.style.display = rs ? "flex" : "none";
      }

      // ----- render: the env at low res through the post chain, then the sprites at full res
      w.shared.near.value = cam.near;
      w.shared.far.value = cam.far;
      w.shared.fogColor.value.copy(w.fog.color);
      (w.post.grade.uniforms.time as { value: number }).value = now;
      w.post.composer.render();
      (w.envQuad.material as THREE.ShaderMaterial).uniforms.map.value = w.post.output();
      w.renderer.setRenderTarget(null);
      w.renderer.render(w.screen, w.screenCam);

      // ----- chat: the lines of this round said so far
      const chat = chatRef.current;
      const cx = chat?.getContext("2d");
      if (chat && cx) {
        const shown = rs ? rs.bubbles.filter((b) => t >= b.t0).sort((a, b) => a.t0 - b.t0) : [];
        const newest = shown[shown.length - 1];
        const k = `${phase}:${shown.length}:${chat.width}:${chat.height}:${newest && t - newest.t0 < 200 ? Math.floor(t / 16) : 0}`;
        if (k !== chatKey) {
          chatKey = k;
          const dpr = chat.width / parseFloat(chat.style.width || String(chat.width));
          const title = rs ? `ROUND ${rs.n} / ${data.planned}` : phase === 0 ? "THE WAITING ROOM" : "THE WAITING ROOM IS OVER";
          const empty = rs ? (t < LOBBY_T.talkAt ? "..." : "Nobody speaks this round.") : phase === 0 ? `${data.ids.length} players are brought in.` : "Next: the game.";
          drawChat(cx, title, shown, t, 1.4 * dpr, chat.width, chat.height, (id) => portraits[id], chatCache, empty);
        }
      }
    };

    const tick = (now: number) => {
      const dt = Math.min(100, now - last);
      last = now;
      const s = st.current;
      if (s.playing) {
        s.T += dt * s.speed;
        if (s.T >= script.total) { s.T = script.total; s.playing = false; }
      }
      sync();
      try { sndRef.current?.update(s.T, s.playing, s.speed, cues); } catch { /* sound never stops the replay */ }
      draw(now);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [sheets, script, data, cast, doubles, cg, nR, portraits, cues, sync]);

  /* ---------- controls ---------- */

  const goRound = (n: number) => {
    st.current.T = globalAt(script, Math.max(0, Math.min(nR + 1, n)), 0);
    sync();
  };
  const prev = () => {
    const p = phaseAt(script, st.current.T);
    goRound(p.t > 1200 ? p.phase : p.phase - 1);
  };
  const togglePlay = () => {
    const s = st.current;
    void sndRef.current?.unlock();
    if (!s.playing && s.T >= script.total - 1) s.T = 0;
    s.playing = !s.playing;
    sync();
  };
  const isEnd = ui.phase > nR;
  const fmt = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
  const roundLabel = ui.phase === 0 ? "title" : isEnd ? "end" : `round ${ui.phase}/${data.planned}`;
  const stageHref = `/runs/${encodeURIComponent(data.id)}/stage`;
  const blocked = snd.state !== "none" && !running && !snd.muted;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={prev} disabled={ui.phase <= 0 && ui.tq < 5} aria-label="Previous round"><ChevronLeft className="size-4" /></Button>
        <Button size="sm" onClick={togglePlay} aria-label={ui.playing ? "Pause" : "Play"}>
          {ui.playing ? <Pause className="size-4" /> : <Play className="size-4" />}
          {ui.playing ? "Pause" : "Play"}
        </Button>
        <Button size="sm" variant="outline" onClick={() => goRound(ui.phase + 1)} disabled={isEnd} aria-label="Next round"><ChevronRight className="size-4" /></Button>
        <Button size="sm" variant="outline" className="w-12 font-mono" title="Playback speed" onClick={() => { const sp = [1, 2, 4]; st.current.speed = sp[(sp.indexOf(st.current.speed) + 1) % sp.length] ?? 1; sync(); }}>{ui.speed}x</Button>
        <Button size="sm" variant="outline" title={blocked ? "The browser blocks sound until you click: click to enable it" : snd.muted ? "Unmute" : "Mute"} aria-label={running && !snd.muted ? "Mute" : "Enable sound"} disabled={snd.state === "none"} onClick={toggleSound}>
          {running && !snd.muted ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
        </Button>
        <Button size="sm" variant="outline" className="w-36" title="auto: a wide shot at the start of each round, then the groups of speakers; or a fixed view" onClick={() => setCamera((c) => CAM_MODES[(CAM_MODES.indexOf(c) + 1) % CAM_MODES.length])}>
          Camera: {camera}
        </Button>
        <div className="relative min-w-48 flex-1 pb-3.5">
          <input
            type="range" min={0} max={Math.round(script.total)} step={100} value={Math.min(ui.tq * 250, script.total)}
            onChange={(e) => { st.current.T = Number(e.target.value); sync(); }}
            className="w-full accent-current" aria-label="Position"
          />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-3">
            {script.rounds.map((r) => (
              <div key={r.n} className="absolute top-0 h-full border-l border-foreground/30 pl-0.5 font-mono text-[9px] leading-none text-muted-foreground" style={{ left: `${(r.start / script.total) * 100}%` }}>
                {r.n}
              </div>
            ))}
          </div>
        </div>
        <span className="font-mono text-xs">{roundLabel}</span>
        <span className="font-mono text-xs text-muted-foreground">{fmt(ui.tq * 250)} / {fmt(script.total)}</span>
      </div>
      <div className="flex flex-col gap-3 lg:flex-row">
        {!sheets && <p className="text-sm text-muted-foreground">Loading sprites...</p>}
        <div ref={stageRef} className="relative shrink-0 overflow-hidden rounded-md border-[0.5px] border-border bg-black" style={{ display: sheets ? "block" : "none" }} data-round={ui.phase}>
          <canvas ref={canvasRef} className="block h-full w-full" style={{ imageRendering: "pixelated" }} />
          <div ref={labelsRef} className="pointer-events-none absolute inset-0 overflow-hidden" style={{ fontFamily: "var(--font-sans, system-ui), system-ui, sans-serif" }} />
          <div ref={hudRef} className="pointer-events-none absolute left-3 top-3 hidden items-baseline gap-2 rounded px-2.5 py-1.5" style={{ fontFamily: FONT, background: "rgba(14,16,22,0.72)", border: "1px solid rgba(233,229,214,0.25)" }}>
            <span className="text-[11px] tracking-[0.25em] text-[#9fb0c6]">WAITING ROOM</span>
            <span className="font-mono text-[15px] font-bold leading-none tracking-wide text-[#f4f1e6]" />
          </div>
          <div ref={introRef} className="pointer-events-none absolute inset-0 flex items-center justify-center" style={{ fontFamily: FONT, background: "radial-gradient(ellipse at center, rgba(12,14,18,0.35), rgba(12,14,18,0.78))" }}>
            <div className="flex flex-col items-center gap-3 px-8 text-center">
              <div className="text-[13px] tracking-[0.5em] text-[#b6bfcc]">LAST AGENT STANDING</div>
              <div className="text-[60px] font-bold leading-none tracking-wider text-[#f4f1e6]" style={{ textShadow: "0 4px 24px rgba(0,0,0,0.8)" }}>WAITING ROOM</div>
              <div className="font-mono text-[15px] tracking-wide text-[#dfe4ea]">{data.ids.length} players &middot; {data.planned} rounds</div>
            </div>
          </div>
          {blocked && (
            <button type="button" onClick={() => void sndRef.current?.unlock()} className="absolute right-3 top-3 flex items-center gap-1.5 rounded-md border border-white/40 bg-black/75 px-2.5 py-1.5 text-xs font-medium text-white shadow hover:bg-black/90">
              <VolumeX className="size-3.5" /> Click to enable sound
            </button>
          )}
          {isEnd && (
            <div className="absolute inset-0 flex items-center justify-center" style={{ fontFamily: FONT, background: "radial-gradient(ellipse at center, rgba(12,14,18,0.45), rgba(12,14,18,0.82))", animation: "lasCard 700ms ease-out" }} data-end-card="">
              <div className="flex flex-col items-center gap-4 rounded-md px-10 py-7 text-center" style={{ background: "rgba(16,18,24,0.82)", border: "1px solid rgba(233,229,214,0.28)", boxShadow: "0 10px 40px rgba(0,0,0,0.6)" }}>
                <div className="text-[12px] tracking-[0.4em] text-[#9fb0c6]">THE LOUDSPEAKER CHIMES</div>
                <div className="text-[46px] font-bold leading-none tracking-wide text-[#f4f1e6]">The game begins</div>
                <div className="font-mono text-[13px] text-[#c9d1e6]">{data.ids.length} players &middot; {nR} rounds in the waiting room</div>
                <Link href={stageHref} className="mt-1 rounded border border-[#e9e5d6]/60 bg-[#f4f1e6] px-4 py-1.5 font-mono text-[14px] font-bold text-[#14171c] hover:bg-white">
                  Watch the game &rarr;
                </Link>
              </div>
              <style>{"@keyframes lasCard{from{opacity:0;transform:scale(1.03)}to{opacity:1;transform:none}}"}</style>
            </div>
          )}
        </div>
        <canvas ref={chatRef} className="shrink-0 rounded-md border-[0.5px] border-border" style={{ display: sheets ? "block" : "none" }} />
      </div>
    </div>
  );
}

