"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { ChevronLeft, ChevronRight, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { Pixelify_Sans } from "next/font/google";
import { Button } from "@/components/ui/button";
import { castIds, castMap, frameAt, pickTag, splitDirTag, type Dir8 } from "@/lib/pixel";
import { envQuadMaterial, makePost, mulberry, screenSpriteMaterial, spriteShared, type Post, type SpriteShared } from "@/lib/stage-art";
import { charDoubles, charGeom, charIds, charPortrait, isCharSheet, playerSheet, CHIBI_FEET, type CharGeom, type CharMeta } from "@/lib/figures";
import { BridgeSound, liveCues, videoCues as buildVideoCues } from "@/lib/bridge-sound";
import {
  TIMING, boardKey, bridgeX, deckY, farZ, finalState, groupCounts, money, phaseScripts, segAtT, setHalfW,
  type BridgeEpisode, type BridgeLine, type PhaseScript, type TickEv,
} from "@/lib/bridge";
import { buildBridgeSet, poolTexture, type BridgeSet } from "@/lib/bridge-set";
import { fixBib } from "@/lib/bridge-bib";
import { VIDEO, buildVideo, keptRounds, mapAt, mapInv, segAtVideo, type VSeg } from "@/lib/bridge-video";

/** Video mode: how long after the board gives way the camera cuts under the deck. */
const UNDER_AFTER_MS = 600;

/* ---------- sprite sheets (same loading as stage-replay.tsx) ---------- */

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

/** Only the player sheets (char_* and chibi_*): the bridge has no Watcher or Wardens. */
function useSheets() {
  const [sheets, setSheets] = useState<Sheets | null>(null);
  useEffect(() => {
    let dead = false;
    (async () => {
      const man = await fetch("/sprites/manifest.json").then((r) => r.json()).catch(() => ({ sheets: [] }));
      const out: Sheets = {};
      const names = (man.sheets as string[]).filter((n) => n.startsWith("char_") || n.startsWith("chibi_"));
      await Promise.all(names.map(async (n) => { const s = await loadSheet(n); if (s) out[n] = s; }));
      if (!dead) setSheets(out);
    })();
    return () => { dead = true; };
  }, []);
  return sheets;
}

/* ---------- constants ---------- */

const TARGET_H = 300;
const CHIBI_U = 1 / 32;
const CHAR_U = (1.3 * 34 * CHIBI_U) / 64; // same as the Freeze stage
const CHAT_W = 360;
const BRIDGE_HEX = ["#e8b860", "#72c8de", "#e58aa8", "#a6d47a", "#c49cf0", "#f09a6a", "#7fd6b4", "#9fb2f0"];
/** More bridges than this: the HUD shows totals and the focused bridge only, the end card wraps. */
const MANY = 6;
const bridgeHex = (g: number) => BRIDGE_HEX[(g - 1) % BRIDGE_HEX.length];

type CamMode = "auto" | "all" | `b${number}`;
type PlayMode = "video" | "live";
interface Pose { pos: THREE.Vector3; look: THREE.Vector3; fov: number }
const rad = (d: number) => (d * Math.PI) / 180;

/** World facing vectors on the ground (x, z): n = -z (towards the far side). */
const DIR_XZ: Record<Dir8, [number, number]> = (() => {
  const r = Math.SQRT1_2;
  return { n: [0, -1], ne: [r, -r], e: [1, 0], se: [r, r], s: [0, 1], sw: [-r, r], w: [-1, 0], nw: [-r, -r] };
})();
const VIEW8: Dir8[] = ["s", "se", "e", "ne", "n", "nw", "w", "sw"];
/** The sprite view of a figure facing `tag`'s direction, as the camera at (cx, cz) sees it (as stage-replay viewTag). */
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

/* ---------- world ---------- */

interface Billboard {
  quad: THREE.Mesh; cv: HTMLCanvasElement; ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture; mat: THREE.ShaderMaterial;
  key: string; cw: number; ch: number; pool: THREE.Mesh; shown: boolean;
}
interface World {
  renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; fog: THREE.FogExp2; post: Post; set: BridgeSet;
  screen: THREE.Scene; screenCam: THREE.OrthographicCamera; envQuad: THREE.Mesh; shared: SpriteShared;
  players: Record<string, Billboard>; px: { w: number; h: number; f: number }; aspect: number;
  dispose(): void;
}

function makeBillboard(cw: number, ch: number, shared: SpriteShared, poolMat: THREE.Material): Billboard {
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
  const pool = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.7), poolMat.clone());
  pool.rotation.x = -Math.PI / 2;
  pool.visible = false;
  return { quad, cv, ctx, tex, mat, key: "", cw, ch, pool, shown: false };
}

function buildWorld(canvas: HTMLCanvasElement, ep: BridgeEpisode, scripts: PhaseScript[], cg: CharGeom): World {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = ep.sight !== "dark" ? 1.25 : 1.15;
  const scene = new THREE.Scene();
  const lit = ep.sight !== "dark";
  scene.background = new THREE.Color(lit ? 0x161a33 : 0x060912);
  // lit: a lighter dusk haze (the far bridges still fade); dark: the v1 night
  const fog = lit ? new THREE.FogExp2(0x262c4a, 0.022) : new THREE.FogExp2(0x0a0f1d, 0.034);
  scene.fog = fog;
  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
  const breaks = scripts.flatMap((s) => s.breaks.map((brk) => ({ phase: s.phase, brk })));
  const set = buildBridgeSet(scene, ep, breaks);
  const post = makePost(renderer, scene, camera);
  const gu = post.grade.uniforms;
  gu.sat.value = 0.92;
  gu.vig.value = 0.5;
  (gu.toneLo.value as THREE.Vector3).set(0.0, 0.012, 0.055);
  (gu.toneHi.value as THREE.Vector3).set(0.03, 0.02, -0.01);
  post.bloom.strength = 0.85;
  post.bloom.threshold = 0.85;
  post.bloom.radius = 0.6;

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

  const poolT = poolTexture();
  const poolMat = new THREE.MeshBasicMaterial({ map: poolT, color: ep.sight !== "dark" ? 0x6a5a48 : 0x5e78ac, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -4 });
  const players: Record<string, Billboard> = {};
  for (const id of ep.playerIds) {
    const b = makeBillboard(Math.max(cg.w, cg.fallW), Math.max(cg.h, cg.fallH), shared, poolMat);
    scene.add(b.pool);
    screen.add(b.quad);
    players[id] = b;
  }
  return {
    renderer, scene, camera, fog, post, set, screen, screenCam, envQuad, shared, players, px: { w: 1, h: 1, f: 1 }, aspect: 16 / 9,
    dispose() {
      set.dispose();
      poolT.dispose(); poolMat.dispose();
      envMat.dispose(); eg.dispose();
      for (const b of Object.values(players)) { b.tex.dispose(); b.mat.dispose(); b.quad.geometry.dispose(); b.pool.geometry.dispose(); (b.pool.material as THREE.Material).dispose(); }
      post.dispose();
      renderer.dispose();
    },
  };
}

/* ---------- camera ---------- */

/** Where the action is on one bridge in a phase: the mean z of its players on the boards, else its platform or ledge. */
function focusZ(ep: BridgeEpisode, sc: PhaseScript, group: number, t: number): number {
  const g = ep.groups.find((x) => x.group === group);
  const zs: number[] = [];
  let plat = false, across = false;
  for (const id of g?.members ?? []) {
    const segs = sc.actors[id];
    if (!segs) continue;
    const p = segAtT(segs, t);
    if (!p || p.seg.drop) continue;
    const z = p.seg.from[1] + (p.seg.to[1] - p.seg.from[1]) * p.u;
    if (z > 0) plat = true;
    else if (z < farZ(ep)) across = true;
    else zs.push(z);
  }
  if (zs.length) return Math.min(-1.2, zs.reduce((a, b) => a + b, 0) / zs.length);
  if (plat) return -0.6;
  return across ? farZ(ep) + 1.2 : -3;
}

function bridgesPose(ep: BridgeEpisode, groups: number[], z: number, aspect: number, fall = false): Pose {
  const xs = groups.map((g) => bridgeX(ep, g));
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const span = Math.max(...xs) - Math.min(...xs);
  const k = Math.max(1, (span + 3.6) / 3.6 / Math.min(1.6, aspect / 1.2));
  if (fall) {
    const fz = farZ(ep);
    if (z - 4.6 >= fz + 0.5) {
      // the reverse: from over the chasm, looking back at the hole, the drop under it and the faces of the queue
      if (groups.length === 1 && ep.line) {
        // a line bridge: lower and closer, the plank, the player and the drop under it all in frame
        const sd = cx < -0.01 ? 1 : cx > 0.01 ? -1 : 1;
        const y = deckY(ep, z);
        return { pos: new THREE.Vector3(cx + sd * 2.3, y + 1.9, z - 4.2), look: new THREE.Vector3(cx + sd * 0.05, y + 0.25, z + 0.3), fov: 50 };
      }
      if (groups.length === 1) {
        const sd = cx < -0.01 ? 1 : cx > 0.01 ? -1 : 1;
        return { pos: new THREE.Vector3(cx + sd * 2.2, 2.4, z - 5.2), look: new THREE.Vector3(cx + sd * 0.1, -1.2, z + 0.1), fov: 48 };
      }
      return { pos: new THREE.Vector3(cx, 2.4 + span * 0.1, z - 4.6 - span * 0.45), look: new THREE.Vector3(cx, -1.1, z + 0.7), fov: 56 };
    }
    // deep on the bridge: high and to the side, from behind
    const look = new THREE.Vector3(cx, -1.0, z - 0.3);
    return { pos: new THREE.Vector3(cx + 2.2 * k, 4.4 * k, z + 5.2 * k), look, fov: 46 };
  }
  const look = new THREE.Vector3(cx, -0.2, z - 1.0);
  const pos = new THREE.Vector3(cx + (groups.length === 1 ? 1.6 : 0.4), 5.4 * k, z + 6.6 * k);
  return { pos, look, fov: 42 };
}

function allPose(ep: BridgeEpisode, z: number, drift: number, aspect: number): Pose {
  const halfW = setHalfW(ep, 2.2);
  const k = Math.max(1, 1.75 / Math.min(1.9, aspect));
  const look = new THREE.Vector3(drift, -0.8, z - 1.2);
  const d = (halfW * 1.3) * k;
  return { pos: new THREE.Vector3(drift * 0.6, look.y + d * 0.95, look.z + d * 0.78), look, fov: 46 };
}

