"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { ChevronLeft, ChevronRight, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { Pixelify_Sans } from "next/font/google";
import { Button } from "@/components/ui/button";
import {
  castIds, castMap, DIGITS, showsBack, buildTurnScript, chatFeed, LAST_WORDS_CHAR_MS, LAST_WORDS_HOLD_MS, LAST_WORDS_FADE_MS, corpsesByTurn, dirsByTurn, frameAt, poseAt, watcherAt,
  speechHighlights, planShots, shotAt, pickTag, reverseTag, reverseWatcherTag, splitDirTag, parsePace, turnRateOf, headOf, carrySongs,
  type Anims, type Dir8, type Shot, type Speech, type SpeechMode, type TurnScript,
} from "@/lib/pixel";
import type { Episode } from "@/lib/types";
import { useSongAudio } from "@/lib/use-song-audio";
import { sfxCues } from "@/lib/sfx";
import { blobTexture, envQuadMaterial, makePost, screenSpriteMaterial, spriteShared, type Post, type SpriteShared } from "@/lib/stage-art";
import { buildYard, YARD, type YardStage } from "@/lib/stage-yard";
import {
  animsOver, assignShots, charDoubles, charIds, isCharSheet, lookFor, lookTarget, LookHold, playerSeg, playerSheet, stareSweep, victimsOf, wardenPoseAt,
  watcherFigure, charGeom, charPortrait, CHIBI_FEET, type CharGeom, type CharMeta, type WardenPost, type WatcherFigure,
} from "@/lib/figures";

/* ---------- sprite sheets (same loading approach as pixel-replay.tsx) ---------- */

interface Frame { x: number; y: number; w: number; h: number; dur: number }
interface Sheet { img: HTMLImageElement; frames: Frame[]; tags: Record<string, [number, number]>; character: CharMeta | null }
type Sheets = Record<string, Sheet>;

/** Aseprite tags can overrun into the next tag; cut each tag at the next tag's start. */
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

/** Animation registry over the char_<id> sheets of this run's players and the chibi casts they fall back to. */
function animsFor(sheets: Sheets, cast: string[], chars: string[]): Anims {
  return animsOver(sheets, [...chars.map((id) => `char_${id}`), ...cast.map((c) => `chibi_${c}`)]);
}

/** The player's number in white 3x5 digits, centred on x, top at y (jacket back: x=16, y=23 in a 32x40 frame). */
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

/* ---------- scene constants ---------- */

const TARGET_H = 300; // internal render height in px (nearest-upscaled); the integer factor is chosen from the view height
/*
 * Billboard scales, in world units per sprite pixel. Chibis (32x40, figure ~34 px) keep their old size (1/32).
 * A character pixel keeps the size it had with the old 64 px figures (1.3x a chibi's height), so the sprite scale k is
 * picked exactly as before; the v3 figures (~72 px, CharGeom.figH) are just more pixels tall. Every billboard's origin
 * is the bottom-centre of its canvas, lowered by the frame's soles row so the soles touch the floor.
 */
const CHIBI_U = 1 / 32;
const CHAR_U = (1.3 * 34 * CHIBI_U) / 64;
const CHIBI_HEAD = CHIBI_FEET - 3;
/** The doll is ~142 px tall in a 96x144 frame (feet on row ~143): 2.75x the old 64 px character (~2.45x a v3 one). */
const DOLL_U = (2.75 * 64 * CHAR_U) / 142;
const LANTERN_U = 2.7 / 48; // the old 48x64 watcher at its old size
/** The behind wide shot's distance relative to framing the whole field: closer, so contestants read big. */
const BEHIND_PULL = 0.75;
/** ...and its look-at point moved towards the camera (world units), so the front row stays in frame. */
const BEHIND_LEAD = 1.4;
const CHAT_W = 340;
const CHAT_SC = 1.5;

type CamMode = "auto" | "iso" | "behind" | "watcher" | "top" | "orbit";
const CAM_MODES: CamMode[] = ["auto", "iso", "behind", "watcher", "top", "orbit"];
type Preset = Exclude<CamMode, "auto">;

/**
 * The yard's mood (green = calm, red = alarm). Sprite tint/rim are linear multipliers on the sprite texels; alarm
 * scales the red vignette pulse; toneLo/toneHi are the grade's split tone; bloom is the bloom pass strength and threshold.
 * Daylight: blue-ish shadows, warm highlights, light haze; red light cools and desaturates without turning to night.
 */
interface Mood {
  bg: number; fog: number; density: number; exposure: number; sat: number; vig: number;
  tint: readonly number[]; rim: readonly number[]; rimAmt: number; alarm: number;
  toneLo: readonly number[]; toneHi: readonly number[]; bloom: readonly [number, number];
  /** strength of the white screen flash at each shot (kept low so the bright frame stays readable) */
  shotFlash: number;
}
const MOOD: { green: Mood; red: Mood } = {
  green: { bg: 0xcfe4f0, fog: 0xd4e4ec, density: 0.0062, exposure: 0.95, sat: 1.14, vig: 0.16, tint: [1.02, 1.0, 0.96], rim: [1.0, 0.96, 0.82], rimAmt: 0.1, alarm: 0, toneLo: [0.0, 0.012, 0.035], toneHi: [0.02, 0.012, -0.012], bloom: [0.35, 3.0], shotFlash: 0.14 },
  red: { bg: 0xb4c4d8, fog: 0xb6c4d6, density: 0.006, exposure: 0.9, sat: 0.84, vig: 0.3, tint: [0.9, 0.92, 1.0], rim: [1.0, 0.24, 0.18], rimAmt: 0.5, alarm: 0.3, toneLo: [-0.01, 0.006, 0.04], toneHi: [-0.015, 0.0, 0.015], bloom: [0.45, 3.0], shotFlash: 0.14 },
};
interface Geo {
  /** the Watcher's floor height (top of the plinth) */
  wy: number;
  /** the yard's walls and tree */
  yard: { xL: number; xR: number; zFront: number; zBack: number; wallH: number; tree: YardStage["tree"] };
  W: number; H: number; beyond: number; wx: number; wz: number; aspect: number; /** Watcher figure height */ wh: number; /** Watcher world units per sprite px */ wu: number; /** look-at height of the Watcher close-up, as a fraction of wh */ wlook: number }
interface Pose { pos: THREE.Vector3; look: THREE.Vector3; fov: number }

const rad = (d: number) => (d * Math.PI) / 180;
const frameDist = (rv: number, rh: number, fov: number, aspect: number) => {
  const tv = Math.tan(rad(fov) / 2);
  return Math.max(rv / tv, rh / (tv * aspect));
};
const fromAngles = (look: THREE.Vector3, az: number, pitch: number, d: number) =>
  new THREE.Vector3(look.x + Math.sin(az) * Math.cos(pitch) * d, look.y + Math.sin(pitch) * d, look.z + Math.cos(az) * Math.cos(pitch) * d);

/**
 * Camera presets as a function of the field size; every one returns a position, a look-at point and a fov. Framed to
 * take in the tree and the doll, and kept inside the walls where a wall would otherwise block the view (walls the
 * camera stands outside of are cut away by the set).
 */
function presetPose(name: Preset, g: Geo, clock: number): Pose {
  const { W, H, beyond, wx, wz, aspect } = g;
  const y = g.yard;
  const D = H + beyond;
  switch (name) {
    case "behind": {
      // high over the south wall, the field running away to the doll and the tree
      const look = new THREE.Vector3(W / 2 + 0.2, 2.3, -D * 0.56 + BEHIND_LEAD);
      const az = rad(10), pitch = rad(21), fov = 54;
      const d = BEHIND_PULL * Math.max(D * 1.06, frameDist(D * 0.38, W / 2 + 1.0, fov, aspect));
      return { pos: fromAngles(look, az, pitch, d), look, fov };
    }
    case "iso": {
      const az = rad(36), pitch = rad(36), fov = 22;
      const depth = D + YARD.dollBack + 2.0; // the field, the doll and the tree's trunk
      const c = new THREE.Vector3(W / 2, 1.4, -depth / 2 + 0.3);
      const rh = (W * Math.cos(az) + depth * Math.sin(az)) / 2 + 0.6;
      const rv = ((W * Math.sin(az) + depth * Math.cos(az)) / 2) * Math.sin(pitch) + 2.6;
      return { pos: fromAngles(c, az, pitch, frameDist(rv, rh, fov, aspect)), look: c, fov };
    }
    case "watcher": {
      // over the doll's shoulder, on the side away from the tree, above the cut-away north wall
      const s = y.tree.side;
      return { pos: new THREE.Vector3(wx - s * 3.0, g.wy + 10.4, wz - 6.4), look: new THREE.Vector3(W / 2 - s * 0.3, 0, -D * 0.42), fov: 44 };
    }
    case "top": {
      const look = new THREE.Vector3(W / 2, 0.4, -(D + YARD.dollBack) / 2);
      const pitch = rad(76), fov = 34;
      return { pos: fromAngles(look, 0, pitch, frameDist(((D + YARD.dollBack) / 2 + 1.8) * Math.sin(pitch) + 1, W / 2 + 1.4, fov, aspect)), look, fov };
    }
    case "orbit": {
      // an ellipse just inside the walls, above head height; it cranes up over the tree's crown
      const a = clock * 0.00022;
      const cx = (y.xL + y.xR) / 2, cz = (y.zFront + y.zBack) / 2;
      const hx = (y.xR - y.xL) / 2 - 0.9, hz = (y.zFront - y.zBack) / 2 - 0.9;
      const pos = new THREE.Vector3(cx + Math.sin(a) * hx, Math.min(y.wallH - 2.5, 6.2), cz + Math.cos(a) * hz);
      const dt = Math.hypot(pos.x - y.tree.x, pos.z - y.tree.z);
      const u = 1 - Math.min(1, Math.max(0, (dt - y.tree.canopyR) / 3));
      pos.y += u * u * (3 - 2 * u) * (y.tree.top + 1.2 - pos.y);
      return { pos, look: new THREE.Vector3(W / 2, 0.8, -D / 2 - 1), fov: 46 };
    }
  }
}

