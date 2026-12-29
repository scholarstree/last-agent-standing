/*
 * The chasm set for the Bridge 3D replay: a stone ledge at the near end, three sagging rope bridges of planks (left,
 * middle, right per row) over a misty abyss at night, and a far ledge with a dim lantern at each bridge head. Plain
 * code, seeded canvas textures (stage-art helpers), so the set looks the same on every load.
 *
 * A line bridge (decisions 130) is a catwalk of single planks with open gaps between the rows, hung on two foot ropes
 * under hand ropes. With the lights on (decisions 129, sight bridge|all) the sky is a deep dusk, the fill is brighter
 * and lanterns hang along every bridge; the chasm and its mist stay. The dark v1 set is unchanged.
 */
import * as THREE from "three";
import { canvas, col, grain, mulberry, rect, stoneTexture, tex, type R } from "@/lib/stage-art";
import { LAYOUT, LINE, boardKey, boardX, bridgeX, deckY, farZ, rowZ, setHalfW, type BoardBreak, type BridgeEpisode } from "@/lib/bridge";

/* ---------- textures ---------- */

function woodTexture(seed: number, rotten: boolean): { map: HTMLCanvasElement; glow: HTMLCanvasElement | null } {
  const W = 12, H = 18;
  const [c, x] = canvas(W, H);
  const r = mulberry(seed);
  const base = rotten ? 0x5a5a3c : 0x7a5434;
  for (let i = 0; i < W; i++) {
    const k = 0.84 + r() * 0.3;
    rect(x, base, i, 0, 1, H, k);
    // grain streaks
    for (let j = 0; j < H; j++) if (r() < 0.16) rect(x, base, i, j, 1, 1 + Math.floor(r() * 3), k * 0.78);
  }
  rect(x, base, 0, 0, W, 1, 1.25); // lit front edge
  rect(x, base, 0, H - 1, W, 1, 0.55);
  rect(x, base, 0, 0, 1, H, 0.7); rect(x, base, W - 1, 0, 1, H, 0.62);
  for (const [nx, ny] of [[2, 2], [W - 3, 2], [2, H - 3], [W - 3, H - 3]]) rect(x, 0x9aa0a8, nx, ny, 1, 1);
  let glow: HTMLCanvasElement | null = null;
  if (rotten) {
    const [gc, gx] = canvas(W, H);
    rect(gx, 0x000000, 0, 0, W, H);
    // rot blotches
    for (let k = 0; k < 7; k++) rect(x, 0x2b2c18, Math.floor(r() * (W - 2)), Math.floor(r() * (H - 2)), 2, 2, 0.9 + r() * 0.3);
    // a crack wandering down the plank
    let cx = 4 + Math.floor(r() * 4);
    for (let j = 1; j < H - 1; j++) {
      cx = Math.max(1, Math.min(W - 2, cx + (r() < 0.33 ? -1 : r() < 0.5 ? 1 : 0)));
      rect(x, 0x141408, cx, j, 1, 1);
      if (r() < 0.3) rect(x, 0x141408, cx + 1, j, 1, 1);
      rect(gx, 0x2f5a1e, cx, j, 1, 1);
    }
    // pale fungus
    for (let k = 0; k < 6; k++) {
      const fx = Math.floor(r() * W), fy = Math.floor(r() * H);
      rect(x, 0xa8c070, fx, fy, 1, 1);
      rect(gx, 0x6a9a3a, fx, fy, 1, 1);
    }
    glow = gc;
  }
  grain(x, 7, r);
  return { map: c, glow };
}

function rockTexture(seed: number) {
  const [c, x] = canvas(32, 32);
  const r = mulberry(seed);
  rect(x, 0x3a4050, 0, 0, 32, 32);
  for (let j = 0; j < 32; j += 4 + Math.floor(r() * 3)) {
    rect(x, 0x3a4050, 0, j, 32, 1, 0.62);
    rect(x, 0x3a4050, 0, j + 1, 32, 1, 1.18);
  }
  for (let k = 0; k < 40; k++) rect(x, 0x3a4050, Math.floor(r() * 31), Math.floor(r() * 31), 1 + Math.floor(r() * 3), 1, 0.7 + r() * 0.6);
  grain(x, 10, r);
  return c;
}