function platformPose(ep: BridgeEpisode, group: number): Pose {
  const x = bridgeX(ep, group);
  return { pos: new THREE.Vector3(x - 3.0, 3.4, 7.6), look: new THREE.Vector3(x + 0.2, 0.2, 0.4), fov: 40 };
}

/** The shot for a phase at time t (auto director, deterministic) and the bridge it is about (0 = all). */
function directorShot(ep: BridgeEpisode, sc: PhaseScript, t: number, aspect: number): { pose: Pose; group: number; key: string } {
  const nT = ep.turns.length;
  if (sc.phase === 0) {
    const k = Math.floor(t / TIMING.roundMs);
    if (k >= 1 && k <= ep.groups.length && k < ep.talkRounds - 0) {
      const g = ep.groups[k - 1].group;
      return { pose: platformPose(ep, g), group: g, key: `p${k}` };
    }
    return { pose: allPose(ep, -2.0, 0, aspect), group: 0, key: `p${k}all` };
  }
  if (sc.phase > nT) return { pose: endPose(ep), group: 0, key: "end" };
  if (sc.knocks.length) {
    // a jump over a player: the first one (a knock-off before one that held)
    const k = sc.knocks.find((x) => x.knocked) ?? sc.knocks[0];
    if (t < k.at + 1300 || !sc.fallGroups.length) return { pose: knockPose(ep, k.group, k.z), group: k.group, key: `k${sc.phase}` };
  }
  if (sc.fallGroups.length) {
    // where the falls are: the drop points (many bridges: the first falling bridge and its neighbours that fall too)
    const fg = ep.groups.length > MANY ? sc.fallGroups.filter((g) => Math.abs(g - sc.fallGroups[0]) <= 2) : sc.fallGroups;
    const zs = ep.groups.filter((g) => fg.includes(g.group)).flatMap((g) => g.members.flatMap((m) => (sc.actors[m] ?? []).filter((x) => x.drop).map((x) => x.from[1])));
    const z = zs.length ? zs.reduce((a, b) => a + b, 0) / zs.length : -3;
    return { pose: bridgesPose(ep, fg, z, aspect, true), group: fg.length === 1 ? fg[0] : 0, key: `f${sc.phase}` };
  }
  const turn = ep.turns[sc.phase - 1];
  const active = ep.groups.filter((g) => g.members.some((m) => turn.start[m]?.status === "playing")).map((g) => g.group);
  const r = mulberry(sc.phase * 7919 + 13);
  const a = r(), b = r();
  const crossing = sc.crossings[0]?.group;
  if (crossing && a < 0.6) return { pose: bridgesPose(ep, [crossing], focusZ(ep, sc, crossing, 0), aspect), group: crossing, key: `c${sc.phase}` };
  if (!active.length || a < 0.42) {
    const zs = active.map((g) => focusZ(ep, sc, g, 0));
    const z = zs.length ? zs.reduce((x, y) => x + y, 0) / zs.length : -4;
    if (ep.groups.length > MANY && active.length) {
      // many bridges: a window of five around one active bridge (the whole row is too wide to read)
      const c = active[Math.floor(b * active.length)];
      const win = ep.groups.map((g) => g.group).filter((g) => Math.abs(g - c) <= 2);
      return { pose: bridgesPose(ep, win, z, aspect), group: 0, key: `w${sc.phase}` };
    }
    return { pose: allPose(ep, z, Math.sin((sc.phase * 3900 + t) / 7000) * 1.6, aspect), group: 0, key: `w${sc.phase}` };
  }
  const g = active[Math.floor(b * active.length)];
  return { pose: bridgesPose(ep, [g], focusZ(ep, sc, g, 0), aspect), group: g, key: `b${sc.phase}` };
}

/** The far ledges. Many bridges: `u` (0..1) tracks along the row from the first bridge to the last. */
function endPose(ep: BridgeEpisode, u = 0.5): Pose {
  const fz = farZ(ep);
  const x = ep.groups.length > MANY ? (u - 0.5) * 2 * setHalfW(ep, -1.5) : 0;
  return { pos: new THREE.Vector3(x, 4.6, fz + 9.5), look: new THREE.Vector3(x, 0.2, fz - 1.0), fov: 46 };
}

/** Where a group's first drop of the phase starts (z), or null. */
function dropZOf(ep: BridgeEpisode, sc: PhaseScript, group: number): number | null {
  const g = ep.groups.find((x) => x.group === group);
  for (const m of g?.members ?? []) for (const s of sc.actors[m] ?? []) if (s.drop) return s.from[1];
  return null;
}
/** When and where a group's first drop of the phase starts (phase ms, world x/z), or null. */
function dropOf(ep: BridgeEpisode, sc: PhaseScript, group: number): { t0: number; x: number; z: number } | null {
  const g = ep.groups.find((x) => x.group === group);
  for (const m of g?.members ?? []) for (const s of sc.actors[m] ?? []) if (s.drop) return { t0: s.t0, x: s.from[0], z: s.from[1] };
  return null;
}
/** How far below the deck a falling player is, e ms after the drop starts (as the sprite pass draws it). */
const dropDepth = (e: number) => { const s = Math.max(0, e) / 1000; return 0.5 * 9.8 * 0.85 * s * s; };
/** After the break: a crane under the deck, beside the bridge, following the player down into the mist. */
function underPose(ep: BridgeEpisode, group: number, drop: { t0: number; x: number; z: number }, t: number): Pose {
  const cx = bridgeX(ep, group);
  const sd = cx < -0.01 ? 1 : cx > 0.01 ? -1 : 1;
  const y = -Math.min(6.2, dropDepth(t - drop.t0)) + deckY(ep, drop.z);
  const ly = Math.min(-0.9, y + 0.2);
  // stay in the open chasm: in front of the near cliff face, short of the far one
  const cz = Math.max(farZ(ep) + 0.5, Math.min(-0.45, drop.z + 3.0));
  // outer bridges: from the side towards the middle (under the next deck); the middle bridge: from the open gap
  const off = cx === 0 ? 3.0 : 4.4;
  return { pos: new THREE.Vector3(cx + sd * off, Math.min(-0.75, ly + 1.3), cz), look: new THREE.Vector3(drop.x, ly, Math.min(drop.z - 0.2, cz - 0.9)), fov: 50 };
}
/** A jump over a player (line bridge): a close three-quarter view from behind and to the right, between this bridge
 * and the next, so the arc, the jumped player and the shove off to the left all read. */
function knockPose(ep: BridgeEpisode, group: number, z: number): Pose {
  const cx = bridgeX(ep, group);
  const y = deckY(ep, z);
  return { pos: new THREE.Vector3(cx + 2.7, y + 4.3, z + 2.3), look: new THREE.Vector3(cx - 0.4, y + 0.1, z - 0.9), fov: 46 };
}
const dollyPose = (p: Pose, f: number): Pose => ({ ...p, pos: p.look.clone().add(p.pos.clone().sub(p.look).multiplyScalar(f)) });

/** Video mode: the shot of a segment at local ms (phase time t). `ease` = follow smoothly within the same key. */
function videoShot(ep: BridgeEpisode, seg: VSeg, sc: PhaseScript, local: number, t: number, aspect: number): { pose: Pose; group: number; key: string; ease?: boolean } {
  const u = Math.min(1, local / Math.max(1, seg.dur));
  const g = seg.group;
  switch (seg.kind) {
    case "opening": return { pose: dollyPose(ep.groups.length > MANY ? endPose(ep, 0.5) : allPose(ep, -2.2, 0, aspect), 1.22 - 0.24 * u), group: 0, key: `v${seg.i}` };
    case "teams": {
      // the platforms, slowly tracking along the queues
      const hw = setHalfW(ep, 0);
      const x = ep.groups.length > 3 ? (u - 0.5) * 1.6 * Math.min(hw, 8) : 0;
      return { pose: { pos: new THREE.Vector3(x - 1.5, 4.2, 9.5), look: new THREE.Vector3(x + 0.5, 0.0, 0.6), fov: 44 }, group: 0, key: `v${seg.i}` };
    }
    case "montage": {
      const z = seg.phase === 0 ? -0.6 : seg.focus.map((gg) => focusZ(ep, sc, gg, t)).reduce((a, b) => a + b, 0) / Math.max(1, seg.focus.length);
      const all = ep.groups.map((x) => x.group);
      const k = all.indexOf(seg.focus[0]);
      const frame = all.slice(Math.floor(k / VIDEO.chunk) * VIDEO.chunk, Math.floor(k / VIDEO.chunk) * VIDEO.chunk + VIDEO.chunk);
      return { pose: bridgesPose(ep, frame, z, aspect), group: 0, key: `m${frame[0]}`, ease: true };
    }
    case "title": return { pose: dollyPose(platformPose(ep, g), 1.15 - 0.12 * u), group: g, key: `v${seg.i}` };
    case "talk": {
      const p = platformPose(ep, g);
      p.pos.x += Math.sin(local / 5200) * 0.9;
      return { pose: dollyPose(p, 1.0 - 0.06 * u), group: g, key: `v${seg.i}` };
    }
    case "meanwhile": {
      const z = dropZOf(ep, sc, g) ?? -3;
      return { pose: dollyPose(bridgesPose(ep, [g], z, aspect, true), 1.04 - 0.08 * u), group: g, key: `v${seg.i}` };
    }
    case "turn": case "wait": case "routine": {
      const drop = dropOf(ep, sc, g);
      // the break seen from over the chasm, then (600 ms of video later) under the deck, following the fall
      if (drop && seg.fallAt !== null && local >= mapInv(seg.map, drop.t0) + UNDER_AFTER_MS) {
        return { pose: underPose(ep, g, drop, t), group: g, key: `v${seg.i}:under` };
      }
      const kn = sc.knocks.find((k) => k.group === g);
      if (kn && local >= mapInv(seg.map, TIMING.moveStart) - 200) {
        return { pose: dollyPose(knockPose(ep, g, kn.z), 1.04 - 0.06 * u), group: g, key: `v${seg.i}:knock` };
      }
      if (seg.fallAt !== null && local >= seg.fallAt) {
        const z = dropZOf(ep, sc, g) ?? focusZ(ep, sc, g, t);
        return { pose: dollyPose(bridgesPose(ep, [g], z, aspect, true), 1.03 - 0.07 * u), group: g, key: `v${seg.i}:fall` };
      }
      return { pose: bridgesPose(ep, [g], focusZ(ep, sc, g, t), aspect), group: g, key: `vb${g}`, ease: true };
    }
    case "finale": return { pose: dollyPose(endPose(ep, u), 1.2 - 0.18 * u), group: 0, key: `v${seg.i}`, ease: ep.groups.length > MANY };
    case "end": return { pose: dollyPose(endPose(ep), 1.02), group: 0, key: `v${seg.i}` };
  }
  return { pose: endPose(ep), group: 0, key: `v${seg.i}` };
}