/** Close shot on the Watcher's head and shoulders from the field side (zoom = dolly in). */
function watcherCloseUp(g: Geo): Pose {
  // frame the figure's upper part (the old lantern figure is 3.6 tall; the doll ~3.8), from the side away from the
  // tree so the crown frames her
  const k = g.wh / 3.6;
  // the doll (wlook 0.7) is framed on her face and shoulders: a touch higher than the old figure's centre
  const look = new THREE.Vector3(g.wx, g.wy + Math.max(g.wlook, 0.8) * g.wh, g.wz);
  const sx = -g.yard.tree.side;
  return { pos: new THREE.Vector3(g.wx + sx * 2.4 * k, g.wy + 3.0 * k, g.wz + 9.5 * k), look, fov: 38 };
}

/**
 * The frozen-faces reverse shot: low, from behind the doll on the side away from the tree, looking down the field at
 * the crowd; u = 0..1 dollies it sideways towards the doll (her back slides into the foreground).
 */
function frozenPose(g: Geo, u: number, packZ: number): Pose {
  const s = -g.yard.tree.side;
  const e = u * u * (3 - 2 * u);
  const x = g.wx + s * (2.9 - 0.9 * e);
  const pos = new THREE.Vector3(x, g.wy + 2.1, g.wz - 1.7);
  const look = new THREE.Vector3(g.W / 2 + s * (0.4 - 1.0 * e), 0.9, packZ);
  return { pos, look, fov: 30 };
}

/**
 * The first pose in which the doll doesn't cover the targets (world x, z ground points, in field cells), else the
 * first one: her screen box (a bit wider than her figure) is tested against each target's head and feet, when she is
 * nearer the camera than the target. Close shots near the line would otherwise put her back in front of the players.
 */
const scratchCam = new THREE.PerspectiveCamera();
const scratchV = new THREE.Vector3();
function pickClear(poses: Pose[], g: Geo, targets: [number, number][]): Pose {
  const clear = (p: Pose) => {
    const c = scratchCam;
    c.fov = p.fov; c.aspect = g.aspect; c.near = 0.1; c.far = 200; c.updateProjectionMatrix();
    c.position.copy(p.pos); c.lookAt(p.look); c.updateMatrixWorld();
    const pr = (x: number, y: number, z: number) => { scratchV.set(x, y, z).project(c); return [scratchV.x, scratchV.y, scratchV.z]; };
    const dd = p.pos.distanceTo(scratchV.set(g.wx, g.wy + g.wh / 2, g.wz));
    const box = [-1.0, 1.0].flatMap((dx) => [0, g.wh].map((dy) => pr(g.wx + dx, g.wy + dy, g.wz)));
    const x0 = Math.min(...box.map((b) => b[0])), x1 = Math.max(...box.map((b) => b[0]));
    const y0 = Math.min(...box.map((b) => b[1])), y1 = Math.max(...box.map((b) => b[1]));
    return targets.every(([tx, ty]) => {
      const wx = tx, wz = -ty;
      if (p.pos.distanceTo(scratchV.set(wx, 0.8, wz)) < dd) return true;
      return [0.1, 1.5].every((h) => { const q = pr(wx, h, wz); return q[0] < x0 || q[0] > x1 || q[1] < y0 || q[1] > y1; });
    });
  };
  return poses.find(clear) ?? poses[0];
}

/** Close shot on a cell from the given azimuth (0 = from the south, behind the players; 180 = from the north, their faces). */
function cellCloseUp(x: number, y: number, az = 35, lookY = 0.8): Pose {
  const look = new THREE.Vector3(x + 0.5, lookY, -(y + 0.5));
  return { pos: fromAngles(look, rad(az), rad(30), 13), look, fov: 35 };
}

/* ---------- view selection ---------- */

/** World facing vectors on the ground plane (x, z): n = -Z (towards the Watcher), e = +X. */
const DIR_XZ: Record<Dir8, [number, number]> = (() => {
  const r = Math.SQRT1_2;
  return { n: [0, -1], ne: [r, -r], e: [1, 0], se: [r, r], s: [0, 1], sw: [-r, r], w: [-1, 0], nw: [-r, -r] };
})();
/** Sprite views by the angle from "facing the camera" towards "facing screen right", in 45 degree sectors. */
const VIEW8: Dir8[] = ["s", "se", "e", "ne", "n", "nw", "w", "sw"];

/**
 * The view of a player that a camera sees. `tag` carries the player's world facing as its suffix (8-way, or a legacy
 * back/front/right/left). With v = direction from the camera to the player and sr = the camera's screen-right on the
 * ground plane, the angle between the facing and the direction back to the camera (-v), signed towards sr, is
 * quantised to 45 degrees: 0 = s (faces the camera), 90 = e (faces screen right), 180 = n (back to the camera).
 * The sheet lookup falls back to the 4-view tags when a sheet has no diagonal (pickTag).
 * Fall/body tags are not views: they are mirrored (reverseTag) when the camera is north of the player.
 */
export function viewTag(kind: string, tag: string, px: number, pz: number, cx: number, cz: number): string {
  if (kind === "fall") return cz < pz ? reverseTag(tag) : tag;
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

/* ---------- scene ---------- */

/**
 * A sprite drawn in the full-resolution screen pass: its frame is drawn into a cw x ch canvas (frames sit bottom-centred),
 * and the canvas is shown as a quad of cw*s x ch*s screen px, s its true perspective scale (screen px per sprite px at
 * its own depth), sampled sharp-bilinear (see screenSpriteMaterial).
 * The soft contact shadow stays in the low-res 3D scene.
 */
interface Billboard {
  quad: THREE.Mesh; shadow: THREE.Mesh; cv: HTMLCanvasElement; ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture; mat: THREE.ShaderMaterial;
  key: string; cw: number; ch: number;
  /** the sheet tag drawn last (after the 8-way / 4-view fallback) */
  tag: string;
  /** world foot point of the last placement, and whether it was drawn */
  wx: number; wz: number; shown: boolean;
}

/** A hidden gun port high on a yard wall: its post (x, row), height, slot flash and tracer. */
interface Port { post: WardenPost; y: number; flash: THREE.MeshBasicMaterial; tracer: THREE.Mesh }

interface World {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  fog: THREE.FogExp2;
  post: Post;
  stage: YardStage;
  /** the full-resolution screen pass: env quad, sprites and tracers, in screen px (origin bottom-left) */
  screen: THREE.Scene;
  screenCam: THREE.OrthographicCamera;
  envQuad: THREE.Mesh;
  shared: SpriteShared;
  players: Record<string, Billboard>;
  watcher: Billboard;
  /** the song's notes by the doll's head (green, once the song has started) */
  notes: Billboard;
  /** the yard's gun ports */
  ports: Port[];
  /** muzzle flash lights (a small pool shared by the firing ports) */
  flashes: THREE.PointLight[];
  geo: Geo;
  /** canvas size in px (internal size times f) and the internal upscale factor */
  px: { w: number; h: number; f: number };
  dispose(): void;
}

function makeBillboard(cw: number, ch: number, blob: THREE.Texture, shared: SpriteShared): Billboard {
  const cv = document.createElement("canvas");
  cv.width = cw; cv.height = ch;
  const ctx = cv.getContext("2d")!;
  ctx.imageSmoothingEnabled = false;
  const tex = new THREE.CanvasTexture(cv);
  // linear + mips for the sharp-bilinear shader (magnified) and trilinear (minified); premultiplied so edge blends stay clean
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.premultiplyAlpha = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = screenSpriteMaterial(tex, cw, ch, shared);
  const g = new THREE.PlaneGeometry(1, 1);
  g.translate(0.5, 0.5, 0); // origin at the bottom-left
  const quad = new THREE.Mesh(g, mat);
  quad.frustumCulled = false;
  quad.visible = false;
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ map: blob, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }),
  );
  shadow.rotation.x = -Math.PI / 2;
  return { quad, shadow, cv, ctx, tex, mat, key: "", cw, ch, tag: "", wx: 0, wz: 0, shown: false };
}

/** Tracer: a screen-space bar from the muzzle to the target, f px thick. */
function makeTracer(mat: THREE.Material): THREE.Mesh {
  const g = new THREE.PlaneGeometry(1, 1);
  g.translate(0.5, 0, 0);
  const m = new THREE.Mesh(g, mat);
  m.frustumCulled = false;
  m.visible = false;
  m.renderOrder = 1e6;
  return m;
}