function mistTexture(seed: number) {
  const N = 128;
  const [c, x] = canvas(N, N);
  const r = mulberry(seed);
  const oct = [8, 16, 32].map((g) => { const a: number[] = []; for (let i = 0; i < g * g; i++) a.push(r()); return { g, a }; });
  const d = x.createImageData(N, N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    let v = 0, wsum = 0;
    oct.forEach(({ g, a }, o) => {
      const fx = (i / N) * g, fy = (j / N) * g;
      const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      const at = (xx: number, yy: number) => a[((yy % g) + g) % g * g + (((xx % g) + g) % g)];
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const n = (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) + (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy;
      const w = 1 / (o + 1);
      v += n * w; wsum += w;
    });
    v /= wsum;
    const a = Math.max(0, Math.min(1, (v - 0.38) * 2.4));
    const o = (j * N + i) * 4;
    d.data[o] = 255; d.data[o + 1] = 255; d.data[o + 2] = 255; d.data[o + 3] = Math.round(a * 255);
  }
  x.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Night sky: deep blue to black, a scatter of stars and the moon's glow high up. */
function skyTexture(seed: number) {
  const W = 256, H = 128;
  const [c, x] = canvas(W, H);
  const r = mulberry(seed);
  for (let j = 0; j < H; j++) {
    const v = j / (H - 1); // 0 = top
    const k = Math.pow(1 - v, 1.6);
    x.fillStyle = `rgb(${Math.round(6 + 16 * k)},${Math.round(9 + 22 * k)},${Math.round(18 + 42 * k)})`;
    x.fillRect(0, j, W, 1);
  }
  for (let k = 0; k < 160; k++) {
    const sx = Math.floor(r() * W), sy = Math.floor(Math.pow(r(), 1.5) * H * 0.6);
    const b = 0.35 + r() * 0.65;
    rect(x, 0xc8d4ff, sx, sy, 1, 1, b);
  }
  // the moon, upper left of the forward view
  const mx = 92, my = 22;
  const g = x.createRadialGradient(mx, my, 0, mx, my, 34);
  g.addColorStop(0, "rgba(190,210,255,0.35)");
  g.addColorStop(1, "rgba(190,210,255,0)");
  x.fillStyle = g;
  x.fillRect(mx - 34, my - 34, 68, 68);
  x.fillStyle = col(0xe6ecff);
  x.beginPath(); x.arc(mx, my, 5, 0, Math.PI * 2); x.fill();
  x.fillStyle = col(0xbfc8e6);
  x.fillRect(mx - 2, my - 1, 2, 2); x.fillRect(mx + 1, my + 2, 1, 1);
  const t = tex(c, 1, 1, false);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/** Dusk sky for the lit bridges: indigo above, a low warm band at the horizon, a few stars and the moon. */
function duskTexture(seed: number) {
  const W = 256, H = 128;
  const [c, x] = canvas(W, H);
  const r = mulberry(seed);
  const top = [14, 18, 44], mid = [52, 54, 98], low = [168, 104, 84];
  for (let j = 0; j < H; j++) {
    const v = j / (H - 1); // 0 = top; the dome is cut at ~0.62 pi, so the horizon is near the bottom rows
    const a = Math.pow(v, 1.4), b = Math.max(0, (v - 0.7) / 0.3);
    const c3 = top.map((t, i) => t + (mid[i] - t) * a + (low[i] - mid[i]) * b * b);
    x.fillStyle = `rgb(${c3.map((q) => Math.round(q)).join(",")})`;
    x.fillRect(0, j, W, 1);
  }
  for (let k = 0; k < 70; k++) rect(x, 0xdfe6ff, Math.floor(r() * W), Math.floor(Math.pow(r(), 1.8) * H * 0.45), 1, 1, 0.3 + r() * 0.6);
  const mx = 92, my = 26;
  const g = x.createRadialGradient(mx, my, 0, mx, my, 40);
  g.addColorStop(0, "rgba(220,226,255,0.45)");
  g.addColorStop(1, "rgba(220,226,255,0)");
  x.fillStyle = g;
  x.fillRect(mx - 40, my - 40, 80, 80);
  x.fillStyle = col(0xf2f4ff);
  x.beginPath(); x.arc(mx, my, 6, 0, Math.PI * 2); x.fill();
  const t = tex(c, 1, 1, false);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/** A soft round pool of light (additive), for the glow around each living player. */
export function poolTexture() {
  const N = 32;
  const [c, x] = canvas(N, N);
  const d = x.createImageData(N, N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const rr = Math.hypot(i - 15.5, j - 15.5) / 16;
    const a = Math.max(0, 1 - rr);
    const v = Math.round(255 * Math.pow(a, 1.8));
    const o = (j * N + i) * 4;
    d.data[o] = v; d.data[o + 1] = v; d.data[o + 2] = v; d.data[o + 3] = 255;
  }
  x.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.LinearFilter;
  return t;
}

/* ---------- the set ---------- */

export interface BoardMesh { mesh: THREE.Mesh; group: number; row: number; board: string; rotten: boolean; x: number; y: number; z: number; ry: number }
interface DebrisPart { mesh: THREE.Mesh; v: THREE.Vector3; spin: THREE.Vector3; p0: THREE.Vector3 }
export interface Debris { phase: number; brk: BoardBreak; parts: DebrisPart[] }

export interface BridgeSet {
  boards: Map<string, BoardMesh>;
  debris: Debris[];
  /** Rotten boards drawn rotten (tint and cracks) or like any other board. */
  setRotten(show: boolean): void;
  /** Animate: mist drift, lantern flicker, the debris of breaking boards (phase and phase time). */
  update(now: number, phase: number, t: number): void;
  lights: THREE.Light[];
  /** world x extent of the set */
  halfW: number;
  dispose(): void;
}

export function buildBridgeSet(scene: THREE.Scene, ep: BridgeEpisode, breaks: { phase: number; brk: BoardBreak }[]): BridgeSet {
  const disposables: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T) => { disposables.push(x); return x; };
  const root = new THREE.Group();
  scene.add(root);
  const r: R = mulberry(ep.seed ?? 128);
  const nG = ep.groups.length;
  const halfW = setHalfW(ep, 3.6);
  const lit = ep.sight !== "dark";
  const fz = farZ(ep);
  const lam = (o: THREE.MeshLambertMaterialParameters) => keep(new THREE.MeshLambertMaterial(o));
  const box = (w: number, h: number, d: number) => keep(new THREE.BoxGeometry(w, h, d));
  const add = (g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.position.set(x, y, z);
    root.add(mesh);
    return mesh;
  };

  // ----- lights: cold moonlight from above, a faint blue sky fill, a dim lantern per bridge on the far ledge
  const hemi = lit ? new THREE.HemisphereLight(0x8496c8, 0x2a2220, 2.3) : new THREE.HemisphereLight(0x3a4c78, 0x0a0c12, 1.25);
  root.add(hemi);
  const moon = new THREE.DirectionalLight(lit ? 0xc4d0f4 : 0xa9bdf0, lit ? 1.9 : 1.5);
  moon.position.set(-9, 18, 4);
  moon.target.position.set(0, 0, -6);
  root.add(moon, moon.target);
  const lights: THREE.Light[] = [hemi, moon];
  if (lit) {
    // the last of the dusk, low from the far side: a warm rim on the planks and the players
    const dusk = new THREE.DirectionalLight(0xffa46a, 0.9);
    dusk.position.set(6, 4, fz - 30);
    dusk.target.position.set(0, 0, fz / 2);
    root.add(dusk, dusk.target);
    lights.push(dusk);
  }

  // ----- sky dome
  const skyT = keep(lit ? duskTexture(9) : skyTexture(9));
  const sky = new THREE.Mesh(keep(new THREE.SphereGeometry(90, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.62)), keep(new THREE.MeshBasicMaterial({ map: skyT, side: THREE.BackSide, fog: false, depthWrite: false })));
  sky.rotation.y = Math.PI * 0.62;
  sky.renderOrder = -10;
  root.add(sky);

  // ----- rock: the near cliff and its ledge, the far cliff and its ledge, the canyon sides
  const rockT = keep(tex(rockTexture(3), 1, 1));
  const rockM = (rx: number, ry: number) => { const t = rockT.clone(); t.repeat.set(rx, ry); t.needsUpdate = true; keep(t); return lam({ map: t, color: 0x8e9ab4 }); };
  const stoneT = keep(tex(stoneTexture(11), 1, 1));
  const stoneTop = (rx: number, ry: number) => { const t = stoneT.clone(); t.repeat.set(rx, ry); t.needsUpdate = true; keep(t); return lam({ map: t, color: 0x6a7288 }); };
  const platD = LAYOUT.platD + 2.5;
  add(box(halfW * 2, 1.2, platD), stoneTop(halfW * 1.2, platD * 0.6), 0, -0.6, platD / 2);
  add(box(halfW * 2 + 0.2, 40, platD), rockM(halfW / 2, 10), 0, -21.2, platD / 2 + 0.1);
  // the ledge's lip
  add(box(halfW * 2, 0.16, 0.24), lam({ color: 0x59617a }), 0, 0.02, 0.08);
  const farD = 7.5;
  add(box(halfW * 2, 1.2, farD), stoneTop(halfW * 1.2, farD * 0.6), 0, -0.6, fz - farD / 2);
  add(box(halfW * 2 + 0.2, 40, farD), rockM(halfW / 2, 10), 0, -21.2, fz - farD / 2 - 0.1);
  add(box(halfW * 2, 0.16, 0.24), lam({ color: 0x59617a }), 0, 0.02, fz - 0.08);
  // the far cliff rises behind the far ledge
  add(box(halfW * 2 + 8, 9, 2), rockM(halfW / 1.5, 2.5), 0, 4.0, fz - farD - 0.4);
  // canyon walls left and right
  for (const s of [-1, 1]) {
    const len = -fz + 0.4;
    add(box(3, 44, len), rockM(len / 3, 11), s * (halfW + 1.5), -21.4, fz / 2);
    add(box(3.5, 44, platD + farD + len), rockM(4, 11), s * (halfW + 4.5), -20.5, (platD - farD + fz) / 2);
  }

  // ----- group dividers on both ledges (each group is on its own)
  const wallM = lam({ color: 0x4d556b, map: stoneT });
  for (let g = 1; g < nG; g++) {
    const x = (bridgeX(ep, g) + bridgeX(ep, g + 1)) / 2;
    add(box(0.32, 0.55, LAYOUT.platD + 0.6), wallM, x, 0.27, (LAYOUT.platD + 0.6) / 2 + 0.1);
    add(box(0.32, 0.55, 3.2), wallM, x, 0.27, fz - 1.7);
  }

  // ----- the bridges
  const woods = [0, 1, 2, 3].map((i) => woodTexture(100 + i, false));
  const rots = [0, 1].map((i) => woodTexture(200 + i, true));
  const woodM = woods.map((w) => lam({ map: keep(tex(w.map, 1, 1)), color: 0xd8d4cc }));
  const rotM = rots.map((w) => lam({ map: keep(tex(w.map, 1, 1)), color: 0xbcc7a0, emissive: 0xffffff, emissiveMap: keep(tex(w.glow!, 1, 1)), emissiveIntensity: 0.4 }));
  const boardW = ep.line ? LINE.boardW : LAYOUT.boardW, boardD = ep.line ? LINE.boardD : LAYOUT.boardD;
  const boardG = box(boardW, ep.line ? 0.08 : 0.07, boardD);
  const beamM = lam({ color: 0x3a2a1c });
  const postM = lam({ color: 0x5a3e28 });
  const ropeM = lam({ color: 0x9c7c52 });
  const boards = new Map<string, BoardMesh>();
  const nB = ep.boards.length;
  const edge = ep.line ? LINE.edge : ((nB / 2) * LAYOUT.col) + 0.14; // the posts stand just outside the outer boards
  const glassM = keep(new THREE.MeshBasicMaterial({ color: lit ? new THREE.Color(2.4, 1.5, 0.65) : new THREE.Color(3.4, 2.1, 0.9) }));
  const ironM = lam({ color: 0x23252c });
  const poolT = keep(poolTexture());
  const warmPoolM = keep(new THREE.MeshBasicMaterial({ map: poolT, color: 0xb86a2c, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: true, polygonOffset: true, polygonOffsetFactor: -2 }));
  const poolG = keep(new THREE.PlaneGeometry(2.2, 2.2));
  const glassG = box(0.15, 0.22, 0.15), capG = box(0.2, 0.05, 0.2);
  /** A lantern hanging from an arm at (x, y, z), its glass glowing (bloom), and a warm pool on the deck below. */
  const lantern = (x: number, y: number, z: number, armDir: number, pool: boolean) => {
    add(box(0.42, 0.05, 0.05), postM, x + armDir * 0.16, y + 0.24, z);
    add(capG, ironM, x + armDir * 0.34, y + 0.15, z);
    const glass = add(glassG, glassM, x + armDir * 0.34, y, z);
    glass.userData.lantern = true;
    add(capG, ironM, x + armDir * 0.34, y - 0.13, z);
    if (pool) {
      const p = new THREE.Mesh(poolG, warmPoolM);
      p.rotation.x = -Math.PI / 2;
      p.position.set(x + armDir * 0.3, deckY(ep, z) + 0.03, z);
      p.renderOrder = 2;
      root.add(p);
    }
  };
  let pointLights = 0;
  const maxPoint = nG <= 6 ? nG * 2 : 0;
  for (const grp of ep.groups) {
    const bx = bridgeX(ep, grp.group);
    if (ep.line) {
      // a catwalk: one plank a row, open gaps between the rows, hung on two foot ropes under the hand ropes
      for (let row = 1; row <= ep.rows; row++) {
        const z = rowZ(row);
        const y = deckY(ep, z);
        const rotten = (grp.rotten[row] ?? []).includes(ep.boards[0]);
        const m = new THREE.Mesh(boardG, woodM[Math.floor(r() * woodM.length)]);
        const x = boardX(ep, grp.group, ep.boards[0]) + (r() - 0.5) * 0.03;
        const by = y - 0.04 + (r() - 0.5) * 0.02;
        const ry = (r() - 0.5) * 0.06;
        m.position.set(x, by, z + (r() - 0.5) * 0.04);
        m.rotation.y = ry;
        m.rotation.z = (r() - 0.5) * 0.04;
        m.userData.normal = m.material;
        m.userData.rot = rotM[(row + grp.group) % rotM.length];
        root.add(m);
        boards.set(boardKey(grp.group, row, ep.boards[0]), { mesh: m, group: grp.group, row, board: ep.boards[0], rotten, x, y: by, z: m.position.z, ry });
        // the plank's lashings to the foot ropes
        for (const s of [-1, 1]) add(box(0.05, 0.11, 0.16), ropeM, bx + s * (boardW / 2 - 0.05), y - 0.07, z);
      }
      for (let k = 0; k <= ep.rows; k += 2) {
        const z = -k * LAYOUT.row;
        for (const s of [-1, 1]) add(box(0.08, 1.2, 0.08), postM, bx + s * edge, deckY(ep, z) + 0.42, z);
      }
      for (const s of [-1, 1]) {
        add(box(0.36, 0.7, 0.36), wallM, bx + s * (edge + 0.14), 0.35, 0.35);
        add(box(0.36, 0.7, 0.36), wallM, bx + s * (edge + 0.14), 0.35, fz - 0.3);
        const rope = (xo: number, h: number, local: number, rad: number) => {
          const pts: THREE.Vector3[] = [new THREE.Vector3(bx + s * (edge + 0.14), 0.62, 0.35)];
          for (let i = 0; i <= 80; i++) {
            const z = (fz * i) / 80;
            const seg = (-z / LAYOUT.row) % 2;
            pts.push(new THREE.Vector3(bx + s * xo, deckY(ep, z) + h - local * Math.sin((Math.PI * seg) / 2), z));
          }
          pts.push(new THREE.Vector3(bx + s * (edge + 0.14), 0.62, fz - 0.3));
          add(keep(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 200, rad, 4, false)), ropeM, 0, 0, 0);
        };
        rope(edge, 0.95, 0.07, 0.03);
        rope(edge, 0.5, 0.05, 0.025);
        rope(boardW / 2 - 0.05, -0.1, 0.0, 0.035);
        // the side nets: a diagonal lacing from the hand rope down to the foot rope every row
        for (let row = 0; row < ep.rows; row++) {
          const z0 = -row * LAYOUT.row, z1 = z0 - LAYOUT.row;
          const a = new THREE.Vector3(bx + s * edge, deckY(ep, z0) + 0.5, z0), b = new THREE.Vector3(bx + s * (boardW / 2 - 0.05), deckY(ep, z1) - 0.1, z1);
          const mid = a.clone().lerp(b, 0.5), len = a.distanceTo(b);
          const lace = add(box(0.018, 0.018, len), ropeM, mid.x, mid.y, mid.z);
          lace.lookAt(b.x, b.y, b.z);
        }
      }
      if (lit) {
        // lanterns along the line, every 4 rows, on alternating sides
        for (let k = 2; k <= ep.rows; k += 4) {
          const z = -k * LAYOUT.row;
          const s = (k / 2) % 2 ? 1 : -1;
          lantern(bx + s * edge, deckY(ep, z) + 1.0, z, -s, true);
        }
        // and one at each bridge head (the near one lights the queue)
        // (the near one on the left as the players walk: the follow camera stands to the right)
        for (const [lx, lz, s] of [[bx - edge - 0.5, 0.75, 1], [bx + edge + 0.55, fz - 0.55, -1]] as [number, number, number][]) {
          add(box(0.1, 1.5, 0.1), postM, lx, 0.75, lz);
          lantern(lx, 1.26, lz, s, true);
          if (pointLights < maxPoint) {
            const pl = new THREE.PointLight(0xffa24a, 6, 7, 1.5);
            pl.position.set(lx + s * 0.34, 1.2, lz + 0.1);
            root.add(pl);
            lights.push(pl);
            pointLights++;
          }
        }
      } else {
        const lx = bx + edge + 0.55, lz = fz - 0.55;
        add(box(0.1, 1.5, 0.1), postM, lx, 0.75, lz);
        lantern(lx, 1.26, lz, -1, false);
        if (pointLights < maxPoint) {
          const pl = new THREE.PointLight(0xffa24a, 7, 7.5, 1.5);
          pl.position.set(lx - 0.4, 1.2, lz + 0.1);
          root.add(pl);
          lights.push(pl);
          pointLights++;
        }
      }
      continue;
    }
    for (let row = 1; row <= ep.rows; row++) {
      const z = rowZ(row);
      const y = deckY(ep, z);
      ep.boards.forEach((b) => {
        const rotten = (grp.rotten[row] ?? []).includes(b);
        const m = new THREE.Mesh(boardG, woodM[Math.floor(r() * woodM.length)]);
        const x = boardX(ep, grp.group, b) + (r() - 0.5) * 0.03;
        const by = y - 0.035 + (r() - 0.5) * 0.025;
        const ry = (r() - 0.5) * 0.05;
        m.position.set(x, by, z + (r() - 0.5) * 0.04);
        m.rotation.y = ry;
        m.rotation.z = (r() - 0.5) * 0.03;
        m.userData.normal = m.material;
        m.userData.rot = rotM[(row + grp.group) % rotM.length];
        root.add(m);
        boards.set(boardKey(grp.group, row, b), { mesh: m, group: grp.group, row, board: b, rotten, x, y: by, z: m.position.z, ry });
      });
    }
    // stringers under the column edges and joists under each row gap, following the sag (one box per row)
    for (let row = 1; row <= ep.rows; row++) {
      const z = rowZ(row);
      const y = deckY(ep, z);
      for (let k = 0; k <= nB; k++) {
        const x = bx + (k - nB / 2) * LAYOUT.col;
        const s = add(box(0.07, 0.1, LAYOUT.row + 0.02), beamM, x, y - 0.12, z);
        const dz = deckY(ep, z - LAYOUT.row / 2) - deckY(ep, z + LAYOUT.row / 2);
        s.rotation.x = -Math.atan2(dz, LAYOUT.row);
      }
    }
    for (let k = 0; k <= ep.rows; k++) {
      const z = -k * LAYOUT.row;
      add(box(nB * LAYOUT.col + 0.36, 0.08, 0.1), beamM, bx, deckY(ep, z) - 0.15, z);
    }
    // posts and two hand ropes per side
    const postH = 1.0;
    for (let k = 0; k <= ep.rows; k += 2) {
      const z = -k * LAYOUT.row;
      for (const s of [-1, 1]) add(box(0.09, postH + 0.25, 0.09), postM, bx + s * edge, deckY(ep, z) + postH / 2 - 0.15, z);
    }
    for (const s of [-1, 1]) {
      // stone anchor blocks at both ends
      add(box(0.36, 0.7, 0.36), wallM, bx + s * (edge + 0.12), 0.35, 0.35);
      add(box(0.36, 0.7, 0.36), wallM, bx + s * (edge + 0.12), 0.35, fz - 0.3);
      for (const h of [0.95, 0.5]) {
        const pts: THREE.Vector3[] = [new THREE.Vector3(bx + s * (edge + 0.12), 0.68, 0.35)];
        for (let i = 0; i <= 64; i++) {
          const z = (fz * i) / 64;
          const seg = (-z / LAYOUT.row) % 2;
          const local = 0.07 * Math.sin((Math.PI * seg) / 2);
          pts.push(new THREE.Vector3(bx + s * edge, deckY(ep, z) + h - local, z));
        }
        pts.push(new THREE.Vector3(bx + s * (edge + 0.12), 0.68, fz - 0.3));
        add(keep(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 160, 0.03, 4, false)), ropeM, 0, 0, 0);
      }
    }
    // the lantern at the far bridge head (right side as the players walk)
    const lx = bx + edge + 0.55, lz = fz - 0.55;
    add(box(0.1, 1.5, 0.1), postM, lx, 0.75, lz);
    add(box(0.5, 0.06, 0.06), postM, lx - 0.2, 1.48, lz);
    add(box(0.2, 0.05, 0.2), lam({ color: 0x23252c }), lx - 0.4, 1.4, lz);
    const glass = add(box(0.15, 0.22, 0.15), keep(new THREE.MeshBasicMaterial({ color: new THREE.Color(3.4, 2.1, 0.9) })), lx - 0.4, 1.26, lz);
    add(box(0.2, 0.04, 0.2), lam({ color: 0x23252c }), lx - 0.4, 1.13, lz);
    glass.userData.lantern = true;
    const pl = new THREE.PointLight(0xffa24a, 7, 7.5, 1.5);
    pl.position.set(lx - 0.4, 1.2, lz + 0.1);
    root.add(pl);
    lights.push(pl);
    if (lit) {
      // the lights on (a v2 bridge): lanterns along both sides and one at the near head
      for (let k = 2; k <= ep.rows; k += 4) {
        const z = -k * LAYOUT.row;
        const s = (k / 2) % 2 ? 1 : -1;
        lantern(bx + s * edge, deckY(ep, z) + 1.0, z, -s, true);
      }
      add(box(0.1, 1.5, 0.1), postM, lx, 0.75, 0.9);
      lantern(lx, 1.26, 0.9, -1, true);
    }
  }

  // ----- mist layers in the chasm
  const mistT = keep(mistTexture(5));
  const mists: { mesh: THREE.Mesh; t: THREE.Texture; vx: number; vy: number }[] = [];
  // lit: the layers sit deeper, so the chasm reads as a drop rather than a cloud floor under the planks
  (lit ? [[-3.2, 0.34, 0.9], [-5.6, 0.5, 1.3], [-9, 0.7, 1.7], [-14, 0.9, 2.2]] : [[-1.6, 0.34, 0.9], [-3.4, 0.5, 1.3], [-6.5, 0.7, 1.7], [-11, 0.9, 2.2]]).forEach(([y, op, sc], i) => {
    const t = keep(mistT.clone());
    t.needsUpdate = true;
    t.repeat.set(3 / sc, 3 / sc);
    const m = new THREE.Mesh(keep(new THREE.PlaneGeometry(halfW * 2 + 4, -fz + 1, 1, 1)), keep(new THREE.MeshBasicMaterial({ map: t, color: lit ? (i ? 0x4a5482 : 0x7a86ae) : i ? 0x5a6e96 : 0x8798bc, transparent: true, opacity: lit ? op * 0.6 : op, depthWrite: false, fog: true })));
    m.rotation.x = -Math.PI / 2;
    m.position.set(0, y, fz / 2);
    m.renderOrder = -1 - i;
    root.add(m);
    mists.push({ mesh: m, t, vx: 0.000006 * (i % 2 ? -1 : 1) * (1 + i * 0.4), vy: 0.000004 * (1 + i * 0.3) });
  });

  // ----- debris of the boards that break, one set per break
  const splG = box(0.05, 0.04, 0.22);
  const halfG = box(boardW / 2 - 0.02, 0.07, boardD);
  const debris: Debris[] = breaks.map(({ phase, brk }) => {
    const bm = boards.get(boardKey(brk.group, brk.row, brk.board));
    const p = new THREE.Vector3(bm?.x ?? 0, bm?.y ?? 0, bm?.z ?? 0);
    const dr = mulberry(brk.group * 1000 + brk.row * 10 + phase);
    const mat = rotM[(brk.row + brk.group) % rotM.length];
    const parts: DebrisPart[] = [];
    for (const s of [-1, 1]) {
      const m = new THREE.Mesh(halfG, mat);
      m.visible = false;
      root.add(m);
      parts.push({ mesh: m, p0: p.clone().add(new THREE.Vector3(s * (boardW / 4), 0, 0)), v: new THREE.Vector3(s * (0.4 + dr() * 0.4), 0.3 + dr() * 0.3, (dr() - 0.5) * 0.4), spin: new THREE.Vector3((dr() - 0.5) * 6, (dr() - 0.5) * 2, s * (3 + dr() * 3)) });
    }
    for (let k = 0; k < 7; k++) {
      const m = new THREE.Mesh(splG, beamM);
      m.visible = false;
      root.add(m);
      parts.push({ mesh: m, p0: p.clone().add(new THREE.Vector3((dr() - 0.5) * 0.6, 0, (dr() - 0.5) * 0.8)), v: new THREE.Vector3((dr() - 0.5) * 2.2, 0.8 + dr() * 1.4, (dr() - 0.5) * 1.6), spin: new THREE.Vector3((dr() - 0.5) * 14, (dr() - 0.5) * 14, (dr() - 0.5) * 14) });
    }
    return { phase, brk, parts };
  });

  let rottenShown = true;
  const setRotten = (show: boolean) => {
    rottenShown = show;
    for (const b of boards.values()) if (b.rotten) b.mesh.material = show ? b.mesh.userData.rot : b.mesh.userData.normal;
    for (const d of debris) for (const p of d.parts.slice(0, 2)) p.mesh.material = show ? rotM[(d.brk.row + d.brk.group) % rotM.length] : woodM[0];
  };
  setRotten(true);

  return {
    boards, debris, lights, halfW, setRotten,
    update(now, phase, t) {
      for (const m of mists) m.t.offset.set(now * m.vx, now * m.vy);
      for (const l of lights) if ((l as THREE.PointLight).isPointLight) {
        const pl = l as THREE.PointLight;
        pl.intensity = (lit ? 6 : 7) * (0.9 + 0.06 * Math.sin(now * 0.011 + pl.position.x) + 0.04 * Math.sin(now * 0.027 + pl.position.x * 3));
      }
      for (const d of debris) {
        const e = (t - d.brk.at) / 1000;
        const on = d.phase === phase && e >= 0 && e < 2.2;
        for (const p of d.parts) {
          p.mesh.visible = on;
          if (!on) continue;
          p.mesh.position.set(p.p0.x + p.v.x * e, p.p0.y + p.v.y * e - 4.9 * e * e * 1.4, p.p0.z + p.v.z * e);
          p.mesh.rotation.set(p.spin.x * e, p.spin.y * e, p.spin.z * e);
        }
      }
      void rottenShown;
    },
    dispose() {
      scene.remove(root);
      for (const d of disposables) d.dispose();
    },
  };
}