/* ---------- labels ---------- */

interface LabelCand { id: string; x: number; y: number }
const LBL_W = 28, LBL_H = 15;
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

/* ---------- the event ticker (line bridges) ---------- */

const TICK_STYLE: Record<TickEv["kind"], { icon: string; color: string; bg: string }> = {
  jump: { icon: "\u21b7", color: "#c9d6f2", bg: "rgba(20,28,48,0.86)" },
  knock: { icon: "\u2716", color: "#ffd2c8", bg: "rgba(110,24,18,0.9)" },
  kept: { icon: "\u2713", color: "#d8f2dc", bg: "rgba(20,48,30,0.88)" },
  break: { icon: "\u2716", color: "#ffd2c8", bg: "rgba(90,28,20,0.9)" },
  gap: { icon: "\u2716", color: "#ffd2c8", bg: "rgba(90,28,20,0.9)" },
  cut: { icon: "\u2702", color: "#ffd2c8", bg: "rgba(90,28,20,0.9)" },
  cross: { icon: "\u2605", color: "#d8f2dc", bg: "rgba(20,48,30,0.88)" },
};
function tickRow(e: TickEv, showBridge: boolean): HTMLElement {
  const st = TICK_STYLE[e.kind];
  const row = document.createElement("div");
  row.className = "flex items-center gap-1.5 rounded-sm px-2 py-1 font-mono text-[12px] leading-none";
  row.style.cssText += `;background:${st.bg};color:${st.color};border-left:3px solid ${bridgeHex(e.group)};animation:lasTick 220ms ease-out;`;
  const ic = document.createElement("span");
  ic.textContent = st.icon;
  ic.style.fontWeight = "700";
  row.appendChild(ic);
  if (showBridge) {
    const b = document.createElement("span");
    b.textContent = `B${e.group}`;
    b.style.cssText = `color:${bridgeHex(e.group)};font-weight:700;`;
    row.appendChild(b);
  }
  const tx = document.createElement("span");
  tx.textContent = e.text;
  row.appendChild(tx);
  return row;
}

/* ---------- the component ---------- */

const pixelFont = Pixelify_Sans({ subsets: ["latin"], weight: ["400", "700"] });
const FONT = pixelFont.style.fontFamily;

interface ChatLine extends BridgeLine { t0: number; key: string }