function buildWorld(canvas: HTMLCanvasElement, ep: Episode, wsize: { w: number; h: number; u: number; look: number }, cg: CharGeom): World {
  const W = ep.field.width, H = ep.field.height;
  const beyond = ep.field.finish === "edge" ? 1 : 0;
  const wx = ep.watcher ? ep.watcher[0] + 0.5 : W / 2;
  // the doll stands on a low plinth north of the finish, by the tree
  const wz = -(H + beyond) - YARD.dollBack;
  const wy = YARD.plinth;
  const mood = MOOD;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = mood.green.exposure;
  renderer.info.autoReset = false;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(mood.green.bg);
  const fog = new THREE.FogExp2(mood.green.fog, mood.green.density);
  scene.fog = fog;
  const camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.1, 200);

  const stage = buildYard(scene, { W, H, beyond, line: ep.field.lineAfterRow, wx, wz, platTop: wy });
  const blob = blobTexture([74, 58, 42]);
  const post = makePost(renderer, scene, camera);

  // the screen pass: the upscaled env, then the sprites back to front, then the tracers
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

  // players and the Watcher
  const players: Record<string, Billboard> = {};
  for (const id of ep.playerIds) {
    // player canvas: fits the falls and the standing frames; smaller frames (chibis) sit bottom-centred
    const b = makeBillboard(Math.max(cg.w, cg.fallW), Math.max(cg.h, cg.fallH), blob, shared);
    b.shadow.visible = false;
    scene.add(b.shadow);
    screen.add(b.quad);
    players[id] = b;
  }
  const watcher = makeBillboard(wsize.w, wsize.h, blob, shared);
  watcher.shadow.position.set(wx, wy + 0.01, wz + 0.05);
  watcher.shadow.scale.set(1.9, 0.9, 1);
  scene.add(watcher.shadow);
  screen.add(watcher.quad);
  const notes = makeBillboard(12, 12, blob, shared);
  screen.add(notes.quad);

  // the gun ports in the side walls, each with a tracer; two muzzle-flash lights shared between them
  const tracerMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.93, 0.62), toneMapped: false, transparent: true, depthTest: false, depthWrite: false });
  const ports: Port[] = stage.ports.map((p) => {
    const tracer = makeTracer(tracerMat);
    screen.add(tracer);
    return { post: { x: p.x, y: -p.z, side: p.side < 0 ? -1 : 1, variant: "" }, y: p.y, flash: p.flash, tracer };
  });
  const flashes = [0, 1].map(() => {
    const l = new THREE.PointLight(0xffb45a, 0, 5, 2);
    scene.add(l);
    return l;
  });

  return {
    renderer, scene, camera, fog, post, stage, screen, screenCam, envQuad, shared, players, watcher, notes, ports, flashes,
    geo: {
      wy, W, H, beyond, wx, wz, aspect: 16 / 9,
      yard: { ...stage.bounds, wallH: stage.wallH, tree: stage.tree }, wh: (wsize.h - 2) * wsize.u, wu: wsize.u, wlook: wsize.look },
    px: { w: 1, h: 1, f: 1 },
    dispose() {
      stage.dispose();
      blob.dispose();
      tracerMat.dispose();
      envMat.dispose(); eg.dispose();
      for (const pt of ports) pt.tracer.geometry.dispose();
      for (const b of [...Object.values(players), watcher, notes]) { b.tex.dispose(); b.mat.dispose(); b.quad.geometry.dispose(); b.shadow.geometry.dispose(); }
      post.dispose();
      renderer.dispose();
    },
  };
}

/**
 * The doll's eyes glow on red: her (blue) iris pixels in the head rows turn hot red with a white core, and a soft red
 * halo is added around them. Drawn into the billboard canvas over the frame at (ox, oy).
 */
function glowEyes(ctx: CanvasRenderingContext2D, ox: number, oy: number, w: number, k: number) {
  const rows = 48;
  const img = ctx.getImageData(ox, oy, w, rows);
  const d = img.data;
  const hot: [number, number][] = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    const r = d[o], g = d[o + 1], b = d[o + 2], a = d[o + 3];
    if (a < 200 || b < 110 || b < r + 40) continue;
    const light = g > 160;
    d[o] = Math.round(r + ((light ? 255 : 255) - r) * k);
    d[o + 1] = Math.round(g + ((light ? 236 : 46) - g) * k);
    d[o + 2] = Math.round(b + ((light ? 214 : 34) - b) * k);
    hot.push([x, y]);
  }
  ctx.putImageData(img, ox, oy);
  if (!hot.length) return;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (const [x, y] of hot) {
    const gr = ctx.createRadialGradient(ox + x + 0.5, oy + y + 0.5, 0, ox + x + 0.5, oy + y + 0.5, 3.5);
    gr.addColorStop(0, `rgba(255,60,30,${0.16 * k})`);
    gr.addColorStop(1, "rgba(255,40,20,0)");
    ctx.fillStyle = gr;
    ctx.fillRect(ox + x - 3, oy + y - 3, 7, 7);
  }
  ctx.restore();
}

/* ---------- number labels: keep them readable when players bunch up ---------- */

interface LabelCand { id: string; x: number; y: number; hurt: boolean }
const LBL_W = 28, LBL_H = 15;
const LBL_TRY: [number, number][] = [[0, 0], [0, -LBL_H], [-LBL_W + 4, -7], [LBL_W - 4, -7], [0, -2 * LBL_H]];

/** Greedy placement, front-most (lowest on screen) first; a label that can't find a free slot is hidden. */
export function placeLabels(cands: LabelCand[]): Map<string, { x: number; y: number }> {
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

/* ---------- the component ---------- */

export function StageReplay({ ep, live = false }: { ep: Episode; /** run still in progress: follow turns as they resolve */ live?: boolean }) {
  const [speechMode, setSpeechMode] = useState<SpeechMode>("all");
  const [camera, setCamera] = useState<CamMode>("auto");
  const [figureParam, setFigureParam] = useState<WatcherFigure>("dolly");
  const [pace, setPace] = useState(1);
  const sheets = useSheets();
  // the doll's sung song: the manifest of clips, one Web Audio player, and the chunk sung on each turn
  const { manifest, player, sfx, songs, songIns, unlock: unlockAudio, toggle: toggleAudio, audible, blocked, muted, hasSong } = useSongAudio(ep);
  const speechRef = useRef<SpeechMode>("all");
  useEffect(() => { speechRef.current = speechMode; }, [speechMode]);
  const cast = useMemo(() => castMap(ep.playerIds, castIds(Object.keys(sheets ?? {}))), [ep.playerIds, sheets]);
  const usedCast = useMemo(() => [...new Set(Object.values(cast))], [cast]);
  const chars = useMemo(() => { const c = charIds(Object.keys(sheets ?? {})); return ep.playerIds.filter((id) => c.has(id)); }, [ep.playerIds, sheets]);
  const doubles = useMemo(() => charDoubles(ep.playerIds, charIds(Object.keys(sheets ?? {}))), [ep.playerIds, sheets]);
  // the Watcher sheet: ?watcher=lantern for the old figure; falls back to whichever exists
  const figure = useMemo(() => (sheets ? [figureParam, "dolly", "watcher"].find((f) => sheets[f]) ?? figureParam : figureParam), [sheets, figureParam]);
  const cg = useMemo(() => charGeom(sheets ?? {}), [sheets]);
  const maxTurn = ep.turns.length;
  const auto = camera === "auto";

  const watcherDur = useMemo(() => {
    const ws = sheets?.[figure];
    return (tag: string) => { const r = ws?.tags[tag]; return r ? ws!.frames.slice(r[0], r[1] + 1).reduce((a, f) => a + f.dur, 0) : 0; };
  }, [sheets, figure]);

  const scripts: TurnScript[] = useMemo(() => {
    if (!sheets) return [];
    const anims = animsFor(sheets, usedCast, chars);
    const facings = dirsByTurn(ep);
    const durOf = watcherDur;
    // red turns follow the cinematic beats (pixel.ts CINE) in every camera mode; the auto camera cuts on them
    const doll = { turning: durOf("turning"), gunOpen: durOf("gun_fire") ? durOf("gun_open") : 0, pace, turnBack: durOf("turn_back") };
    const corpses = corpsesByTurn(ep, anims);
    const hl = speechHighlights(ep);
    return carrySongs(ep.turns.map((t, i) => buildTurnScript(ep, t, facings[i], anims, doll, corpses[i], speechMode, hl, ep.turns[i - 1]?.light ?? t.light, songIns[i])));
  }, [ep, sheets, usedCast, chars, watcherDur, speechMode, pace, songIns]);
  const sfxByTurn = useMemo(() => scripts.map(sfxCues), [scripts]);
  const chatFeeds = useMemo(() => scripts.map((_, i) => chatFeed(scripts, i)), [scripts]);
  const shots: Shot[][] = useMemo(() => scripts.map((sc) => auto
    ? planShots(sc)
    : [{ t0: 0, t1: sc.total, view: "wide" as const, z0: 1, z1: 1, focus: "center" as const }]), [scripts, auto]);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chatRef = useRef<HTMLCanvasElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const flashRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<World | null>(null);
  const camRef = useRef<CamMode>("auto");
  const size = useRef({ w: 960, h: 540 });
  const st = useRef({ turn: 1, t: 0, playing: true, speed: 1 });
  const [ui, setUi] = useState({ turn: 1, playing: true, speed: 1 });
  const sync = () => setUi({ turn: st.current.turn, playing: st.current.playing, speed: st.current.speed });
  useEffect(() => { camRef.current = camera; }, [camera]);

  // URL knobs for screenshots: ?turn=N&t=MS&paused=1&speech=..&camera=..&view=..&pace=..
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const n = Number(q.get("turn")), t = Number(q.get("t"));
    if (n >= 1) st.current.turn = Math.min(n, Math.max(1, maxTurn));
    if (t >= 0 && q.has("t")) st.current.t = t;
    if (q.get("paused") === "1") st.current.playing = false;
    const v = q.get("view") ?? q.get("camera");
    if (v === "wide") setCamera("iso");
    else if (v && (CAM_MODES as string[]).includes(v)) setCamera(v as CamMode);
    const sm = q.get("speech");
    if (sm === "all" || sm === "highlights" || sm === "off") setSpeechMode(sm);
    setFigureParam(watcherFigure(q.get("watcher")));
    setPace(parsePace(q.get("pace")));
    // live: start on the latest resolved turn unless the URL picks one
    if (live && !(n >= 1)) st.current.turn = Math.max(1, maxTurn);
    sync();
    // once on mount: re-running on new turns would reset the knobs the viewer changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // test hook for screenshots and frame capture: window.__lasStage.seek(turn, ms) pauses at that moment
  useEffect(() => {
    const hook = {
      seek: (n: number, t: number) => {
        st.current.turn = Math.min(Math.max(1, n), Math.max(1, maxTurn));
        st.current.t = Math.max(0, t);
        st.current.playing = false;
        sync();
      },
      /** play from (turn, ms) */
      play: (n: number, t = 0) => {
        st.current.turn = Math.min(Math.max(1, n), Math.max(1, maxTurn));
        st.current.t = Math.max(0, t);
        st.current.playing = true;
        sync();
      },
      state: () => ({ ...st.current }),
      /** the song as scheduled: per turn the clip, its start / cut (turn ms), the head's sideways time and the turn length */
      songPlan: () => scripts.map((sc) => ({
        turn: sc.n, light: sc.light, total: Math.round(sc.total), file: sc.song?.file ?? null, words: sc.song?.words ?? null,
        at: sc.song?.at ?? null, dur: sc.song?.dur ?? null, cutAt: sc.song?.cutAt ?? null, final: sc.song?.final ?? false,
        lastWordAt: sc.song?.lastWordAt ?? null, sideways: sc.sideways, fromSideways: sc.fromSideways, redLead: sc.redLead,
        speech: sc.speech.map((l) => l.t0),
      })),
      /** every clip start the audio player made (turn, clip, turn ms, offset into the clip) */
      songLog: () => [...(player.current?.log ?? [])],
      songState: () => player.current?.debugState() ?? null,
      sfxLog: () => [...(sfx.current?.log ?? [])],
      sfxCues: (turn: number) => sfxByTurn[turn - 1] ?? [],
      audioState: () => player.current?.state ?? "none",
      playingClip: () => player.current?.playingKey ?? null,
      audioLevel: () => player.current?.level() ?? 0,
      speed: (x: number) => { st.current.speed = x; sync(); },
    };
    (window as unknown as { __lasStage?: typeof hook }).__lasStage = hook;
    return () => { delete (window as unknown as { __lasStage?: typeof hook }).__lasStage; };
  }, [maxTurn, scripts, sfxByTurn]);

  // build the three.js world once the sheets are in
  useEffect(() => {
    if (!sheets || !canvasRef.current) return;
    const wf = sheets[figure]?.frames[0];
    // the doll's close-up centres on her face; the lantern figure keeps its old framing
    const wsize = wf
      ? { w: wf.w, h: wf.h, u: figure === "dolly" ? DOLL_U : figure === "watcher" ? LANTERN_U : (3.6 * 0.9) / wf.h, look: figure === "dolly" ? 0.7 : 0.53 }
      : { w: 48, h: 64, u: LANTERN_U, look: 0.53 };
    const w = buildWorld(canvasRef.current, ep, wsize, cg);
    worldRef.current = w;
    // HTML overlays: number labels and speaker icons (crisp, not pixelated)
    const host = labelsRef.current!;
    host.innerHTML = "";
    for (const id of ep.playerIds) {
      const l = document.createElement("div");
      l.dataset.label = id;
      l.className = "absolute left-0 top-0 hidden font-mono text-[11px] font-bold leading-none";
      l.style.cssText += ";padding:2px 3px 1px;border-radius:3px;border:1px solid;background:rgba(22,14,28,0.78);box-shadow:0 1px 0 rgba(0,0,0,0.5);";
      l.textContent = id;
      host.appendChild(l);
      const ic = document.createElement("div");
      ic.dataset.icon = id;
      ic.className = "absolute left-0 top-0 hidden font-mono text-[12px] font-bold leading-none";
      ic.style.cssText += ";padding:2px 5px;border:2px solid #14171c;";
      host.appendChild(ic);
      // last words: the line a player is shot for, typed out over its head and cut off by the shot
      const lw = document.createElement("div");
      lw.dataset.words = id;
      lw.className = "absolute left-0 top-0 z-10 hidden text-[13px] font-semibold leading-snug";
      lw.style.cssText += ";max-width:230px;width:max-content;padding:5px 9px 6px;border-radius:10px;border:2px solid #14171c;background:#fbf8f0;color:#14171c;box-shadow:0 2px 0 rgba(0,0,0,0.45);white-space:normal;";
      lw.appendChild(document.createElement("span"));
      // the tail, pointing down at the speaker
      const tail = document.createElement("div");
      tail.style.cssText = "position:absolute;left:50%;bottom:-8px;width:12px;height:12px;margin-left:-6px;transform:rotate(45deg);border-right:2px solid;border-bottom:2px solid;border-color:inherit;background:inherit;";
      lw.appendChild(tail);
      host.appendChild(lw);
    }
    fit();
    return () => { w.dispose(); worldRef.current = null; host.innerHTML = ""; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheets, ep.dir, figure, cg]); // not `ep`: a live run hands in a new episode object on every update

  const fit = useCallback(() => {
    const w = worldRef.current, stage = stageRef.current, canvas = canvasRef.current;
    if (!stage) return;
    const total = stage.parentElement?.clientWidth ?? 1200;
    const wide = window.innerWidth >= 1024;
    const vw0 = Math.max(320, wide ? total - CHAT_W - 12 : total);
    const vh0 = Math.round(Math.min(Math.max(300, window.innerHeight - 150), vw0 * 9 / 16));
    // the canvas is a whole number of internal pixels times the upscale factor f, one canvas px per CSS px
    const f = Math.max(1, Math.round(vh0 / TARGET_H));
    const iw = Math.floor(vw0 / f), ih = Math.floor(vh0 / f);
    const vw = iw * f, vh = ih * f;
    size.current = { w: vw, h: vh };
    stage.style.width = `${vw}px`;
    stage.style.height = `${vh}px`;
    const chat = chatRef.current;
    if (chat) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      chat.style.width = `${wide ? CHAT_W : vw0}px`;
      chat.style.height = `${wide ? vh : 260}px`;
      chat.width = Math.round((wide ? CHAT_W : vw0) * dpr);
      chat.height = Math.round((wide ? vh : 260) * dpr);
    }
    if (w && canvas) {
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
      w.geo.aspect = vw / vh;
    }
  }, []);
  useEffect(() => {
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [fit, sheets]);

  const go = useCallback((n: number, play?: boolean) => {
    st.current.turn = Math.min(Math.max(1, n), Math.max(1, maxTurn));
    st.current.t = 0;
    if (play !== undefined) st.current.playing = play;
    sync();
  }, [maxTurn]);

  // Live: when a new turn resolves and the viewer had finished the latest one, play the new turn.
  // (If it is still playing, the loop below runs on into the new turn by itself.)
  const prevMax = useRef(maxTurn);
  useEffect(() => {
    const prev = prevMax.current;
    prevMax.current = maxTurn;
    if (!live || maxTurn <= prev) return;
    const s = st.current;
    if (prev === 0 || (s.turn === prev && !s.playing)) {
      s.turn = prev + 1;
      s.t = 0;
      s.playing = true;
      sync();
    }
  }, [live, maxTurn]);

  // draw + advance loop
  useEffect(() => {
    if (!sheets) return;
    let raf = 0, last = performance.now();
    const tmp = new THREE.Vector3();
    const perf = new URLSearchParams(window.location.search).get("perf") === "1";
    const pf = { n: 0, cpu: 0, gap: 0, t0: performance.now() };
    let first = true;
    let redK = 0;
    let follow = 0; // depth offset of the wide shot, eased towards the pack
    // camera memory: fixed cameras ease into a new mode; auto cuts are hard
    const cm = { mode: "" as CamMode | "", t0: -1e9, from: null as Pose | null, cur: null as Pose | null };
    const cG = new THREE.Color(), cR = new THREE.Color();
    const eyes = new LookHold();
    const has = (n: string) => Boolean(sheets[n]);
    /**
     * Draws the tag's current frame bottom-centred into the billboard's canvas (the 8-way tag, else its 4-view and base
     * fallbacks, else `fallback`). Returns the frame.
     */
    const frame = (b: Billboard, sheet: Sheet, tag: string, fallback: string, elapsed: number, loop: boolean, number: string | null, mirror = false, glow = 0): Frame | null => {
      const name = pickTag(sheet.tags, tag) ?? pickTag(sheet.tags, fallback);
      if (!name) return null;
      const range = sheet.tags[name];
      b.tag = name;
      const fr = sheet.frames.slice(range[0], range[1] + 1);
      const idx = frameAt(fr.map((x) => x.dur), elapsed, loop);
      const f = fr[idx];
      const num = number && f.w === 32 && showsBack(name) ? number : "";
      const key = `${sheet.img.src}:${range[0] + idx}:${num}:${mirror ? 1 : 0}:${glow}`;
      if (key !== b.key) {
        b.key = key;
        b.ctx.clearRect(0, 0, b.cv.width, b.cv.height);
        const dw = f.w, dh = f.h;
        const ox = Math.round((b.cv.width - dw) / 2), oy = b.cv.height - dh;
        if (mirror) {
          b.ctx.save();
          b.ctx.translate(b.cv.width, 0);
          b.ctx.scale(-1, 1);
        }
        b.ctx.drawImage(sheet.img, f.x, f.y, f.w, f.h, ox, oy, dw, dh);
        if (mirror) b.ctx.restore();
        if (num) drawNumber(b.ctx, num, ox + 16, oy + 23);
        if (glow > 0) glowEyes(b.ctx, ox, oy, dw, glow);
        b.tex.needsUpdate = true;
      }
      return f;
    };
    const draw = (now: number, dt: number) => {
      const w = worldRef.current, canvas = canvasRef.current;
      if (!w || !canvas) return;
      const s = st.current;
      const script = scripts[s.turn - 1];
      const turn = ep.turns[s.turn - 1];
      const light = turn?.light ?? "green";
      const prevLight = ep.turns[s.turn - 2]?.light ?? light;
      const t = s.t;
      const g = w.geo;
      const cam = w.camera;
      w.renderer.info.reset();

      // ----- the shots: victims in firing order, and the gun port nearest each one
      const victims = script ? victimsOf(script) : [];
      // the ports on walls the camera hasn't cut away (all of them if every port wall is cut)
      const ys = w.stage;
      const livePorts = w.ports.filter((p) => !ys.wallCut(p.post.side));
      const firePorts = livePorts.length ? livePorts : w.ports;
      const shooters = firePorts.map((x) => x.post);
      const assign = assignShots(shooters, victims);

      // ----- camera
      const mode = camRef.current;
      let pose: Pose;
      // the wide shot drifts along the field with the pack (mean row of the players still standing)
      const rows = turn ? turn.start.filter((p) => p.status === "on_field").map((p) => p.pos[1]) : [];
      const D = g.H + g.beyond;
      const packZ = rows.length ? -(rows.reduce((a, b) => a + b, 0) / rows.length + 0.5) : -D * 0.5;
      const want = Math.max(-D * 0.25, Math.min(D * 0.15, (packZ + D * 0.45) * 0.6));
      follow = first ? want : follow + (want - follow) * (1 - Math.exp(-dt / 900));
      const wide = (p: Pose): Pose => ({ pos: p.pos.clone().setZ(p.pos.z + follow), look: p.look.clone().setZ(p.look.z + follow), fov: p.fov });
      const dolly = (p: Pose, z: number): Pose => ({ ...p, pos: p.look.clone().add(p.pos.clone().sub(p.look).divideScalar(z)) });
      let beat = "";
      if (mode === "auto") {
        const c = shotAt(shots[s.turn - 1] ?? [], t);
        const sh = c?.shot;
        const z = c?.zoom ?? 1;
        const u = sh ? Math.min(1, Math.max(0, (t - sh.t0) / Math.max(1, sh.t1 - sh.t0))) : 0;
        beat = sh?.beat ?? "";
        if (beat === "frozen") pose = dolly(frozenPose(g, u, packZ), z);
        else if (sh?.view === "reverse") pose = dolly(presetPose("watcher", g, now), z);
        else if (sh && sh.focus === "watcher") pose = dolly(watcherCloseUp(g), z);
        else if (sh && Array.isArray(sh.focus) && (beat === "kill" || beat === "group")) {
          // the victims from the north, facing them, with the port(s) shooting them in frame: look from the side
          // opposite the firing wall so that wall faces the camera (a port on the camera's own side is left out)
          const ids = new Set(sh.ids ?? []);
          const mine = victims.filter((v) => ids.has(v.id));
          const pts: [number, number][] = mine.length ? mine.map((v) => [v.x + 0.5, v.y + 0.5]) : [[sh.focus[0] + 0.5, sh.focus[1] + 0.5]];
          const firing = [...assign.entries()].filter(([, vs]) => vs.some((v) => ids.has(v.id))).map(([i]) => shooters[i]);
          const east = firing.length > 0 && firing.filter((p) => p.side === 1).length >= firing.length / 2;
          const sg = east ? 1 : -1;
          // the first framing whose sightline clears the doll (victims near the line would hide behind her back)
          const frame1 = (az: number) => {
            const camSide = Math.sign(Math.sin(rad(az)));
            const shown = firing.filter((p) => p.side === -camSide);
            const all = [...pts, ...shown.map((p) => [p.x, p.y] as [number, number])];
            const xs = all.map((p) => p[0]), yy = all.map((p) => p[1]);
            const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...yy) + Math.max(...yy)) / 2;
            const ext = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...yy) - Math.min(...yy)) / 2 + 1.3;
            const p0 = cellCloseUp(cx - 0.5, cy - 0.5, az, shown.length ? 2.0 : 0.8);
            const fit = (13 * Math.tan(rad(p0.fov) / 2)) / ext; // largest zoom that still shows `ext` around the centre
            return dolly(p0, Math.max(0.85, Math.min(z, fit)));
          };
          pose = pickClear([180 + 32 * sg, 180 + 62 * sg, 180 - 32 * sg, 180 - 62 * sg, 90 + 30 * sg, 32 * sg].map(frame1), g, pts);
        } else if (sh && Array.isArray(sh.focus) && beat === "react") {
          // the living nearest the victims, from the north: their scared faces
          const sd = -g.yard.tree.side;
          pose = pickClear([180 + 24 * sd, 180 + 60 * sd, 180 - 40 * sd, 90 + 45 * sd, 270 - 45 * sd].map((az) => dolly(cellCloseUp(sh.focus[0] as number, sh.focus[1] as number, az, 0.95), z)), g, [[sh.focus[0] + 0.5, sh.focus[1] + 0.5]]);
        } else if (sh && Array.isArray(sh.focus)) pose = dolly(cellCloseUp(sh.focus[0], sh.focus[1]), z);
        else pose = dolly(wide(presetPose("behind", g, now)), z);
      } else {
        pose = mode === "behind" ? wide(presetPose(mode, g, now)) : presetPose(mode, g, now);
      }
      const host1 = stageRef.current;
      if (host1 && host1.dataset.beat !== beat) host1.dataset.beat = beat; // for tests and screenshots
      const plan = `${s.turn}:${script?.total ?? 0}:${(shots[s.turn - 1] ?? []).map((x) => `${x.beat}@${Math.round(x.t0)}`).join(",")};kills=${(script?.shots ?? []).map((k) => `${k.id}@${Math.round(k.at)}`).join(",")}`;
      if (host1 && host1.dataset.plan !== plan) host1.dataset.plan = plan;
      if (mode !== cm.mode) {
        cm.from = mode === "auto" || !cm.cur ? null : { pos: cm.cur.pos.clone(), look: cm.cur.look.clone(), fov: cm.cur.fov };
        cm.t0 = now;
        cm.mode = mode;
      }
      if (cm.from) {
        const u = Math.min(1, (now - cm.t0) / 900);
        const e = u * u * (3 - 2 * u);
        pose = { pos: cm.from.pos.clone().lerp(pose.pos, e), look: cm.from.look.clone().lerp(pose.look, e), fov: cm.from.fov + (pose.fov - cm.from.fov) * e };
        if (u >= 1) cm.from = null;
      }
      cm.cur = { pos: pose.pos.clone(), look: pose.look.clone(), fov: pose.fov };
      // (no hand-held sway: a drifting camera made every still sprite step a pixel at a time)
      pose.pos.y = Math.max(0.5, pose.pos.y);
      cam.position.copy(pose.pos);
      cam.fov = pose.fov;
      cam.updateProjectionMatrix();
      cam.lookAt(pose.look);
      cam.updateMatrixWorld();
      w.stage.view?.(cam);

      // ----- mood: eased towards the turn's light
      // a cut verse keeps the green mood while she still sings; the red falls when the song stops
      const red = light === "red" && t >= (script?.redLead ?? 0);
      redK = first ? (red ? 1 : 0) : redK + ((red ? 1 : 0) - redK) * (1 - Math.exp(-dt / 220));
      first = false;
      const mix = (a: number, b: number) => a + (b - a) * redK;
      const G = MOOD.green, Rd = MOOD.red;
      (w.scene.background as THREE.Color).copy(cG.set(G.bg)).lerp(cR.set(Rd.bg), redK);
      w.fog.color.copy(cG.set(G.fog)).lerp(cR.set(Rd.fog), redK);
      w.fog.density = mix(G.density, Rd.density);
      w.renderer.toneMappingExposure = mix(G.exposure, Rd.exposure);
      const gu = w.post.grade.uniforms;
      gu.sat.value = mix(G.sat, Rd.sat);
      gu.vig.value = mix(G.vig, Rd.vig);
      gu.alarm.value = redK * Rd.alarm;
      (gu.toneLo.value as THREE.Vector3).set(mix(G.toneLo[0], Rd.toneLo[0]), mix(G.toneLo[1], Rd.toneLo[1]), mix(G.toneLo[2], Rd.toneLo[2]));
      (gu.toneHi.value as THREE.Vector3).set(mix(G.toneHi[0], Rd.toneHi[0]), mix(G.toneHi[1], Rd.toneHi[1]), mix(G.toneHi[2], Rd.toneHi[2]));
      w.post.bloom.strength = mix(G.bloom[0], Rd.bloom[0]);
      w.post.bloom.threshold = mix(G.bloom[1], Rd.bloom[1]);
      gu.time.value = now;
      const shotNow = Boolean(script?.shots.some((k) => t >= k.at && t < k.at + 140));
      gu.flash.value = shotNow ? Rd.shotFlash : 0;
      w.stage.update(redK, red, now);
      const tint = [0, 1, 2].map((i) => mix(G.tint[i], Rd.tint[i]));
      const rimC = [0, 1, 2].map((i) => mix(G.rim[i], Rd.rim[i]));
      const rimAmt = mix(G.rimAmt, Rd.rimAmt);
      const shade = (b: Billboard, hurt = 0) => {
        const u = b.mat.uniforms;
        (u.tint.value as THREE.Color).setRGB(tint[0], tint[1], tint[2]);
        (u.rimColor.value as THREE.Color).setRGB(rimC[0], rimC[1], rimC[2]);
        u.rimAmt.value = rimAmt;
        (u.hurt.value as THREE.Color).setRGB(hurt * 0.45, hurt * 0.04, hurt * 0.04);
      };

      // ----- screen-space sprites: true perspective scale s per sprite, placed at the projected (pixel-snapped) foot point
      const SW = w.px.w, SH = w.px.h, F = w.px.f;
      const tanH = Math.tan(rad(cam.fov) / 2);
      const depthOf = (x: number, y: number, z: number) => -tmp.set(x, y, z).applyMatrix4(cam.matrixWorldInverse).z;
      const ppu = (d: number) => SH / (2 * d * tanH); // screen px per world unit on a camera-facing card at view depth d
      const fogD = w.fog.density;
      /**
       * Places a sprite whose art is `wu` world units per sprite px at the world foot point (x, y, z). Its scale is the
       * card scale at its own depth, unrounded; only the foot point snaps to whole screen px (no wobble).
       */
      const place = (b: Billboard, x: number, y: number, z: number, wu: number, below: number) => {
        b.wx = x; b.wz = z;
        const d = depthOf(x, y, z);
        b.shown = false;
        b.quad.visible = false;
        if (d <= cam.near + 0.05) return null;
        const k = ppu(d) * wu;
        tmp.set(x, y, z).project(cam);
        const sx = Math.round((tmp.x * 0.5 + 0.5) * SW), sy = Math.round((-tmp.y * 0.5 + 0.5) * SH); // y down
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
        u.fogAmt.value = 1 - Math.exp(-fogD * fogD * d * d);
        u.scale.value = k;
        b.quad.visible = true;
        b.shown = true;
        return { sx, sy, d, k };
      };

      // ----- players
      const labels = labelsRef.current!;
      const proj = (x: number, y: number, z: number) => {
        tmp.set(x, y, z).project(cam);
        return { x: (tmp.x * 0.5 + 0.5) * size.current.w, y: (-tmp.y * 0.5 + 0.5) * size.current.h, vis: tmp.z < 1 };
      };
      const heads: Record<string, { x: number; y: number; vis: boolean }> = {};
      const feet: Record<string, { x: number; y: number; k: number; chest: number }> = {};
      const cands: LabelCand[] = [];
      const seen = new Set<string>();
      interface Pl { id: string; b: Billboard; x: number; z: number; big: boolean; alpha: number; dead: boolean; hurt: boolean; hurtFlash: number; /** sprite rows below the soles */ below: number }
      const pls: Pl[] = [];
      // the camera's screen-right on the ground, for the flinch shake
      const rx = cam.matrixWorld.elements[0], rz = cam.matrixWorld.elements[2];
      if (script) {
        for (const [id, segs] of Object.entries(script.actors)) {
          const b = w.players[id];
          const p = poseAt(segs, t);
          if (!b || !p || p.seg.kind === "none") continue;
          // a wounded player's `hit` falls back to the plain standing pose on sheets without it
          const ps = playerSeg(has, cast, id, p.seg, doubles, (n) => sheets[n]?.tags);
          const sheetName = ps.sheet;
          const sheet = sheets[sheetName];
          if (!sheet) continue;
          const big = isCharSheet(sheetName);
          let ox = 0, oz = 0;
          if (p.seg.lunge) {
            const k = Math.sin(Math.PI * p.u) * 0.25;
            ox = p.seg.lunge[0] * k;
            oz = -p.seg.lunge[1] * k;
          }
          // a living player next to a victim flinches at the shot: a quick 1-2 sprite px shake that dies out
          const fl = script.flinch.find((f) => t >= f.at && t < f.at + 320 && f.id === id);
          if (fl && p.seg.kind !== "fall") {
            const e = t - fl.at;
            const amp = Math.sin(e / 16) * (1 - e / 320) * 1.6 * (isCharSheet(sheetName) ? CHAR_U : CHIBI_U);
            ox += rx * amp; oz += rz * amp;
          }
          const x = p.x + 0.5 + ox, z = -(p.y + 0.5) + oz;
          const tag = viewTag(ps.kind, ps.tag, x, z, cam.position.x, cam.position.z);
          // standing (idle on green, frozen on red) is one still frame: a player moves only when the log says it moved;
          // a wounded player's hunch (`last`: the hit's held last frame) is still too
          const still = ps.kind === "idle_frozen";
          const held = !ps.alt && p.seg.last === true;
          const fr = frame(b, sheet, tag, ps.tag, still ? 0 : held ? 1e9 : p.elapsed, still || held ? false : p.seg.loop, id);
          if (!fr) continue;
          const alpha = Math.max(0, Math.min(1, p.alpha));
          if (alpha <= 0.02) continue;
          const hurtAt = script.wounded.find((wd) => wd.id === id)?.at;
          const hurt = hurtAt !== undefined && t >= hurtAt;
          // hit flash: a wound blinks; a victim flashes as the shot lands and the fall begins
          const killAt = script.shots.find((k) => k.id === id)?.at;
          const hurtFlash = hurtAt !== undefined && t >= hurtAt && t < hurtAt + 500 ? (Math.floor((t - hurtAt) / 80) % 2 ? 1 : 0.2)
            : killAt !== undefined && t >= killAt && t < killAt + 360 ? (t - killAt < 90 ? 0.75 : Math.floor((t - killAt) / 90) % 2 ? 0.6 : 0.2) : 0;
          // frames sit bottom-centred in the canvas, so the rows under the soles are the frame's own
          const below = Math.max(0, fr.h - (big ? cg.feetY : CHIBI_FEET));
          pls.push({ id, b, x, z, big, alpha, dead: p.seg.kind === "fall", hurt, hurtFlash, below });
        }
      }
      for (const q of pls) {
        const { id, b, x, z, big, alpha, dead } = q;
        const at = place(b, x, 0, z, big ? CHAR_U : CHIBI_U, q.below);
        b.mat.uniforms.opacity.value = alpha;
        shade(b, q.hurtFlash);
        b.shadow.visible = true;
        b.shadow.position.set(x + 0.04, 0.02, z + 0.02);
        const sk = big ? 1.2 : 1;
        b.shadow.scale.set((dead ? 1.35 : 0.85) * sk, (dead ? 0.8 : 0.5) * sk, 1);
        (b.shadow.material as THREE.MeshBasicMaterial).opacity = alpha;
        seen.add(id);
        if (!at) continue;
        const k = at.k;
        feet[id] = { x: at.sx, y: at.sy, k, chest: big ? Math.round(cg.figH * 0.44) : 15 };
        // head anchor: just above the hair (soles to top of head = figH), or low over a body on the ground
        const hp = { x: at.sx, y: at.sy - (dead ? 18 : big ? cg.figH + 1 : CHIBI_HEAD) * k - 2, vis: b.shown };
        heads[id] = hp;
        if (!dead && alpha > 0.5 && hp.vis) cands.push({ id, x: hp.x, y: hp.y - 3, hurt: q.hurt });
      }
      for (const id of ep.playerIds) {
        if (seen.has(id)) continue;
        const b = w.players[id];
        b.quad.visible = false; b.shown = false; b.shadow.visible = false;
      }
      const placed = placeLabels(cands);
      // the views drawn (id:tag), for tests and screenshots
      const host0 = stageRef.current;
      const views = pls.map((q) => `${q.id}:${q.b.tag}`).join(" ");
      if (host0 && host0.dataset.views !== views) host0.dataset.views = views;
      const hurtOf = new Map(cands.map((c) => [c.id, c.hurt]));
      for (const id of ep.playerIds) {
        const el = labels.querySelector<HTMLElement>(`[data-label="${id}"]`);
        if (!el) continue;
        const at = placed.get(id);
        if (!at) { el.style.display = "none"; continue; }
        el.style.display = "block";
        el.style.color = hurtOf.get(id) ? "#ff8a80" : "#f6efe0";
        el.style.borderColor = hurtOf.get(id) ? "#c8382e" : "rgba(212,162,69,0.65)";
        el.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) translate(-50%, -100%)`;
      }
      // speaker icons, above the (placed) label
      for (const id of ep.playerIds) {
        const ic = labels.querySelector<HTMLElement>(`[data-icon="${id}"]`);
        if (!ic) continue;
        const l = (script?.speech ?? []).find((x) => x.id === id && t >= x.t0 && t < x.t0 + 1800);
        const hp = heads[id];
        const at = placed.get(id) ?? (hp?.vis ? { x: hp.x, y: hp.y } : null);
        if (l && at && !(script?.lastWords ?? []).some((x) => x.id === id && t >= x.at)) {
          const bob = Math.floor(t / 250) % 2;
          ic.style.display = "block";
          ic.style.background = l.type === "shout" ? "#e03b2f" : l.type === "whisper" ? "#b9bccb" : "#f7f5ee";
          ic.style.color = l.type === "shout" ? "#fff3b0" : "#14171c";
          ic.textContent = l.type === "shout" ? "!" : l.type === "whisper" ? "." : "...";
          ic.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y - LBL_H - 3 - bob * 2)}px) translate(-50%, -100%)`;
        } else ic.style.display = "none";
      }

      // last words over the victims' heads: typed out from `at`, cut mid-line by the shot, then gone
      for (const id of ep.playerIds) {
        const el = labels.querySelector<HTMLElement>(`[data-words="${id}"]`);
        if (!el) continue;
        const lw = (script?.lastWords ?? []).find((x) => x.id === id);
        const hp = heads[id];
        const end = lw ? lw.cut + LAST_WORDS_HOLD_MS + LAST_WORDS_FADE_MS : 0;
        if (!lw || t < lw.at || t >= end || !hp?.vis) { el.style.display = "none"; continue; }
        const said = Math.min(lw.text.length, Math.floor((Math.min(t, lw.cut) - lw.at) / LAST_WORDS_CHAR_MS) + 1);
        const cutOff = t >= lw.cut && said < lw.text.length;
        const text = (lw.type === "shout" ? lw.text.toUpperCase() : lw.text).slice(0, said) + (cutOff ? "\u2014" : "");
        const span = el.firstElementChild as HTMLElement;
        if (span.textContent !== text) span.textContent = text;
        const shot = t >= lw.cut;
        el.style.display = "block";
        el.style.borderColor = shot ? "#c8382e" : lw.type === "shout" ? "#e03b2f" : "#14171c";
        el.style.background = shot ? "#ffe9e6" : "#fbf8f0";
        el.style.opacity = String(t < lw.cut + LAST_WORDS_HOLD_MS ? 1 : Math.max(0, 1 - (t - lw.cut - LAST_WORDS_HOLD_MS) / LAST_WORDS_FADE_MS));
        const at = placed.get(id) ?? { x: hp.x, y: hp.y };
        const half = el.offsetWidth / 2, W = size.current.w;
        const x = Math.max(half + 6, Math.min(W - half - 6, at.x));
        // the tail stays over the speaker when the bubble is pushed in from the frame edge
        (el.lastElementChild as HTMLElement).style.left = `${Math.round(half + at.x - x)}px`;
        el.style.transform = `translate(${Math.round(x)}px, ${Math.round(Math.max(el.offsetHeight + 12, at.y - LBL_H - 12))}px) translate(-50%, -100%)`;
      }

      // ----- the song chunk sung now (see the notes, the subtitle and the audio player)
      const sung = script?.song ?? null;
      const singing = sung
        ? t >= sung.at && t < (sung.cutAt ?? sung.at + sung.dur + 150)
        : light === "green" && Boolean(script) && t >= (script?.songAt ?? 0) && !songs.some(Boolean);

      // ----- Watcher
      const wb = w.watcher;
      const ws = sheets[figure];
      wb.quad.visible = false;
      if (ws) {
        const wa = watcherAt(light, prevLight, t, script?.shotAt ?? null, watcherDur, turnRateOf(script), headOf(script));
        const behind = cam.position.z < g.wz;
        let tag = behind ? reverseWatcherTag(wa.tag) : wa.tag;
        // eye tracking: facing the field, the doll looks left/centre/right towards her target as the camera sees it;
        // during her stare the eyes sweep slowly across the crowd
        const sweep = script && !behind ? stareSweep(script, t) : null;
        if (tag === "facing" && ws.tags["look_c"] && sweep) tag = sweep;
        else if (tag === "facing" && ws.tags["look_c"] && script) {
          const id = lookTarget(script, t);
          const tb = id ? w.players[id] : null;
          if (tb && tb.shown) {
            const eye = proj(g.wx, g.wy + g.wh * 0.85, g.wz);
            const tp = proj(tb.wx, 0.8, tb.wz);
            const look = eyes.update(lookFor(tp.x - eye.x, size.current.w * 0.04), now);
            tag = look;
          }
        }
        // red light: her eyes glow (stronger once she faces the field, a slow pulse while she stares)
        const eyesOn = red && !behind && (tag === "turning" || tag === "facing" || tag.startsWith("look_"));
        const glow = eyesOn ? (tag === "turning" ? 0.5 : sweep ? 0.75 + 0.25 * Math.round((0.5 + 0.5 * Math.sin(now / 160)) * 2) / 2 : 1) : 0;
        frame(wb, ws, tag, "away", wa.elapsed, wa.loop, null, false, glow);
        const host = stageRef.current;
        if (host && host.dataset.watcher !== tag) host.dataset.watcher = tag; // for tests and screenshots
        place(wb, g.wx, g.wy, g.wz, g.wu, figure === "dolly" ? 1 : 0); // doll soles on row ~143 of 144
        // the tree's crown hangs a little in front of her: let her draw over env geometry within ~2.6 units in front
        // (the low close-ups would otherwise lose her head in the leaves)
        wb.mat.uniforms.zEps.value = 2.6;
        // the song: notes bob beside her head while a chunk is sung (or, in runs without lyrics, all through a green
        // turn once she has turned away), as in the 2D replay; the final chunk gets the final-bars notes
        const ns = sheets["notes"];
        w.notes.quad.visible = false;
        // stereo: the song comes from where the doll stands on screen
        const dp = proj(g.wx, g.wy + g.wh * 0.85, g.wz);
        player.current?.setPan(((dp.x / Math.max(1, size.current.w)) * 2 - 1) * 0.6);
        if (ns && ns.tags["notes_playing"] && singing && !behind) {
          const nu = g.wu / 0.75; // the 2D replay draws the notes 1:1 next to a doll at 0.75
          const side = 30 * g.wu;
          const nt = sung?.final && ns.tags["notes_final"] ? "notes_final" : "notes_playing";
          if (frame(w.notes, ns, nt, "notes_playing", t, true, null)) {
            place(w.notes, g.wx + rx * side, g.wy + g.wh * 0.78 + Math.sin(t / 250) * 0.05, g.wz + rz * side, nu, 0);
            shade(w.notes);
          }
        }
        shade(wb);
      }

      let flashI = 0;
      for (const l of w.flashes) l.intensity = 0;

      // ----- yard gun ports: the port nearest each victim flashes and draws a tracer to the victim's chest
      for (const pt of w.ports) { pt.tracer.visible = false; pt.flash.color.setRGB(0.04, 0.04, 0.045); }
      firePorts.forEach((pt, i) => {
        const targets = assign.get(i) ?? [];
        // never fire from an invisible point: a port on a cut-away wall fires from the top of the stub left of it
        const cutWall = ys.wallCut(pt.post.side);
        const py = cutWall ? ys.stubH + 0.1 : pt.y;
        const wp = wardenPoseAt(t, targets.map((v) => v.at));
        const tg = wp.target >= 0 ? targets[wp.target] : null;
        const px = pt.post.x, pz = -pt.post.y;
        const k = wp.flash;
        pt.flash.color.setRGB(0.04 + k * 7, 0.04 + k * 5.2, 0.045 + k * 2.2);
        if (tg && wp.tracer) {
          const m0 = proj(px, py, pz);
          const vf = feet[tg.id];
          const tp = vf ? { x: vf.x, y: vf.y - vf.chest * vf.k } : proj(tg.x + 0.5, 0.55, -(tg.y + 0.5));
          if (m0.vis) {
            const dx = tp.x - m0.x, dy = -(tp.y - m0.y);
            pt.tracer.position.set(m0.x, SH - m0.y, 0);
            pt.tracer.rotation.z = Math.atan2(dy, dx);
            pt.tracer.scale.set(Math.hypot(dx, dy), F, 1);
            pt.tracer.visible = true;
          }
        }
        if (k > 0 && flashI < w.flashes.length) {
          const l = w.flashes[flashI++];
          l.position.set(px - pt.post.side * 0.5, py, pz);
          l.intensity = 14 * k;
          l.distance = 9;
        }
      });

      const fl = flashRef.current;
      if (fl) fl.style.opacity = "0";

      const c0 = performance.now();
      w.shared.near.value = cam.near;
      w.shared.far.value = cam.far;
      w.shared.fogColor.value.copy(w.fog.color);
      w.post.composer.render();
      (w.envQuad.material as THREE.ShaderMaterial).uniforms.map.value = w.post.output();
      w.renderer.setRenderTarget(null);
      w.renderer.render(w.screen, w.screenCam);
      if (perf) {
        pf.cpu += performance.now() - c0;
        pf.gap += dt;
        if (++pf.n === 120) {
          const info = w.renderer.info;
          console.log(`[stage] avg frame ${(pf.gap / pf.n).toFixed(2)} ms (${(1000 * pf.n / pf.gap).toFixed(1)} fps), render submit ${(pf.cpu / pf.n).toFixed(2)} ms, draw calls ${info.render.calls}, tris ${info.render.triangles}, internal ${w.px.w / w.px.f}x${w.px.h / w.px.f} x${w.px.f} -> ${w.px.w}x${w.px.h}`);
          pf.n = 0; pf.cpu = 0; pf.gap = 0;
        }
      }

      // ----- subtitle: the sung words while the chunk plays (hidden with Speech: off)
      const sub = subRef.current;
      if (sub) {
        const on = Boolean(sung && singing && speechRef.current !== "off");
        const txt = on ? `\u201C${sung!.words}\u201D` : "";
        if (sub.textContent !== txt) sub.textContent = txt;
        sub.style.display = on ? "block" : "none";
      }
      const host2 = stageRef.current;
      const songTag = sung && singing ? `${s.turn}:${sung.file}` : "";
      if (host2 && host2.dataset.song !== songTag) host2.dataset.song = songTag;

      // ----- chat panel
      const chat = chatRef.current;
      const cx = chat?.getContext("2d");
      if (chat && cx) {
        const dpr = chat.width / parseFloat(chat.style.width || String(chat.width));
        const sc = CHAT_SC * dpr;
        cx.setTransform(1, 0, 0, 1, 0, 0);
        cx.fillStyle = "#14171c";
        cx.fillRect(0, 0, chat.width, chat.height);
        const portrait = (id: string, x: number, y: number, size: number) => {
          const pn = playerSheet(has, cast, id, "idle_frozen", doubles);
          const ps = sheets[pn];
          const pt = ps ? pickTag(ps.tags, "idle_s") : null;
          const pf2 = ps?.frames[pt ? ps.tags[pt][0] : 0];
          cx.imageSmoothingEnabled = false;
          const [ox, oy, cw] = isCharSheet(pn) ? charPortrait(cg) : [4, 1, 24]; // the head and shoulders
          if (ps && pf2) cx.drawImage(ps.img, pf2.x + ox, pf2.y + oy, cw, cw, x, y, size, size);
        };
        drawChat(cx, chatFeeds[s.turn - 1] ?? [], script?.hiddenSpeech ?? 0, t, sc, 4, 4, chat.width / sc - 8, chat.height / sc - 4, portrait);
      }
    };
    let wasAudible = player.current?.running ?? false;
    const tick = (now: number) => {
      const dt = Math.min(100, now - last);
      last = now;
      const s = st.current;
      const script = scripts[s.turn - 1];
      if (s.playing && script) {
        s.t += dt * s.speed;
        // while the doll sings, the song is the clock: the picture follows the voice (never the voice the picture)
        const heard = player.current?.clock(s.turn, script.song ?? null) ?? null;
        if (heard !== null && Math.abs(heard - s.t) < 600 * Math.max(1, s.speed)) s.t = heard;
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
      try { sfx.current?.update(s.turn, s.t, s.playing && (player.current?.running ?? false), s.speed, sfxByTurn[s.turn - 1] ?? []); } catch { /* nor the effects */ }
      draw(now, dt);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [sheets, scripts, shots, ep, cast, maxTurn, watcherDur, figure, cg, songs, sfxByTurn, chatFeeds]);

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
          size="sm" variant="outline" className="w-32"
          title="Which lines the chat shows: all, highlights (shouts, whispers, first lines, lines naming a player), or none"
          onClick={() => setSpeechMode((m) => (m === "all" ? "highlights" : m === "highlights" ? "off" : "all"))}
        >
          Speech: {speechMode}
        </Button>
        <Button
          size="sm" variant="outline"
          title={blocked ? "The browser blocks sound until you click: click to enable the doll's song" : muted ? "Unmute the doll's song" : "Mute the doll's song"}
          aria-label={audible ? "Mute song" : "Enable song sound"}
          disabled={!manifest}
          onClick={toggleAudio}
        >
          {audible ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
        </Button>
        <Button
          size="sm" variant="outline" className="w-36"
          title="auto: shot list with cuts on red lights (the doll turns, stares, the frozen faces, each kill, the reactions); or a fixed camera"
          onClick={() => setCamera((c) => CAM_MODES[(CAM_MODES.indexOf(c) + 1) % CAM_MODES.length])}
        >
          Camera: {camera}
        </Button>
        {ep.preLobby && (
          <a href={`/runs/${encodeURIComponent(ep.dir)}/lobby`} className="flex h-8 items-center rounded-md border-[0.5px] border-border px-2.5 text-xs text-muted-foreground hover:text-foreground" title="The 3D waiting room before this game">
            Waiting room
          </a>
        )}
        {live && (
          <span className="flex h-8 items-center gap-1.5 rounded-md bg-stop/10 px-2 text-xs font-medium text-stop" title="This run is still going: new turns play as they resolve">
            <span className="size-1.5 animate-pulse rounded-full bg-stop" />
            LIVE{!ui.playing && ui.turn >= maxTurn ? ` · waiting for turn ${maxTurn + 1}` : ""}
          </span>
        )}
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
      <div className="flex flex-col gap-3 lg:flex-row">
        {!sheets && <p className="text-sm text-muted-foreground">Loading sprites...</p>}
        <div ref={stageRef} className="relative shrink-0 overflow-hidden rounded-md border-[0.5px] border-border bg-black" style={{ display: sheets ? "block" : "none" }}>
          <canvas ref={canvasRef} className="block h-full w-full" style={{ imageRendering: "pixelated" }} />
          <div ref={labelsRef} className="pointer-events-none absolute inset-0 overflow-hidden" />
          <div ref={flashRef} className="pointer-events-none absolute inset-0 bg-white" style={{ opacity: 0 }} />
          {blocked && hasSong && !muted && (
            <button
              type="button" onClick={unlockAudio} data-sound-badge=""
              className="absolute right-3 top-3 flex items-center gap-1.5 rounded-md border border-white/40 bg-black/75 px-2.5 py-1.5 text-xs font-medium text-white shadow hover:bg-black/90"
            >
              <VolumeX className="size-3.5" /> Click to enable sound
            </button>
          )}
          <div
            ref={subRef}
            className="pointer-events-none absolute bottom-3 left-1/2 max-w-[80%] -translate-x-1/2 px-2.5 py-1 text-center text-[13px] leading-tight"
            style={{ display: "none", fontFamily: FONT, color: "#f4f1e6", background: "rgba(13,16,22,0.82)", border: "1px solid #e9e5d6", boxShadow: "0 1px 0 rgba(0,0,0,0.5)", fontStyle: "italic" }}
          />
        </div>
        <canvas ref={chatRef} className="shrink-0 rounded-md border-[0.5px] border-border" style={{ display: sheets ? "block" : "none" }} />
      </div>
    </div>
  );
}