export function BridgeReplay({ ep }: { ep: BridgeEpisode }) {
  const sheets = useSheets();
  const scripts = useMemo(() => phaseScripts(ep), [ep]);
  const nPhase = scripts.length; // 0 platform, 1..n turns, n+1 end card
  const endPhase = nPhase - 1;
  const cueList = useMemo(() => scripts.map((x) => liveCues(ep, x)), [ep, scripts]);
  const video = useMemo(() => buildVideo(ep, scripts), [ep, scripts]);
  const videoCues = useMemo(() => buildVideoCues(ep, video, scripts), [ep, video, scripts]);
  const [mode, setMode] = useState<PlayMode>("video");
  const modeRef = useRef<PlayMode>("video");
  useEffect(() => { modeRef.current = mode; }, [mode]);
  const cast = useMemo(() => castMap(ep.playerIds, castIds(Object.keys(sheets ?? {}))), [ep.playerIds, sheets]);
  const doubles = useMemo(() => charDoubles(ep.playerIds, charIds(Object.keys(sheets ?? {}))), [ep.playerIds, sheets]);
  const cg = useMemo(() => charGeom(sheets ?? {}), [sheets]);
  const [camera, setCamera] = useState<CamMode>("auto");
  const [showRotten, setShowRotten] = useState(true);
  const [chatFocus, setChatFocus] = useState(false);
  const [soundOn, setSoundOn] = useState(false);
  const camModes: CamMode[] = useMemo(() => ["auto", "all", ...ep.groups.map((g) => `b${g.group}` as CamMode)], [ep.groups]);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const tickerRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<World | null>(null);
  const camRef = useRef<CamMode>("auto");
  const rottenRef = useRef(true);
  const sfxRef = useRef<BridgeSound | null>(null);
  const size = useRef({ w: 960, h: 540 });
  const st = useRef({ phase: 0, t: 0, vt: 0, playing: true, speed: 1 });
  const [ui, setUi] = useState({ phase: 0, playing: true, speed: 1 });
  const [live, setLive] = useState({ shown: 0, after: false, group: 0, seg: 0, phase: 0, vtq: 0 });
  const liveRef = useRef(live);
  const sync = () => setUi({ phase: st.current.phase, playing: st.current.playing, speed: st.current.speed });
  useEffect(() => { camRef.current = camera; }, [camera]);
  useEffect(() => { rottenRef.current = showRotten; worldRef.current?.set.setRotten(showRotten); }, [showRotten]);

  // URL knobs for screenshots: ?turn=N (0 = platform, N+1 = end) &t=MS &paused=1 &camera=auto|all|b1.. &rotten=0 &chat=focus
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.has("turn")) st.current.phase = Math.max(0, Math.min(endPhase, Number(q.get("turn")) || 0));
    if (q.has("t")) st.current.t = Math.max(0, Number(q.get("t")) || 0);
    if (q.get("paused") === "1") st.current.playing = false;
    const c = q.get("camera");
    if (c && (camModes as string[]).includes(c)) setCamera(c as CamMode);
    if (q.get("rotten") === "0") setShowRotten(false);
    if (q.get("chat") === "focus") setChatFocus(true);
    if (q.get("mode") === "live" || ((q.has("turn") || q.has("camera")) && q.get("mode") !== "video")) { setMode("live"); modeRef.current = "live"; }
    if (q.has("vt")) st.current.vt = Math.max(0, Number(q.get("vt")) || 0);
    sync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // test hook
  useEffect(() => {
    const clamp = (n: number) => Math.max(0, Math.min(endPhase, Math.round(n)));
    const hook = {
      state: () => ({ ...st.current, mode: modeRef.current, turn: st.current.phase, total: scripts[st.current.phase]?.total ?? 0, videoTotal: video.total, camera: camRef.current, ...liveRef.current }),
      /** live mode: play from (turn, ms); video mode: play from video ms (one argument) or (segment, ms) */
      play: (a?: number, b?: number) => {
        if (modeRef.current === "video") { if (a !== undefined) st.current.vt = b === undefined ? Math.max(0, a) : video.segments[Math.max(0, Math.min(video.segments.length - 1, a))].start + b; }
        else if (a !== undefined) { st.current.phase = clamp(a); st.current.t = Math.max(0, b ?? 0); }
        st.current.playing = true; sync();
      },
      /** live mode: pause at (turn, ms); video mode: pause at video ms (one argument) or (segment, ms) */
      seek: (a: number, b?: number) => {
        if (modeRef.current === "video") st.current.vt = b === undefined ? Math.max(0, Math.min(video.total, a)) : video.segments[Math.max(0, Math.min(video.segments.length - 1, a))].start + b;
        else { st.current.phase = clamp(a); st.current.t = Math.max(0, b ?? 0); }
        st.current.playing = false; sync();
      },
      speed: (x: number) => { st.current.speed = x; sync(); },
      scripts: () => scripts.map((s) => ({ phase: s.phase, total: s.total, lines: s.lines.length, falls: s.fallGroups, breaks: s.breaks.map((b) => `${b.group}:${b.row}:${b.board}@${Math.round(b.at)}`) })),
      sfxLog: () => [...(sfxRef.current?.log ?? [])],
      /** the scheduled cues: video mode (video ms) or one live turn (turn ms) */
      videoCues: () => videoCues,
      liveCues: (turn: number) => cueList[turn] ?? [],
      /** video mode: the segment list (start/dur in ms at 1x), the bridge order with scores, the total length */
      keptRounds: () => ep.groups.map((g) => ({ group: g.group, rounds: keptRounds(ep, g.group) })),
      segments: () => video.segments.map((g) => ({ i: g.i, kind: g.kind, group: g.group, turn: g.turn, phase: g.phase, start: Math.round(g.start), dur: Math.round(g.dur), label: g.label, marker: g.marker, lines: g.lines.length })),
      video: () => ({ total: Math.round(video.total), order: video.order }),
      mode: (m?: PlayMode) => { if (m) { modeRef.current = m; setMode(m); } return modeRef.current; },
      /** video mode: pause at video ms */
      seekVideo: (ms: number) => { st.current.vt = Math.max(0, Math.min(video.total, ms)); st.current.playing = false; sync(); },
      /** video mode: pause at segment i, `ms` into it */
      seekSegment: (i: number, ms = 0) => { const g = video.segments[Math.max(0, Math.min(video.segments.length - 1, i))]; st.current.vt = g.start + Math.max(0, Math.min(g.dur - 1, ms)); st.current.playing = false; sync(); },
    };
    (window as unknown as { __lasBridge?: typeof hook }).__lasBridge = hook;
    return () => { delete (window as unknown as { __lasBridge?: typeof hook }).__lasBridge; };
  }, [scripts, endPhase, video, videoCues, cueList]);

  // sound (opt-in: browsers block audio until a click anyway)
  const toggleSound = useCallback(async () => {
    if (!sfxRef.current) {
      const man = await BridgeSound.manifest();
      if (!man) return;
      const snd = new BridgeSound(man);
      sfxRef.current = snd;
      setSoundOn(true);
      void snd.ctx.resume();
      await snd.load();
      return;
    }
    const on = !soundOn;
    sfxRef.current.setMuted(!on);
    setSoundOn(on);
  }, [soundOn]);
  useEffect(() => () => sfxRef.current?.dispose(), []);

  // chat portraits (head and shoulders of each player's idle front frame)
  const portraits = useMemo(() => {
    const out: Record<string, string> = {};
    if (!sheets || typeof document === "undefined") return out;
    const has = (n: string) => Boolean(sheets[n]);
    for (const id of ep.playerIds) {
      const pn = playerSheet(has, cast, id, "idle_frozen", doubles);
      const ps = sheets[pn];
      const tg = ps ? pickTag(ps.tags, "idle_s") : null;
      const f = ps?.frames[tg ? ps.tags[tg][0] : 0];
      if (!ps || !f) continue;
      const [ox, oy, cw] = isCharSheet(pn) ? charPortrait(cg) : [4, 1, 24];
      // the whole frame first, so a borrowed character's chest number can be repainted, then the crop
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
      out[id] = c.toDataURL();
    }
    return out;
  }, [sheets, ep.playerIds, cast, doubles, cg]);

  // build the world
  useEffect(() => {
    if (!sheets || !canvasRef.current) return;
    const w = buildWorld(canvasRef.current, ep, scripts, cg);
    w.set.setRotten(rottenRef.current);
    worldRef.current = w;
    const host = labelsRef.current!;
    host.innerHTML = "";
    for (const id of ep.playerIds) {
      const l = document.createElement("div");
      l.dataset.label = id;
      l.className = "absolute left-0 top-0 hidden font-mono text-[11px] font-bold leading-none";
      l.style.cssText += `;padding:2px 3px 1px;border-radius:3px;border:1px solid ${bridgeHex(ep.groupOf[id] ?? 1)}99;background:rgba(8,11,20,0.8);color:#eef0f6;box-shadow:0 1px 0 rgba(0,0,0,0.5);`;
      l.textContent = id;
      host.appendChild(l);
      const ic = document.createElement("div");
      ic.dataset.icon = id;
      ic.className = "absolute left-0 top-0 hidden font-mono text-[12px] font-bold leading-none";
      ic.style.cssText += ";padding:2px 5px;border:2px solid #0b0e16;border-radius:2px;";
      host.appendChild(ic);
    }
    for (let i = 0; i < 3; i++) {
      const b = document.createElement("div");
      b.dataset.burst = String(i);
      b.className = "absolute left-0 top-0 hidden whitespace-nowrap font-mono text-[13px] font-bold leading-none";
      b.style.cssText += ";padding:4px 7px;border:2px solid #0b0e16;border-radius:2px;box-shadow:0 2px 0 rgba(0,0,0,0.6);letter-spacing:0.04em;";
      host.appendChild(b);
    }
    fit();
    return () => { w.dispose(); worldRef.current = null; host.innerHTML = ""; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheets, ep, scripts, cg]);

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
      chat.style.width = wide ? `${CHAT_W}px` : `${vw}px`;
      chat.style.height = wide ? `${vh}px` : "320px";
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

  const go = useCallback((n: number, play?: boolean) => {
    st.current.phase = Math.max(0, Math.min(endPhase, n));
    st.current.t = 0;
    if (play !== undefined) st.current.playing = play;
    sync();
  }, [endPhase]);

  // draw + advance loop
  useEffect(() => {
    if (!sheets) return;
    let raf = 0, last = performance.now();
    const tmp = new THREE.Vector3();
    const has = (n: string) => Boolean(sheets[n]);
    const cm = { key: "", from: null as Pose | null, t0: 0, cur: null as Pose | null, mode: "" };
    let focus: Pose | null = null;

    /** Draw frame `idx` (absolute in the sheet) bottom-centred into the billboard canvas. */
    /** `bib`: [borrowed number, own number] for a double wearing another character's sheet (repainted, see bridge-bib.ts). */
    const drawFrame = (b: Billboard, sheet: Sheet, idx: number, bib: [string, string] | null = null): Frame | null => {
      const f = sheet.frames[idx];
      if (!f) return null;
      const key = `${sheet.img.src}:${idx}`;
      if (key !== b.key) {
        b.key = key;
        b.ctx.clearRect(0, 0, b.cv.width, b.cv.height);
        const ox = Math.round((b.cv.width - f.w) / 2), oy = b.cv.height - f.h;
        b.ctx.drawImage(sheet.img, f.x, f.y, f.w, f.h, ox, oy, f.w, f.h);
        if (bib) fixBib(b.ctx, ox, oy, f.w, f.h, key, bib[0], bib[1]);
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
      // the frame to draw: live = (phase, t); video = the segment at vt, its phase and its warped phase time
      const seg: VSeg | null = modeRef.current === "video" ? segAtVideo(video, s.vt) : null;
      const local = seg ? s.vt - seg.start : 0;
      const phase = seg ? seg.phase : s.phase;
      const sc = scripts[phase];
      const t = seg ? mapAt(seg.map, local) : s.t;
      const lines = seg ? seg.lines : sc.lines;
      const lineT = seg ? local : t;
      const focusG = seg ? seg.group : 0;
      const cam = w.camera;

      // ----- camera
      const mode = camRef.current;
      let shot: { pose: Pose; group: number; key: string; ease?: boolean };
      if (seg) shot = videoShot(ep, seg, sc, local, t, w.aspect);
      else if (mode === "auto") shot = directorShot(ep, sc, t, w.aspect);
      else if (s.phase === endPhase) shot = { pose: endPose(ep), group: 0, key: "end" };
      else if (mode === "all") {
        const zs = ep.groups.map((g) => focusZ(ep, sc, g.group, t));
        shot = { pose: allPose(ep, zs.reduce((a, b) => a + b, 0) / zs.length, 0, w.aspect), group: 0, key: "all" };
      } else {
        const g = Number(mode.slice(1));
        shot = { pose: s.phase === 0 ? platformPose(ep, g) : bridgesPose(ep, [g], focusZ(ep, sc, g, t), w.aspect), group: g, key: mode };
      }
      // auto: hard cuts between shots; fixed views ease after their subject
      let pose = shot.pose;
      if (seg) {
        // video: hard cuts between shots, easing within one (a bridge's turns share one easing follow shot)
        if (cm.key !== shot.key || cm.mode !== "video" || !focus || !shot.ease) focus = shot.pose;
        else {
          const k = 1 - Math.exp(-16 / 650);
          focus = { pos: focus.pos.clone().lerp(shot.pose.pos, k), look: focus.look.clone().lerp(shot.pose.look, k), fov: focus.fov + (shot.pose.fov - focus.fov) * k };
        }
        cm.key = shot.key;
        pose = focus;
      } else if (mode === "auto") {
        if (cm.key !== shot.key || cm.mode !== mode) { focus = null; cm.key = shot.key; }
        // a slow push-in over the shot
        const u = Math.min(1, t / Math.max(1, sc.total));
        pose = { ...pose, pos: pose.look.clone().add(pose.pos.clone().sub(pose.look).multiplyScalar(1 - 0.07 * u)) };
      } else {
        const k = cm.mode !== mode || !focus ? 1 : 1 - Math.exp(-16 / 700);
        focus = focus ? { pos: focus.pos.clone().lerp(pose.pos, k), look: focus.look.clone().lerp(pose.look, k), fov: focus.fov + (pose.fov - focus.fov) * k } : pose;
        pose = focus;
      }
      cm.mode = seg ? "video" : mode;
      // no hand-held sway (as the Freeze stage): a drifting camera makes every still sprite step a pixel at a time
      pose = { pos: pose.pos.clone(), look: pose.look.clone(), fov: pose.fov };
      // a short shake as a board gives way
      for (const b of sc.breaks) {
        if (focusG && b.group !== focusG) continue;
        const e = t - b.at;
        if (e >= 0 && e < 520) {
          const a = (1 - e / 520) * 0.09;
          pose.pos.x += Math.sin(e / 23) * a;
          pose.pos.y += Math.sin(e / 17 + 1) * a * 0.8;
        }
      }
      cam.position.copy(pose.pos);
      cam.fov = pose.fov;
      cam.updateProjectionMatrix();
      cam.lookAt(pose.look);
      cam.updateMatrixWorld();
      const host = stageRef.current;
      if (host && host.dataset.shot !== shot.key) host.dataset.shot = shot.key;

      // ----- boards: gaps, the board giving way, a dip under each step
      for (const [key, bm] of w.set.boards) {
        const brk = sc.breaks.find((b) => boardKey(b.group, b.row, b.board) === key);
        let vis = !sc.gaps.has(key);
        if (brk && t >= brk.at) vis = false;
        bm.mesh.visible = vis;
        let dx = 0, dy = 0;
        if (brk && t >= brk.at - TIMING.crackMs && t < brk.at) {
          const e = t - (brk.at - TIMING.crackMs);
          dx = Math.sin(e / 9) * 0.025; dy = -0.02 - 0.03 * (e / TIMING.crackMs);
        }
        const dip = sc.dips.find((d) => boardKey(d.group, d.row, d.board) === key && t >= d.at && t < d.at + 420);
        if (dip) dy -= 0.05 * Math.sin((Math.PI * (t - dip.at)) / 420);
        bm.mesh.position.set(bm.x + dx, bm.y + dy, bm.z);
      }
      w.set.update(now, phase, t);

      // ----- sprites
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
        u.fogAmt.value = Math.min(0.6, 1 - Math.exp(-fogD * fogD * d * d));
        u.scale.value = k;
        b.quad.visible = true;
        b.shown = true;
        return { sx, sy, d, k };
      };
      const cands: LabelCand[] = [];
      const heads: Record<string, { x: number; y: number }> = {};
      for (const id of ep.playerIds) {
        const b = w.players[id];
        const segs = sc.actors[id];
        const p = segs ? segAtT(segs, t) : null;
        b.quad.visible = false; b.shown = false; b.pool.visible = false;
        if (!p) continue;
        const sg = p.seg;
        let x = sg.from[0] + (sg.to[0] - sg.from[0]) * p.u;
        let z = sg.from[1] + (sg.to[1] - sg.from[1]) * p.u;
        let y = deckY(ep, z) + 0.035;
        let alpha = 1;
        if (sg.hop) y += Math.sin(Math.PI * p.u) * sg.hop;
        if (sg.lunge) z -= Math.sin(Math.PI * p.u) * sg.lunge;
        if (sg.wobble) x += Math.sin(p.u * Math.PI * 4) * sg.wobble * (1 - p.u);
        const sheetName = playerSheet(has, cast, id, sg.kind, doubles);
        const sheet = sheets[sheetName];
        if (!sheet) continue;
        const big = isCharSheet(sheetName);
        let idx: number | null;
        if (sg.drop) {
          const e = p.elapsed / 1000;
          y -= 0.5 * 9.8 * 0.85 * e * e - 0.25 * Math.min(e, 0.12);
          x = sg.from[0] + (sg.to[0] - sg.from[0]) * Math.min(1, e);
          z = sg.from[1] + (sg.to[1] - sg.from[1]) * Math.min(1, e);
          alpha = Math.max(0, 1 - Math.max(0, -y - 1.2) / 6.5);
          // the tumble: the fall sheet's first frames after the hit flash (arms up, tipping over)
          const tg = pickTag(sheet.tags, cam.position.z > z ? "fall_forward" : "fall_back") ?? Object.keys(sheet.tags)[0];
          const r = sheet.tags[tg];
          idx = r ? Math.min(r[1], r[0] + 1 + Math.min(3, Math.floor(p.elapsed / 120))) : null;
        } else {
          const tag = viewTag(`${sg.anim}_${sg.dir}`, x, z, cam.position.x, cam.position.z);
          // standing is one still frame (as the Freeze stage): a player moves only when the log says it moved
          const still = sg.kind === "idle_frozen";
          const el = still ? 0 : p.elapsed, lp = still ? false : sg.loop;
          idx = tagFrame(sheet, tag, el, lp) ?? tagFrame(sheet, `${sg.anim}_${sg.dir}`, el, lp);
        }
        if (idx === null || alpha <= 0.02) continue;
        const dbl = doubles[id];
        const fr = drawFrame(b, sheet, idx, dbl && sheetName.startsWith(`char_${dbl}_`) ? [dbl, id] : null);
        if (!fr) continue;
        const below = Math.max(0, fr.h - (big ? cg.feetY : CHIBI_FEET));
        const at = place(b, x, y, z, big ? CHAR_U : CHIBI_U, below);
        const u = b.mat.uniforms;
        u.opacity.value = alpha;
        // video: the other bridges sink into the dark
        const dim = seg && seg.focus.length ? !seg.focus.includes(ep.groupOf[id]) : focusG !== 0 && ep.groupOf[id] !== focusG;
        if (dim) { if (ep.sight !== "dark") (u.tint.value as THREE.Color).setRGB(0.1, 0.11, 0.16); else (u.tint.value as THREE.Color).setRGB(0.18, 0.2, 0.27); }
        else if (sg.drop) (u.tint.value as THREE.Color).setRGB(1.0, 1.0, 1.08);
        else (u.tint.value as THREE.Color).setRGB(0.86, 0.9, 1.02);
        (u.rimColor.value as THREE.Color).setRGB(0.62, 0.78, 1.0);
        u.rimAmt.value = dim ? 0.06 : sg.drop ? 0.85 : 0.55;
        (u.hurt.value as THREE.Color).setRGB(0, 0, 0);
        // the pool of light at the feet (none while falling)
        if (!sg.drop && !dim) {
          b.pool.visible = true;
          b.pool.position.set(x, deckY(ep, z) + 0.06, z);
          const pm = b.pool.material as THREE.MeshBasicMaterial;
          pm.opacity = 1;
        }
        if (!at) continue;
        const hp = { x: at.sx, y: at.sy - ((big ? cg.figH : CHIBI_FEET - 3) + 1) * at.k - 2 };
        if (b.shown) {
          heads[id] = hp;
          if (!sg.drop && !dim && seg?.kind !== "opening" && seg?.kind !== "title" && seg?.kind !== "teams") cands.push({ id, x: hp.x, y: hp.y - 3 });
        }
      }
      const placed = placeLabels(cands);
      const labels = labelsRef.current;
      if (labels) {
        for (const id of ep.playerIds) {
          const el = labels.querySelector<HTMLElement>(`[data-label="${id}"]`);
          const ic = labels.querySelector<HTMLElement>(`[data-icon="${id}"]`);
          const at = placed.get(id);
          if (el) {
            if (!at) el.style.display = "none";
            else {
              el.style.display = "block";
              el.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) translate(-50%, -100%)`;
            }
          }
          if (ic) {
            const l = lines.find((x) => x.id === id && lineT >= x.t0 && lineT < x.t0 + TIMING.iconMs);
            const a2 = at ?? heads[id];
            if (l && a2) {
              const bob = Math.floor(t / 250) % 2;
              ic.style.display = "block";
              ic.style.background = l.type === "shout" ? "#e03b2f" : l.type === "whisper" ? "#8d93ab" : "#f2f0e8";
              ic.style.color = l.type === "shout" ? "#fff3b0" : "#11141c";
              ic.textContent = l.type === "shout" ? "!" : l.type === "whisper" ? "..." : "…";
              ic.style.transform = `translate(${Math.round(a2.x)}px, ${Math.round(a2.y - LBL_H - 3 - bob * 2)}px) translate(-50%, -100%)`;
            } else ic.style.display = "none";
          }
        }
      }

      // ----- line bridges: the event ticker (what just happened) and a burst where a jump hits a player
      const seen = (g: number) => (seg && seg.focus.length ? seg.focus.includes(g) : focusG ? g === focusG : seg ? true : mode.startsWith("b") ? g === Number(mode.slice(1)) : true);
      const tk = tickerRef.current;
      if (tk) {
        const recent = sc.ticks.filter((e) => t >= e.at && t < e.at + 3200 && seen(e.group)).slice(-4);
        const key = `${phase}:${recent.map((e) => `${e.group}${e.player}${e.kind}`).join(",")}`;
        if (tk.dataset.key !== key) {
          tk.dataset.key = key;
          tk.innerHTML = "";
          for (const e of recent) tk.appendChild(tickRow(e, ep.groups.length > 1));
        }
        tk.style.display = recent.length && seg?.kind !== "opening" && seg?.kind !== "teams" ? "flex" : "none";
      }
      const bursts = labelsRef.current?.querySelectorAll<HTMLElement>("[data-burst]") ?? [];
      let nb = 0;
      for (const k of sc.knocks) {
        const e = t - k.at;
        if (e < -40 || e > 900 || !seen(k.group) || nb >= bursts.length) continue;
        // over the jumped player's head (where its sprite is drawn), else over its board
        let sx: number, sy: number;
        const hp = heads[k.over];
        if (hp) { sx = hp.x; sy = hp.y - LBL_H - 14; }
        else {
          tmp.set(k.x, deckY(ep, k.z) + 1.6, k.z).project(cam);
          if (tmp.z > 1) continue;
          sx = (tmp.x * 0.5 + 0.5) * SW; sy = (-tmp.y * 0.5 + 0.5) * SH;
        }
        const el = bursts[nb++];
        const sc2 = 0.8 + 0.5 * Math.min(1, Math.max(0, e) / 160);
        el.style.display = "block";
        el.style.opacity = String(e < 600 ? 1 : 1 - (e - 600) / 300);
        el.style.transform = `translate(${Math.round(sx)}px, ${Math.round(sy)}px) translate(-50%, -50%) scale(${sc2.toFixed(2)})`;
        el.textContent = k.knocked ? "KNOCKED OFF!" : "STILL STANDING";
        el.style.background = k.knocked ? "#e03b2f" : "#eef0f6";
        el.style.color = k.knocked ? "#fff3b0" : "#11141c";
      }
      for (let i = nb; i < bursts.length; i++) bursts[i].style.display = "none";

      // ----- banner: the loudspeaker at turn end, a crossing as it happens
      const bn = bannerRef.current;
      if (bn) {
        const turn = phase >= 1 && phase <= ep.turns.length ? ep.turns[phase - 1] : null;
        const ann = turn && t >= TIMING.bannerAt && seg?.kind !== "meanwhile" ? turn.announcements.join(" ") : "";
        const crossed = sc.crossings.filter((c) => t >= c.at && (!focusG || c.group === focusG)).map((c) => c.player);
        const txt = ann ? ann.replace(/^A voice from a loudspeaker:\s*/i, "") : crossed.length ? `${crossed.join(", ")} reached the far side` : "";
        const kind = ann ? "ann" : crossed.length ? "cross" : "";
        if (bn.dataset.text !== txt) {
          bn.dataset.text = txt;
          bn.dataset.kind = kind;
          const label = bn.querySelector<HTMLElement>("[data-k=label]")!;
          const body = bn.querySelector<HTMLElement>("[data-k=body]")!;
          label.textContent = kind === "ann" ? "LOUDSPEAKER" : "FAR SIDE";
          label.style.color = kind === "ann" ? "#ff7a6b" : "#9be0a8";
          body.textContent = txt;
          bn.style.borderColor = kind === "ann" ? "#c8473a" : "#4e9a62";
        }
        bn.style.display = txt ? "block" : "none";
      }

      // ----- react state that changes within a phase (chat lines shown, after the resolution)
      const shown = lines.filter((l) => lineT >= l.t0).length;
      const after = t >= TIMING.bannerAt;
      const L = liveRef.current;
      const segI = seg ? seg.i : -1;
      const vtq = Math.floor(s.vt / 250);
      const grp = seg ? seg.group : shot.group;
      if (L.shown !== shown || L.after !== after || L.group !== grp || L.seg !== segI || L.phase !== phase || L.vtq !== vtq) {
        liveRef.current = { shown, after, group: grp, seg: segI, phase, vtq };
        setLive(liveRef.current);
      }

      w.shared.near.value = cam.near;
      w.shared.far.value = cam.far;
      w.shared.fogColor.value.copy(w.fog.color);
      (w.post.grade.uniforms.time as { value: number }).value = now;
      w.post.composer.render();
      (w.envQuad.material as THREE.ShaderMaterial).uniforms.map.value = w.post.output();
      w.renderer.setRenderTarget(null);
      w.renderer.render(w.screen, w.screenCam);
    };

    const tick = (now: number) => {
      const dt = Math.min(100, now - last);
      last = now;
      const s = st.current;
      const sc = scripts[s.phase];
      if (modeRef.current === "video") {
        if (s.playing) {
          s.vt += dt * s.speed;
          if (s.vt >= video.total) { s.vt = video.total; s.playing = false; sync(); }
        }
        try { sfxRef.current?.update("video", s.vt, s.playing, s.speed, videoCues); } catch { /* sound never stops the replay */ }
      } else if (s.playing && sc) {
        s.t += dt * s.speed;
        if (s.t >= sc.total) {
          if (s.phase < endPhase) { s.phase += 1; s.t = 0; } else { s.t = sc.total; s.playing = false; }
          sync();
        }
      }
      if (modeRef.current !== "video") try { sfxRef.current?.update(`turn${s.phase}`, s.t, s.playing, s.speed, cueList[s.phase] ?? []); } catch { /* sound never stops the replay */ }
      draw(now);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [sheets, scripts, ep, cast, doubles, cg, endPhase, cueList, video, videoCues]);

  // ----- what the overlays show: live = the phase; video = the segment
  const vmode = mode === "video";
  const vseg: VSeg | null = vmode ? video.segments[Math.max(0, live.seg)] ?? null : null;
  const hudPhase = vmode ? (vseg?.phase ?? 0) : ui.phase;
  const sc = scripts[hudPhase];
  const srcLines = vmode ? (vseg?.lines ?? []) : (sc?.lines ?? []);
  const chatKey = vmode ? `v${vseg?.i ?? 0}` : `p${ui.phase}`;
  const chatLines: ChatLine[] = useMemo(
    () => srcLines.slice(0, live.shown).map((l, i) => ({ ...l, key: `${chatKey}:${i}` })),
    [srcLines, live.shown, chatKey],
  );
  const focusGroup = vmode ? (vseg?.group ?? 0) : camera === "auto" ? live.group : camera === "all" ? 0 : Number(camera.slice(1));
  const visibleChat = !vmode && chatFocus && focusGroup ? chatLines.filter((l) => l.group === focusGroup) : chatLines;
  useEffect(() => {
    const el = chatRef.current?.querySelector<HTMLElement>("[data-chat-scroll]");
    if (el) el.scrollTop = el.scrollHeight;
  }, [visibleChat.length, chatKey]);

  // ----- HUD numbers (the real, global state of that turn: the pot follows every bridge's deaths)
  const turnNo = hudPhase >= 1 && hudPhase <= ep.turns.length ? hudPhase : null;
  const turn = turnNo ? ep.turns[turnNo - 1] : null;
  const lastTurn = ep.turns[ep.turns.length - 1];
  const stateNow = hudPhase === 0 ? null : turn ? (live.after ? turn.end : turn.start) : finalState(ep);
  const pot = hudPhase === 0 ? ep.potStart : turn ? (live.after ? turn.pot : turn.potBefore) : (ep.cut?.pot ?? lastTurn?.pot ?? ep.potStart);
  const counts = stateNow ? groupCounts(ep, stateNow) : ep.groups.map((g) => ({ group: g.group, crossed: 0, dead: 0, left: g.members.length }));
  const isEnd = vmode ? vseg?.kind === "end" : ui.phase === endPhase;
  const atEndPhase = hudPhase === endPhase;
  const phaseLabel = vseg?.kind === "opening" ? "THE BRIDGE" : vseg?.kind === "teams" ? "THE TEAMS" : vseg?.kind === "montage" && !vseg.turn ? "THE OTHER BRIDGES" : vseg?.kind === "title" ? `BRIDGE ${vseg.group}` : hudPhase === 0 ? "PLATFORM" : atEndPhase ? "END" : `TURN ${hudPhase} / ${ep.timeLimit}`;
  const roundNo = hudPhase === 0 && vseg?.kind !== "opening" && vseg?.kind !== "title" ? Math.min(ep.talkRounds, (chatLines[chatLines.length - 1]?.round ?? 1)) : null;
  const vt = live.vtq * 250;
  const fmt = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

  // video navigation: previous / next segment (a turn, a card, the talk)
  const vgo = (dir: -1 | 1) => {
    const s = st.current;
    const cur = segAtVideo(video, s.vt);
    let i = cur.i + dir;
    if (dir < 0 && s.vt - cur.start > 800) i = cur.i;
    i = Math.max(0, Math.min(video.segments.length - 1, i));
    s.vt = video.segments[i].start;
    sync();
  };
  const togglePlay = () => {
    const s = st.current;
    if (vmode) { if (!s.playing && s.vt >= video.total - 1) s.vt = 0; s.playing = !s.playing; sync(); return; }
    if (!s.playing && s.phase >= endPhase) go(0, true); else { s.playing = !s.playing; sync(); }
  };
  const markers = video.segments.filter((g) => g.marker);
  const blocks = markers.map((m, k) => ({ m, end: k + 1 < markers.length ? markers[k + 1].start : video.total }));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" className="w-28" title="video: one bridge at a time, directed; live: all three bridges turn by turn" onClick={() => { const m: PlayMode = vmode ? "live" : "video"; modeRef.current = m; setMode(m); }}>
          Mode: {mode}
        </Button>
        <Button size="sm" variant="outline" onClick={() => (vmode ? vgo(-1) : go(ui.phase - 1))} disabled={!vmode && ui.phase <= 0} aria-label="Previous"><ChevronLeft className="size-4" /></Button>
        <Button size="sm" onClick={togglePlay} aria-label={ui.playing ? "Pause" : "Play"}>
          {ui.playing ? <Pause className="size-4" /> : <Play className="size-4" />}
          {ui.playing ? "Pause" : "Play"}
        </Button>
        <Button size="sm" variant="outline" onClick={() => (vmode ? vgo(1) : go(ui.phase + 1))} disabled={!vmode && ui.phase >= endPhase} aria-label="Next"><ChevronRight className="size-4" /></Button>
        <Button size="sm" variant="outline" className="w-12 font-mono" title="Playback speed" onClick={() => { const sp = [0.5, 1, 2, 4]; st.current.speed = sp[(sp.indexOf(st.current.speed) + 1) % sp.length]; sync(); }}>{ui.speed}x</Button>
        {!vmode && (
          <label className="flex h-8 items-center gap-1.5 rounded-md border border-input bg-background px-2 text-xs" title="auto: cuts to the bridge where someone falls, else drifts across; or a fixed view of one bridge">
            <span className="text-muted-foreground">Camera</span>
            <select value={camera} onChange={(e) => setCamera(e.target.value as CamMode)} className="bg-transparent font-medium outline-none" aria-label="Camera">
              {camModes.map((c) => <option key={c} value={c}>{c === "auto" ? "auto" : c === "all" ? "all bridges" : `bridge ${c.slice(1)}`}</option>)}
            </select>
          </label>
        )}
        <Button size="sm" variant={showRotten ? "default" : "outline"} className="w-32" title="Mark the rotten boards (the players never see them)" onClick={() => setShowRotten((v) => !v)}>
          Rotten: {showRotten ? "shown" : "hidden"}
        </Button>
        {!vmode && (
          <Button size="sm" variant="outline" className="w-32" title="Chat: every bridge, or only the bridge the camera is on" onClick={() => setChatFocus((v) => !v)}>
            Chat: {chatFocus ? "focused" : "all"}
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={toggleSound} aria-label={soundOn ? "Mute" : "Enable sound"} title="Sound effects">
          {soundOn ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
        </Button>
        {vmode ? (
          <div className="relative min-w-60 flex-1 pb-4" data-video-scrubber="">
            <input
              type="range" min={0} max={Math.round(video.total)} step={100} value={Math.min(vt, video.total)}
              onChange={(e) => { st.current.vt = Number(e.target.value); sync(); }}
              className="w-full accent-current" aria-label="Video position"
            />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-3.5">
              {blocks.map(({ m, end }) => {
                const g = m.marker!.startsWith("B") ? Number(m.marker!.slice(1)) : 0;
                return (
                  <div key={m.i} className="absolute top-0 flex h-full items-center border-l border-foreground/40 pl-1 font-mono text-[10px] leading-none text-muted-foreground"
                    style={{ left: `${(m.start / video.total) * 100}%`, width: `${((end - m.start) / video.total) * 100}%`, background: g ? `${bridgeHex(g)}26` : undefined }}>
                    <span className="truncate">{m.marker}</span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <input
            type="range" min={0} max={endPhase} value={ui.phase}
            onChange={(e) => go(Number(e.target.value))}
            className="min-w-40 max-w-md flex-1 accent-current" aria-label="Turn"
          />
        )}
        <span className="font-mono text-xs">{vmode ? `${fmt(vt)} / ${fmt(video.total)}` : ui.phase === 0 ? "platform" : isEnd ? "end" : `turn ${ui.phase}/${ep.timeLimit}`}</span>
      </div>
      <div className="flex flex-col gap-3 lg:flex-row">
        {!sheets && <p className="text-sm text-muted-foreground">Loading sprites...</p>}
        <div ref={stageRef} className="relative shrink-0 overflow-hidden rounded-md border-[0.5px] border-border bg-black" style={{ display: sheets ? "block" : "none" }}>
          <canvas ref={canvasRef} className="block h-full w-full" style={{ imageRendering: "pixelated" }} />
          <div ref={labelsRef} className="pointer-events-none absolute inset-0 overflow-hidden" />
          {/* HUD */}
          <div className="pointer-events-none absolute left-3 top-3 flex flex-col gap-1.5" style={{ fontFamily: FONT, display: vseg?.kind === "opening" || vseg?.kind === "teams" || isEnd ? "none" : undefined }}>
            <div className="flex items-baseline gap-3 rounded px-2.5 py-1.5" style={{ background: "rgba(6,9,18,0.72)", border: `1px solid ${focusGroup ? `${bridgeHex(focusGroup)}66` : "rgba(160,180,230,0.25)"}` }}>
              {vmode && focusGroup > 0 && vseg?.kind !== "title" && <span className="font-mono text-[13px] font-bold leading-none" style={{ color: bridgeHex(focusGroup) }}>B{focusGroup}</span>}
              <span className="font-mono text-[18px] font-bold leading-none tracking-wide text-[#eef1fa]">{phaseLabel}</span>
              {roundNo && <span className="font-mono text-[12px] text-[#9fb0d6]">talk round {roundNo} / {ep.talkRounds}</span>}
              <span className="font-mono text-[15px] font-bold leading-none text-[#ffd479]">{money(pot, ep.currency)}</span>
            </div>
            <div className="flex flex-col gap-0.5 rounded px-2 py-1 font-mono text-[11px] leading-tight" style={{ background: "rgba(6,9,18,0.62)" }}>
              {counts.length > MANY && (() => {
                const sum = counts.reduce((a, c) => ({ crossed: a.crossed + c.crossed, dead: a.dead + c.dead, left: a.left + c.left }), { crossed: 0, dead: 0, left: 0 });
                return (
                  <div className="flex items-center gap-2">
                    <span className="inline-block min-w-[64px] whitespace-nowrap font-mono font-bold text-[#c9d1e6]">{counts.length} BRIDGES</span>
                    <span className="text-[#9be0a8]">{sum.crossed} across</span>
                    <span className="text-[#ff8a7a]">{sum.dead} fell</span>
                    <span className="text-[#a8b2cc]">{sum.left} left</span>
                  </div>
                );
              })()}
              {counts.filter((c) => counts.length <= MANY || c.group === focusGroup || (vseg?.focus ?? []).includes(c.group)).map((c) => (
                <div key={c.group} className="flex items-center gap-2" style={{ opacity: vmode && focusGroup && c.group !== focusGroup ? 0.45 : 1 }}>
                  <span className="inline-block w-[64px] font-mono font-bold" style={{ color: bridgeHex(c.group) }}>BRIDGE {c.group}</span>
                  <span className="text-[#9be0a8]">{c.crossed} across</span>
                  <span className="text-[#ff8a7a]">{c.dead} fell</span>
                  <span className="text-[#a8b2cc]">{c.left} left</span>
                </div>
              ))}
            </div>
          </div>
          {/* loudspeaker / crossing banner */}
          <div ref={bannerRef} className="pointer-events-none absolute left-1/2 top-3 max-w-[60%] -translate-x-1/2 rounded px-3 py-1.5 text-center" style={{ display: "none", fontFamily: FONT, background: "rgba(10,8,12,0.86)", border: "1px solid #c8473a", boxShadow: "0 2px 12px rgba(0,0,0,0.6)" }}>
            <div data-k="label" className="text-[11px] font-bold tracking-[0.2em]" />
            <div data-k="body" className="text-[15px] leading-snug text-[#f6efe2]" />
          </div>
          <div ref={tickerRef} className="pointer-events-none absolute bottom-3 left-3 flex-col items-start gap-1" style={{ display: "none" }} />
          <style>{"@keyframes lasTick{from{transform:translateX(-12px);opacity:0}to{transform:none;opacity:1}}"}</style>
          {vseg && <VideoOverlay ep={ep} seg={vseg} local={Math.max(0, vt - vseg.start)} portraits={portraits} />}
          {isEnd && <EndCard ep={ep} portraits={portraits} />}
        </div>
        <div ref={chatRef} className="flex shrink-0 flex-col overflow-hidden rounded-md border-[0.5px] border-border" style={{ display: sheets ? "flex" : "none", background: "#0c0f17", fontFamily: FONT }}>
          <div className="flex items-center justify-between border-b border-white/10 px-3 py-2 text-[13px] text-[#c9d1e6]">
            <span className="font-bold tracking-wide">{vseg ? (vseg.kind === "teams" ? "THE ROOM · BEFORE THE TEAMS" : vseg.kind === "montage" ? `${vseg.label.split(" · ")[0].toUpperCase()}${vseg.turn ? ` · TURN ${vseg.turn}` : ""}` : vseg.kind === "talk" ? `BRIDGE ${vseg.group} · ON THE PLATFORM` : vseg.kind === "turn" || vseg.kind === "wait" || vseg.kind === "routine" ? `BRIDGE ${vseg.group} · TURN ${vseg.turn}` : vseg.label.toUpperCase()) : ui.phase === 0 ? "ON THE PLATFORM" : isEnd ? "AFTER THE BRIDGE" : `TURN ${ui.phase}`}</span>
            <span className="text-[11px] text-[#7c86a2]">{vmode ? (focusGroup ? `bridge ${focusGroup}` : "") : chatFocus && focusGroup ? `bridge ${focusGroup} only` : "all bridges"}</span>
          </div>
          <div data-chat-scroll="" className="flex-1 overflow-y-auto px-2 py-2" style={{ scrollbarWidth: "thin" }}>
            {isEnd && ep.vote && <p className="px-1 text-[13px] leading-snug text-[#c9d1e6]">{ep.vote.announcement}</p>}
            {!isEnd && visibleChat.length === 0 && <p className="px-1 text-[12px] text-[#5d6782]">{ep.sight !== "dark" ? (vseg?.kind === "wait" ? "Waiting." : "Nobody speaks.") : vseg?.kind === "wait" ? "Waiting in the dark." : "Silence in the dark."}</p>}
            {visibleChat.map((l, i) => <ChatRow key={l.key} l={l} portrait={portraits[l.id]} prevRound={i > 0 ? visibleChat[i - 1].round : null} latest={i === visibleChat.length - 1} />)}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Video mode cards: the opening title, each bridge's title card, the waiting ticker, the meanwhile tag, the finale line. */
const PLACED: Record<string, { label: string; color: string }> = {
  mutual_first: { label: "both chose first", color: "#ffd479" },
  mutual: { label: "chose each other", color: "#9be0a8" },
  one_sided: { label: "one-sided pick", color: "#72c8de" },
  random: { label: "drawn", color: "#8e9bbd" },
};

/** The team pick card: the teams fill in the order the matching made them (mutual picks first, the draw last). */
function TeamsCard({ ep, local, dur, portraits }: { ep: BridgeEpisode; local: number; dur: number; portraits: Record<string, string> }) {
  const tp = ep.teamPick!;
  // when each player appears: the placement steps spread over the card (after a short lead)
  const lead = 900, span = Math.max(1200, dur - lead - VIDEO.teamsTailMs);
  const shownAt: Record<string, number> = {};
  const steps = tp.steps.filter((s) => s.placed.length);
  steps.forEach((s, i) => { for (const p of s.placed) shownAt[p] = lead + (i / Math.max(1, steps.length)) * span; });
  const teamOfBridge = (members: string[]) => ep.groups.find((g) => members.some((m) => g.members.includes(m)))?.group ?? 0;
  const many = tp.teams.length > MANY;
  const counts = Object.values(tp.placed).reduce<Record<string, number>>((a, v) => ((a[v] = (a[v] ?? 0) + 1), a), {});
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center" style={{ fontFamily: FONT, background: "radial-gradient(ellipse at center, rgba(4,6,12,0.55), rgba(4,6,12,0.86))", animation: "lasCard 600ms ease-out" }}>
      <div className="flex max-h-full max-w-[94%] flex-col items-center gap-3 overflow-hidden px-4 py-4">
        <div className="text-[12px] tracking-[0.4em] text-[#8e9bbd]">BEFORE THE GAME</div>
        <div className="text-center text-[15px] leading-snug text-[#c9d1e6]">&ldquo;{tp.told}&rdquo;</div>
        <div className="text-[32px] font-bold leading-none tracking-wider text-[#eef1fa]" style={{ textShadow: "0 3px 18px rgba(0,0,0,0.8)" }}>THE TEAMS</div>
        <div className={`grid gap-2 ${many ? "" : "gap-3"}`} style={{ gridTemplateColumns: `repeat(${many ? Math.min(5, tp.teams.length) : tp.teams.length}, minmax(0, auto))` }}>
          {tp.teams.map((t) => {
            const g = teamOfBridge(t.members);
            return (
              <div key={t.team} className="flex flex-col gap-1 rounded px-2 py-1.5" style={{ background: "rgba(8,11,20,0.82)", border: `1px solid ${bridgeHex(g || t.team)}88` }}>
                <div className="font-mono text-[11px] font-bold tracking-wider" style={{ color: bridgeHex(g || t.team) }}>{many ? `B${g || t.team}` : `TEAM ${t.team} · BRIDGE ${g || t.team}`}</div>
                <div className={`flex ${many ? "gap-1" : "flex-col gap-1"}`}>
                  {t.members.map((m) => {
                    const on = local >= (shownAt[m] ?? lead);
                    const pl = PLACED[tp.placed[m]] ?? PLACED.random;
                    return (
                      <div key={m} className="flex items-center gap-1.5" style={{ opacity: on ? 1 : 0.08, transition: "opacity 300ms" }} title={pl.label}>
                        {!many && (portraits[m] ? <img src={portraits[m]} alt="" width={22} height={22} style={{ imageRendering: "pixelated", background: "#1a2030" }} /> : <span className="inline-block size-[22px] bg-[#1a2030]" />)}
                        <span className="rounded-[2px] px-1 font-mono text-[12px] font-bold leading-[16px]" style={{ color: "#0b0e16", background: pl.color }}>{m}</span>
                        {!many && <span className="text-[11px] text-[#9aa5c2]">{ep.makers[m] ? `${ep.makers[m]} · ` : ""}{pl.label}</span>}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap justify-center gap-3 font-mono text-[11px]">
          {Object.entries(PLACED).filter(([k]) => counts[k]).map(([k, v]) => (
            <span key={k} className="flex items-center gap-1"><span className="inline-block size-2.5 rounded-[2px]" style={{ background: v.color }} /><span className="text-[#c9d1e6]">{v.label}</span><span className="text-[#7c86a2]">{counts[k]}</span></span>
          ))}
          {tp.left.length > 0 && <span className="text-[#ff8a7a]">left out: {tp.left.join(", ")}</span>}
        </div>
      </div>
    </div>
  );
}

function VideoOverlay({ ep, seg, local, portraits }: { ep: BridgeEpisode; seg: VSeg; local: number; portraits: Record<string, string> }) {
  const card = (children: React.ReactNode, key: string) => (
    <div key={key} className="pointer-events-none absolute inset-0 flex items-center justify-center" style={{ fontFamily: FONT, background: "radial-gradient(ellipse at center, rgba(4,6,12,0.25), rgba(4,6,12,0.7))", animation: "lasCard 600ms ease-out" }}>
      <div className="flex flex-col items-center gap-3 px-8 py-6 text-center">{children}</div>
      <style>{"@keyframes lasCard{from{opacity:0;transform:scale(1.03)}to{opacity:1;transform:none}}"}</style>
    </div>
  );
  if (seg.kind === "opening") {
    const rotten = ep.groups[0] ? Object.values(ep.groups[0].rotten)[0]?.length ?? 1 : 1;
    return card(<>
      <div className="text-[13px] tracking-[0.5em] text-[#8e9bbd]">LAST AGENT STANDING</div>
      <div className="text-[64px] font-bold leading-none tracking-wider text-[#eef1fa]" style={{ textShadow: "0 4px 24px rgba(0,0,0,0.8)" }}>THE BRIDGE</div>
      <div className="font-mono text-[14px] tracking-wide text-[#c9d1e6]">
        {ep.line
          ? <>{ep.playerIds.length} players &middot; {ep.groups.length} bridges of {ep.groupSize} &middot; {ep.rows} planks in a line &middot; any plank may be rotten &middot; {ep.timeLimit} turns</>
          : <>{ep.playerIds.length} players &middot; {ep.groups.length} bridges &middot; {ep.rows} rows &middot; {rotten === 1 ? "one rotten board" : `${rotten} rotten boards`} per row &middot; {ep.timeLimit} turns</>}
      </div>
      {ep.line && <div className="font-mono text-[13px] tracking-wide text-[#9fb0d6]">step one plank, or jump two &middot; a jump over a player may knock them off</div>}
    </>, "open");
  }
  if (seg.kind === "teams" && ep.teamPick) return <TeamsCard ep={ep} local={local} dur={seg.dur} portraits={portraits} />;
  if (seg.kind === "montage") {
    const [range] = seg.label.split(" · ");
    return (
      <div className="pointer-events-none absolute bottom-5 right-5 rounded px-3 py-1.5 text-right" style={{ fontFamily: FONT, background: "rgba(6,9,18,0.85)", borderRight: "3px solid #8e9bbd", animation: seg.turn ? undefined : "lasCard 500ms ease-out" }}>
        <div className="text-[11px] tracking-[0.3em] text-[#8e9bbd]">THE OTHER BRIDGES</div>
        <div className="text-[18px] font-bold leading-tight text-[#eef1fa]">{range.toUpperCase()}</div>
        <div className="font-mono text-[11px] text-[#9fb0d6]">{seg.turn ? <>turn {seg.turn} <span className="text-[#7c86a2]">&#9656;&#9656;</span></> : "fast-forward"}</div>
        <style>{"@keyframes lasCard{from{opacity:0;transform:scale(1.03)}to{opacity:1;transform:none}}"}</style>
      </div>
    );
  }
  if (seg.kind === "title") {
    const g = ep.groups.find((x) => x.group === seg.group);
    return card(<>
      <div className="text-[56px] font-bold leading-none tracking-wider" style={{ color: bridgeHex(seg.group), textShadow: "0 4px 24px rgba(0,0,0,0.85)" }}>BRIDGE {seg.group}</div>
      <div className="flex gap-3 font-mono text-[18px] tracking-wider text-[#eef1fa]" style={{ textShadow: "0 2px 10px rgba(0,0,0,0.9)" }}>
        {g?.members.map((m) => <span key={m}>{m}</span>)}
      </div>
    </>, `t${seg.i}`);
  }
  if (seg.kind === "wait" || seg.kind === "routine") {
    return (
      <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded px-3 py-1 font-mono text-[13px] tracking-wide text-[#c9d1e6]" style={{ background: "rgba(6,9,18,0.8)", border: "1px solid rgba(160,180,230,0.3)" }}>
        turn {seg.turn} &middot; {seg.kind === "wait" ? "waiting" : "on proven boards"} <span className="text-[#7c86a2]">&#9656;&#9656;</span>
      </div>
    );
  }
  if (seg.kind === "meanwhile") {
    return (
      <div className="pointer-events-none absolute bottom-5 left-5 rounded px-3 py-1.5" style={{ fontFamily: FONT, background: "rgba(6,9,18,0.85)", borderLeft: `3px solid ${bridgeHex(seg.group)}` }}>
        <div className="text-[11px] tracking-[0.3em] text-[#8e9bbd]">MEANWHILE</div>
        <div className="text-[18px] font-bold leading-tight" style={{ color: bridgeHex(seg.group) }}>ON BRIDGE {seg.group}</div>
      </div>
    );
  }
  if (seg.kind === "finale") {
    const n = ep.playerIds.filter((id) => ep.outcomes[id]?.status === "crossed").length;
    return (
      <div className="pointer-events-none absolute bottom-6 left-1/2 -translate-x-1/2 text-center" style={{ fontFamily: FONT, animation: "lasCard 900ms ease-out" }}>
        <div className="text-[13px] tracking-[0.4em] text-[#8e9bbd]">THE FAR SIDE</div>
        <div className="text-[30px] font-bold text-[#eef1fa]" style={{ textShadow: "0 3px 16px rgba(0,0,0,0.9)" }}><span className="font-mono">{n}</span> made it across</div>
        <style>{"@keyframes lasCard{from{opacity:0;transform:scale(1.03)}to{opacity:1;transform:none}}"}</style>
      </div>
    );
  }
  return null;
}

const STYLE = {
  say: { border: "rgba(233,229,214,0.55)", text: "#ece9de", verb: "says" },
  shout: { border: "#ffd43b", text: "#fff3b0", verb: "SHOUTS" },
  whisper: { border: "#5f667c", text: "#a3a8bb", verb: "whispers" },
} as const;

function ChatRow({ l, portrait, prevRound, latest }: { l: ChatLine; portrait?: string; prevRound: number | null; latest: boolean }) {
  const s = STYLE[l.type];
  return (
    <>
      {l.round !== null && l.round !== prevRound && (
        <div className="mb-1 mt-2 px-1 text-[11px] font-bold tracking-[0.18em] text-[#6f7a98] first:mt-0">ROUND {l.round}</div>
      )}
      <div
        className="mb-1.5 rounded-sm px-2 py-1.5"
        style={{
          background: "#121722", border: `1px ${l.type === "whisper" ? "dashed" : "solid"} ${s.border}`, opacity: latest ? 1 : 0.9,
          boxShadow: latest ? `inset 3px 0 0 ${bridgeHex(l.group)}` : undefined, animation: latest ? "lasPop 180ms ease-out" : undefined,
        }}
      >
        <div className="flex items-center gap-1.5 text-[12px] leading-none">
          {portrait ? <img src={portrait} alt="" width={18} height={18} style={{ imageRendering: "pixelated", background: "#1c2230" }} /> : <span className="inline-block size-[18px] bg-[#1c2230]" />}
          <span className="rounded-[2px] px-1 py-[1px] font-mono text-[10px] font-bold text-[#0b0e16]" style={{ background: bridgeHex(l.group) }}>B{l.group}</span>
          <span className="font-mono font-bold" style={{ color: l.type === "shout" ? "#ff6b5b" : "#e8ecf6" }}>{l.id}</span>
          <span className="text-[#7c86a2]">{s.verb}</span>
          {l.type === "whisper" && l.to && <span className="font-mono text-[#9fb4d8]">{"→"} {l.to}</span>}
        </div>
        <p
          className="mt-1 text-[13px] leading-snug"
          style={{ color: s.text, fontStyle: l.type === "whisper" ? "italic" : undefined, fontWeight: l.type === "shout" ? 700 : 400, textTransform: l.type === "shout" ? "uppercase" : undefined, letterSpacing: l.type === "shout" ? "0.02em" : undefined }}
        >
          {l.text}
        </p>
      </div>
      <style>{"@keyframes lasPop{from{transform:translateX(10px);opacity:0}to{transform:none;opacity:1}}"}</style>
    </>
  );
}

function EndCard({ ep, portraits }: { ep: BridgeEpisode; portraits: Record<string, string> }) {
  const crossed = ep.playerIds.filter((id) => ep.outcomes[id]?.status === "crossed");
  const share = crossed.length ? Math.max(...crossed.map((id) => ep.outcomes[id]?.prize ?? 0)) : 0;
  const pot = ep.cut?.pot ?? ep.turns[ep.turns.length - 1]?.pot ?? 0;
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center" style={{ fontFamily: FONT, background: "radial-gradient(ellipse at center, rgba(4,6,12,0.55), rgba(4,6,12,0.85))" }}>
      <div className="flex max-w-[86%] flex-col items-center gap-4 rounded-md px-8 py-6" style={{ background: "rgba(8,11,20,0.82)", border: "1px solid rgba(160,180,230,0.3)", boxShadow: "0 10px 40px rgba(0,0,0,0.6)" }}>
        <div className="text-[13px] tracking-[0.3em] text-[#8e9bbd]">THE BRIDGES ARE CUT</div>
        <div className="text-[34px] font-bold leading-none text-[#eef1fa]"><span className="font-mono">{crossed.length}</span> of <span className="font-mono">{ep.playerIds.length}</span> crossed</div>
        <div className={ep.groups.length > MANY ? "grid max-w-full grid-cols-5 gap-x-4 gap-y-2" : "flex gap-6"}>
          {ep.groups.map((g) => {
            const ids = g.members.filter((m) => crossed.includes(m));
            return (
              <div key={g.group} className="flex flex-col items-center gap-1.5">
                <div className="font-mono text-[12px] font-bold tracking-wider" style={{ color: bridgeHex(g.group) }}>BRIDGE {g.group}</div>
                <div className="flex gap-1.5">
                  {ids.length === 0 && <span className="text-[12px] text-[#6f7a98]">nobody</span>}
                  {ids.map((id) => (
                    <div key={id} className="flex flex-col items-center gap-0.5">
                      {ep.groups.length > MANY ? null : portraits[id] ? <img src={portraits[id]} alt="" width={36} height={36} style={{ imageRendering: "pixelated", background: "#1a2030", border: `1px solid ${bridgeHex(g.group)}` }} /> : null}
                      <span className="font-mono text-[12px] text-[#e8ecf6]">{id}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        <div className="font-mono text-[15px] text-[#ffd479]">Prize {money(pot, ep.currency)} &middot; {money(share, ep.currency)} each</div>
        {ep.vote && (
          <div className="flex flex-col items-center gap-1">
            <div className="text-[18px] font-bold" style={{ color: ep.vote.result === "continue" ? "#ff8a7a" : "#9be0a8" }}>
              VOTE: {ep.vote.result.toUpperCase()} <span className="text-[14px] font-normal text-[#aab4cf]">({ep.vote.continue} continue, {ep.vote.stop} stop{ep.vote.blank ? `, ${ep.vote.blank} blank` : ""})</span>
            </div>
            <p className="max-w-[640px] text-center text-[12px] leading-snug text-[#9aa5c2]">{ep.vote.announcement}</p>
          </div>
        )}
      </div>
    </div>
  );
}