/* ---------- chat panel (same look as pixel-replay.tsx) ---------- */

const pixelFont = Pixelify_Sans({ subsets: ["latin"], weight: ["400", "700"] });
const FONT = pixelFont.style.fontFamily;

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
  // a divider above the first line of each earlier turn in the log, and above this turn's first line
  const DIV = 13 * sc;
  const msgs = shown.map((l, i) => {
    const lines = wrap(ctx, l.type === "shout" ? l.text.toUpperCase() : l.text, tw);
    const div = i === 0 || shown[i - 1].turn !== l.turn ? DIV : 0;
    return { l, lines, div, h: (pad + ps + 3) * sc + lines.length * lh + pad * sc };
  });
  let start = msgs.length;
  let used = (hidden ? 16 * sc : 0) + DIV; // (room for the label over the top line)
  while (start > 0 && used + msgs[start - 1].h + msgs[start - 1].div + 6 * sc <= (maxY - y0) * sc) { start--; used += msgs[start].h + msgs[start].div + 6 * sc; }
  if (start < msgs.length) msgs[start].div = DIV;
  let y = y0 * sc;
  if (hidden) {
    ctx.fillStyle = "#6b7080";
    ctx.fillText(`+${hidden} other line${hidden > 1 ? "s" : ""} (highlights mode)`, x0 * sc, y);
    y += 16 * sc;
  }
  for (let k = start; k < msgs.length; k++) {
    const { l, lines, h, div } = msgs[k];
    const stl = DLG_STYLE[l.type];
    if (div) {
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#59606f";
      ctx.font = `400 ${8 * sc}px ${FONT}`;
      ctx.fillText(l.turn !== undefined ? `turn ${l.turn}` : "this turn", x0 * sc, y + 2 * sc);
      ctx.font = `400 ${fs}px ${FONT}`;
      y += DIV;
    }
    const age = t - l.t0;
    const pop = Math.min(1, age / 180);
    // earlier turns' lines stay readable but step back
    const dim = l.turn !== undefined ? 0.5 : 1;
    const shake = l.type === "shout" && age < 450 ? Math.round(Math.sin(age / 18) * 1.5) * sc : 0;
    const x = x0 * sc + shake + Math.round((1 - pop) * 12 * sc);
    ctx.globalAlpha = pop * dim * (k === msgs.length - 1 ? 1 : 0.85);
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
