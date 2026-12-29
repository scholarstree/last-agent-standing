/*
 * The waiting-room set for the 3D lobby replay (lobby-replay.tsx): a large plain institutional hall in the yard's
 * painted pastel family. Tiled floor (one tile per room cell), two-tone painted walls with a dado rail and pinstripes,
 * benches along the walls, a big wall clock, a notice board, a wall loudspeaker, two water coolers, a locked steel
 * double door, frosted high windows, an acoustic-tile ceiling with fluorescent tube fittings. Original design (not the
 * dormitory of the show: no bunks). Plain code, seeded textures; it only knows the room size.
 *
 * World axes as the Freeze stage: x across the room (cell x spans x..x+1), z = -(row + 0.5) (north = -z), y up.
 */
import * as THREE from "three";
import { canvas, grain, mulberry, rect, tex, metalTexture, type R } from "@/lib/stage-art";
import { batchStatic, wbox } from "@/lib/stage-yard";
import { doorTexture, plateTexture } from "@/lib/yard-art";

export const ROOM = {
  /** floor cells between the players' area and the walls (benches stand here) */
  margin: 2,
  wallH: 5.2,
  wallT: 0.3,
  /** what is left of a wall the camera has cut away */
  stubH: 1.3,
  /** the fluorescent fittings hang this high */
  lampY: 4.55,
  /** the painted wainscot's height */
  dado: 1.2,
  /** texels per world unit on walls and floor */
  px: 16,
};

/** The palette: the yard murals' pastel family, indoors. */
const C = {
  tileA: 0xe9e1cf, tileB: 0xd5cdb9, border: 0x7aa69a, borderD: 0x5f8a80, apron: 0xcfc6b0, grout: 0x9d9584,
  wallUp: 0xf0e2d0, wainscot: 0x8cc0b2, rail: 0xf6efe0, stripeA: 0xe48a8a, stripeB: 0xf3d06a, skirting: 0x4c5f5a,
  ceil: 0xe7e6e0, wood: 0xc08a52, woodD: 0x8a5a32, steel: 0x6d7478, cream: 0xe9e3d3,
};

export interface LobbySet {
  bounds: { xL: number; xR: number; zFront: number; zBack: number };
  wallH: number;
  /** Advance the animated parts: the clock's hands (minutes past the hour, any real number). */
  update(now: number, minutes: number): void;
  /** Per-frame camera hook: cut away the walls the camera stands outside of; hide the fittings above it. */
  view(cam: THREE.PerspectiveCamera): void;
  dispose(): void;
}

/* ---------- textures ---------- */

/** The floor: one tile per cell. The players' area is a cream/stone checker, ringed by a teal border band; the strip by the walls is plain. */
function floorTexture(W: number, H: number, M: number, seed: number) {
  const P = ROOM.px;
  const gw = W + 2 * M, gh = H + 2 * M;
  const [c, x] = canvas(gw * P, gh * P);
  const r = mulberry(seed);
  for (let jj = 0; jj < gh; jj++) for (let ii = 0; ii < gw; ii++) {
    // cell coords of this tile (y grows north; canvas row 0 is the north edge)
    const cx = ii - M, cy = H + M - 1 - jj;
    const inside = cx >= 0 && cx < W && cy >= 0 && cy < H;
    const ring = !inside && cx >= -1 && cx <= W && cy >= -1 && cy <= H;
    const base = inside ? ((cx + cy) % 2 ? C.tileB : C.tileA) : ring ? C.border : C.apron;
    const k = 0.975 + r() * 0.05;
    const px = ii * P, py = jj * P;
    rect(x, base, px, py, P, P, k);
    // a soft highlight on the top-left edges, shade on the bottom-right: bevelled tiles
    rect(x, base, px + 1, py + 1, P - 2, 1, k * 1.05);
    rect(x, base, px + 1, py + 1, 1, P - 2, k * 1.03);
    rect(x, base, px + 1, py + P - 2, P - 2, 1, k * 0.93);
    rect(x, base, px + P - 2, py + 1, 1, P - 2, k * 0.95);
    // terrazzo flecks
    const fl = inside ? 7 : 4;
    for (let n = 0; n < fl; n++) {
      const fx = px + 2 + Math.floor(r() * (P - 4)), fy = py + 2 + Math.floor(r() * (P - 4));
      rect(x, r() < 0.5 ? 0x8f8676 : 0xf8f4ea, fx, fy, 1, 1, 0.9 + r() * 0.15);
    }
    // grout on the north and west edge of every tile (the neighbours give the other two)
    rect(x, C.grout, px, py, P, 1);
    rect(x, C.grout, px, py, 1, P);
    if (ring) {
      // a thin darker line inside the border band
      rect(x, C.borderD, px + 3, py + 3, P - 6, 1, 0.95);
      rect(x, C.borderD, px + 3, py + P - 4, P - 6, 1, 0.95);
    }
  }
  // scuffs: faint wear lines where people walk
  for (let n = 0; n < gw * gh * 0.25; n++) {
    const sx = Math.floor(r() * gw * P), sy = Math.floor(r() * gh * P), len = 2 + Math.floor(r() * 5);
    for (let i = 0; i < len; i++) rect(x, 0x7d7566, sx + i, sy + (i > len / 2 ? 1 : 0), 1, 1, 0.9 + r() * 0.1);
  }
  grain(x, 3, r);
  return c;
}

/** A wall's inside face: pale upper paint, the teal wainscot, cream dado rail with two pastel pinstripes, a dark skirting. */
function wallTexture(len: number, seed: number) {
  const P = ROOM.px;
  const w = Math.round(len * P), h = Math.round(ROOM.wallH * P);
  const [c, x] = canvas(w, h);
  const r = mulberry(seed);
  const dadoY = h - Math.round(ROOM.dado * P);
  rect(x, C.wallUp, 0, 0, w, dadoY);
  // roller marks: faint vertical bands
  for (let i = 0; i < w; i += 3 + Math.floor(r() * 5)) rect(x, C.wallUp, i, 0, 1 + Math.floor(r() * 2), dadoY, 0.985 + r() * 0.02);
  // a darker band under the ceiling (the light falls off up there)
  for (let y = 0; y < 10; y++) rect(x, C.wallUp, 0, y, w, 1, 0.9 + y * 0.01);
  rect(x, C.wainscot, 0, dadoY, w, h - dadoY);
  for (let i = 0; i < w; i += 2 + Math.floor(r() * 4)) rect(x, C.wainscot, i, dadoY, 1, h - dadoY, 0.98 + r() * 0.03);
  // the rail and the pinstripes
  rect(x, C.rail, 0, dadoY - 3, w, 3);
  rect(x, C.rail, 0, dadoY - 3, w, 1, 1.04);
  rect(x, 0x9a9282, 0, dadoY, w, 1, 0.95);
  rect(x, C.stripeA, 0, dadoY - 7, w, 2);
  rect(x, C.stripeB, 0, dadoY - 10, w, 1);
  // a picture rail high up, a thin teal line under it
  const prY = h - Math.round(3.25 * P);
  rect(x, C.rail, 0, prY, w, 2);
  rect(x, 0x9a9282, 0, prY + 2, w, 1, 0.9);
  rect(x, C.wainscot, 0, prY + 5, w, 1, 0.95);
  // skirting
  rect(x, C.skirting, 0, h - 3, w, 3);
  rect(x, C.skirting, 0, h - 3, w, 1, 1.3);
  // scuffs and knocks low on the wainscot, a few drips of old paint above
  for (let n = 0; n < len * 1.6; n++) {
    const sx = Math.floor(r() * w), sy = h - 5 - Math.floor(r() * 9), sl = 2 + Math.floor(r() * 6);
    rect(x, C.wainscot, sx, sy, sl, 1, 0.82 + r() * 0.08);
  }
  for (let n = 0; n < len * 0.5; n++) {
    const sx = Math.floor(r() * w), sy = 12 + Math.floor(r() * (dadoY - 30));
    for (let k = 0; k < 2 + Math.floor(r() * 4); k++) rect(x, C.wallUp, sx, sy + k, 1, 1, 0.94);
  }
  grain(x, 3, r);
  return c;
}

/** Acoustic ceiling tiles, 2 x 2 units each (T-bar grid). */
function ceilingTexture(seed: number) {
  const [c, x] = canvas(32, 32);
  const r = mulberry(seed);
  rect(x, C.ceil, 0, 0, 32, 32);
  for (let n = 0; n < 90; n++) rect(x, 0xb8b6ae, Math.floor(r() * 32), Math.floor(r() * 32), 1, 1, 0.9 + r() * 0.2);
  rect(x, 0xcfcdc4, 0, 0, 32, 1); rect(x, 0xcfcdc4, 0, 0, 1, 32);
  rect(x, 0xf6f5f0, 0, 1, 32, 1, 0.98); rect(x, 0xf6f5f0, 1, 0, 1, 32, 0.98);
  grain(x, 2, r);
  return c;
}

function woodTexture(seed: number) {
  const [c, x] = canvas(16, 8);
  const r = mulberry(seed);
  rect(x, C.wood, 0, 0, 16, 8);
  for (let y = 0; y < 8; y++) for (let i = 0; i < 16; i++) if (r() < 0.22) rect(x, C.woodD, i, y, 1 + Math.floor(r() * 3), 1, 0.85 + r() * 0.2);
  rect(x, C.wood, 0, 0, 16, 1, 1.15);
  grain(x, 4, r);
  return c;
}

/** The clock face: 48 x 48, a cream dial with hour bars and a maker's mark; the hands are separate meshes. */
function clockTexture() {
  const [c, x] = canvas(48, 48);
  const d = x.createImageData(48, 48);
  for (let j = 0; j < 48; j++) for (let i = 0; i < 48; i++) {
    const rr = Math.hypot(i - 23.5, j - 23.5);
    const o = (j * 48 + i) * 4;
    const [cr, cg, cb] = rr > 23 ? [0, 0, 0] : rr > 21.2 ? [44, 48, 52] : rr > 20.2 ? [120, 124, 126] : [246, 242, 230];
    d.data[o] = cr; d.data[o + 1] = cg; d.data[o + 2] = cb; d.data[o + 3] = rr > 23.6 ? 0 : 255;
  }
  x.putImageData(d, 0, 0);
  for (let h = 0; h < 12; h++) {
    const a = (h / 12) * Math.PI * 2;
    const big = h % 3 === 0;
    for (let k = big ? 14.5 : 16.5; k < 19.5; k += 0.5) rect(x, 0x24272b, Math.round(23.5 + Math.sin(a) * k - 0.5), Math.round(23.5 - Math.cos(a) * k - 0.5), big ? 2 : 1, big ? 2 : 1);
  }
  for (let m = 0; m < 60; m++) {
    if (m % 5 === 0) continue;
    const a = (m / 60) * Math.PI * 2;
    rect(x, 0x8a8c8e, Math.round(23.5 + Math.sin(a) * 19), Math.round(23.5 - Math.cos(a) * 19), 1, 1);
  }
  rect(x, 0xc0453a, 21, 31, 6, 1); // a little red maker's bar
  return c;
}

/** A cork notice board with a few pinned sheets. */
function boardTexture(seed: number) {
  const [c, x] = canvas(40, 24);
  const r = mulberry(seed);
  rect(x, 0x6b4a30, 0, 0, 40, 24);
  rect(x, 0xb98a5a, 1, 1, 38, 22);
  for (let n = 0; n < 160; n++) rect(x, r() < 0.5 ? 0xa57648 : 0xc99a68, 1 + Math.floor(r() * 38), 1 + Math.floor(r() * 22), 1, 1);
  const sheets: [number, number, number, number, number][] = [[3, 3, 9, 12, 0xf6f2e6], [14, 2, 8, 10, 0xf1e3a0], [24, 4, 12, 8, 0xf6f2e6], [6, 15, 10, 6, 0xcfe4ee], [25, 14, 9, 8, 0xf6dad4]];
  for (const [sx, sy, sw, sh, col] of sheets) {
    rect(x, 0x5a4030, sx + 1, sy + 1, sw, sh, 0.8);
    rect(x, col, sx, sy, sw, sh);
    for (let ly = sy + 2; ly < sy + sh - 1; ly += 2) rect(x, 0x8c8f96, sx + 1, ly, Math.max(2, sw - 2 - Math.floor(r() * 3)), 1, 0.9);
    rect(x, [0xd0443a, 0x3a7ad0, 0xe0b030][Math.floor(r() * 3)], sx + Math.floor(sw / 2), sy, 1, 1);
  }
  grain(x, 3, r);
  return c;
}

/** Frosted glass in a white steel frame (daylight behind), 24 x 16. */
function windowTexture(seed: number) {
  const [c, x] = canvas(24, 16);
  const r = mulberry(seed);
  // glass: bright daylight sky at the top fading to pale, frosted speckle
  for (let y = 0; y < 16; y++) rect(x, 0xcfe2f0, 0, y, 24, 1, 1.06 - (y / 16) * 0.1);
  for (let n = 0; n < 60; n++) rect(x, 0xf2f7fb, 1 + Math.floor(r() * 22), 1 + Math.floor(r() * 14), 1, 1);
  // a steel frame and glazing bars, painted the rail's grey-green
  const fr = 0x6f8580;
  rect(x, fr, 0, 0, 24, 1); rect(x, fr, 0, 15, 24, 1);
  rect(x, fr, 0, 0, 1, 16); rect(x, fr, 23, 0, 1, 16);
  rect(x, fr, 8, 0, 1, 16); rect(x, fr, 16, 0, 1, 16); rect(x, fr, 0, 8, 24, 1);
  rect(x, 0xffffff, 1, 1, 7, 1, 0.97); rect(x, 0xffffff, 9, 1, 7, 1, 0.97); rect(x, 0xffffff, 17, 1, 6, 1, 0.97);
  return c;
}

/** A soft rectangular light pool (white, alpha falling off), for the floor under each fitting. */
function poolTexture() {
  const [c, x] = canvas(32, 32);
  const d = x.createImageData(32, 32);
  for (let j = 0; j < 32; j++) for (let i = 0; i < 32; i++) {
    const u = Math.abs(i - 15.5) / 16, v = Math.abs(j - 15.5) / 16;
    const k = Math.max(0, 1 - Math.pow(Math.pow(u, 3) + Math.pow(v, 3), 1 / 3));
    const o = (j * 32 + i) * 4;
    d.data[o] = 255; d.data[o + 1] = 255; d.data[o + 2] = 255; d.data[o + 3] = Math.round(255 * k * k);
  }
  x.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* ---------- the set ---------- */

export function buildLobbySet(scene: THREE.Scene, W: number, H: number): LobbySet {
  const M = ROOM.margin, WH = ROOM.wallH, T = ROOM.wallT;
  const xL = -M, xR = W + M, zFront = M, zBack = -H - M;
  const cx = (xL + xR) / 2, cz = (zFront + zBack) / 2;
  const lenNS = xR - xL, lenEW = zFront - zBack;
  const disposables: { dispose(): void }[] = [];
  const keep = <X extends { dispose(): void }>(v: X) => { disposables.push(v); return v; };
  const r: R = mulberry(5151);

  const lam = (c: HTMLCanvasElement | THREE.Texture, o: THREE.MeshLambertMaterialParameters = {}) =>
    keep(new THREE.MeshLambertMaterial({ map: c instanceof THREE.Texture ? c : keep(tex(c)), ...o }));
  const flat = (color: number, o: THREE.MeshLambertMaterialParameters = {}) => keep(new THREE.MeshLambertMaterial({ color, ...o }));
  const M_ = {
    wood: lam(woodTexture(3)),
    steel: lam(metalTexture(C.steel)),
    dark: flat(0x2c3134),
    cream: flat(C.cream),
    white: flat(0xf2f2ee),
    rail: flat(C.rail),
    skirting: flat(C.skirting),
    bottle: keep(new THREE.MeshLambertMaterial({ color: 0x8fcbe8, transparent: true, opacity: 0.82, emissive: 0x2a5a78, emissiveIntensity: 0.35 })),
    red: flat(0xc8483c),
    blue: flat(0x3d78c8),
    horn: flat(0xd8d2c0),
    hornIn: flat(0x3a3a3c),
  };

  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = scene, shadow = true) => {
    keep(geo);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = shadow; m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const box = (w: number, h: number, d: number, x: number, y0: number, z: number, mat: THREE.Material, parent?: THREE.Object3D, shadow = true) =>
    add(wbox(w, h, d), mat, x, y0 + h / 2, z, parent, shadow);
  const plane = (w: number, h: number, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = scene) =>
    add(new THREE.PlaneGeometry(w, h), mat, x, y, z, parent, false);

  /* ----- floor: one tile per cell, the room's strip by the walls included ----- */
  add(new THREE.PlaneGeometry(lenNS, lenEW).rotateX(-Math.PI / 2), lam(floorTexture(W, H, M, 17)), cx, 0, cz, scene, false);
  // a dark plinth under it so cut-away views never look past the floor's edge into the void
  box(lenNS + 2 * T + 0.6, 0.4, lenEW + 2 * T + 0.6, cx, -0.41, cz, M_.dark, scene, false);

  /* ----- walls: each a group (and a low stub) so the camera can cut it away ----- */
  interface Wall { group: THREE.Group; stub: THREE.Group; p: THREE.Vector3; n: THREE.Vector3; cut: boolean }
  const walls: Wall[] = [];
  const makeWall = (len: number, x: number, z: number, ry: number, seed: number) => {
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    group.rotation.y = ry;
    scene.add(group);
    const mt = keep(tex(wallTexture(len, seed)));
    const paint = keep(new THREE.MeshLambertMaterial({ map: mt, color: 0xb4b4b4, emissiveMap: mt, emissive: 0xffffff, emissiveIntensity: 0.26 }));
    box(len + 2 * T, WH, T, 0, 0, -T / 2, M_.cream, group);
    plane(len, WH, paint, 0, WH / 2, 0.005, group).receiveShadow = true;
    box(len, 0.06, 0.05, 0, ROOM.dado - 0.02, 0.025, M_.rail, group, false); // the dado rail stands out a little
    box(len, 0.14, 0.03, 0, 0, 0.015, M_.skirting, group, false);
    // the cut-away stub: the wall's foot, the same paint, a cap
    const stub = new THREE.Group();
    stub.position.copy(group.position); stub.rotation.y = ry;
    const SH = ROOM.stubH;
    box(len + 2 * T, SH, T, 0, 0, -T / 2, M_.cream, stub);
    const st = keep(mt.clone());
    st.repeat.set(1, SH / WH);
    st.needsUpdate = true;
    plane(len, SH, keep(new THREE.MeshLambertMaterial({ map: st, color: 0xb4b4b4, emissiveMap: st, emissive: 0xffffff, emissiveIntensity: 0.26 })), 0, SH / 2, 0.005, stub);
    box(len + 2 * T, 0.08, T + 0.06, 0, SH, -T / 2 + 0.03, M_.rail, stub);
    stub.visible = false;
    scene.add(stub);
    walls.push({ group, stub, p: new THREE.Vector3(x, 0, z), n: new THREE.Vector3(Math.sin(ry), 0, Math.cos(ry)), cut: false });
    return group;
  };
  // inside faces: north faces +z (ry 0), south faces -z, west faces +x, east faces -x. Local +x along each wall:
  // north = world +x, south = world -x, west = world -z... (ry = pi/2 maps local +x to world -z), east = world +z.
  const north = makeWall(lenNS, cx, zBack, 0, 201);
  const south = makeWall(lenNS, cx, zFront, Math.PI, 202);
  const west = makeWall(lenEW, xL, cz, Math.PI / 2, 203);
  const east = makeWall(lenEW, xR, cz, -Math.PI / 2, 204);

  /* ----- north wall: the clock in the middle, the notice board, the loudspeaker in the east corner ----- */
  const clockY = 3.55, clockR = 0.62;
  const rim = add(new THREE.CylinderGeometry(clockR + 0.05, clockR + 0.05, 0.12, 28), M_.dark, 0, clockY, 0.06, north);
  rim.rotation.x = Math.PI / 2;
  rim.userData.keep = true;
  const face = plane(clockR * 2, clockR * 2, keep(new THREE.MeshLambertMaterial({ map: keep(tex(clockTexture(), 1, 1, false)), transparent: true, alphaTest: 0.5, emissive: 0xffffff, emissiveIntensity: 0.18, emissiveMap: null })), 0, clockY, 0.125, north);
  face.userData.keep = true;
  const hand = (len: number, wd: number, mat: THREE.Material, z: number) => {
    const piv = new THREE.Group();
    piv.position.set(0, clockY, z);
    north.add(piv);
    const m = add(new THREE.BoxGeometry(wd, len, 0.012).translate(0, len / 2 - 0.06, 0), mat, 0, 0, 0, piv, false);
    m.userData.keep = true;
    return piv;
  };
  const hourH = hand(0.34, 0.05, M_.dark, 0.14);
  const minH = hand(0.5, 0.034, M_.dark, 0.152);
  const secH = hand(0.54, 0.014, M_.red, 0.164);
  const hub = add(new THREE.CylinderGeometry(0.035, 0.035, 0.03, 10), M_.dark, 0, clockY, 0.17, north, false);
  hub.rotation.x = Math.PI / 2; hub.userData.keep = true;
  // notice board left of the clock
  const nbx = -lenNS * 0.26;
  const nb = plane(2.0, 1.2, lam(boardTexture(9)), nbx, 2.35, 0.03, north);
  nb.userData.keep = true;
  box(2.08, 0.06, 0.06, nbx, 1.72, 0.03, M_.wood, north);
  // the loudspeaker: a horn on a bracket high in the east corner, a cable up to the ceiling
  const spx = lenNS / 2 - 1.1;
  box(0.08, 0.32, 0.08, spx, 4.05, 0.04, M_.steel, north);
  box(0.06, 0.06, 0.34, spx, 4.3, 0.17, M_.steel, north);
  const hornG = new THREE.Group();
  hornG.position.set(spx, 4.18, 0.42);
  hornG.rotation.set(-0.55, -0.95, 0, "YXZ");
  north.add(hornG);
  const bell = add(new THREE.CylinderGeometry(0.3, 0.07, 0.5, 16, 1, true), M_.horn, 0, 0, 0, hornG);
  bell.rotation.x = Math.PI / 2;
  (bell.material as THREE.MeshLambertMaterial).side = THREE.DoubleSide;
  const throat = add(new THREE.CircleGeometry(0.28, 16), M_.hornIn, 0, 0, 0.2, hornG, false);
  throat.rotation.y = 0;
  const driver = add(new THREE.CylinderGeometry(0.1, 0.12, 0.18, 12), M_.horn, 0, 0, -0.32, hornG);
  driver.rotation.x = Math.PI / 2;
  for (const m of [bell, throat, driver]) m.userData.keep = true;
  box(0.025, WH - 4.35, 0.025, spx + 0.12, 4.35, 0.02, M_.dark, north, false);

  /* ----- west wall: the locked steel double door (1.8 x 2.7) with its sign ----- */
  // west wall local +x = world -z: put the door in the middle
  const doorW = 1.8, doorH = 2.7;
  plane(doorW, doorH, lam(doorTexture()), 0, doorH / 2, 0.02, west);
  box(0.12, doorH + 0.12, 0.1, -doorW / 2 - 0.06, 0, 0.05, M_.steel, west);
  box(0.12, doorH + 0.12, 0.1, doorW / 2 + 0.06, 0, 0.05, M_.steel, west);
  box(doorW + 0.24, 0.12, 0.1, 0, doorH, 0.05, M_.steel, west);
  plane(1.5, 0.3, lam(plateTexture("HALL C", "#f4efe2", 0x2f4a44)), 0, doorH + 0.42, 0.02, west);
  // a small unlit lamp above the door
  box(0.22, 0.12, 0.1, 0, doorH + 0.75, 0.05, M_.red, west);

  /* ----- pilasters: a rhythm along the walls (and a surround for the door) ----- */
  const pilMat = flat(0xe6d6c2);
  const pilLow = flat(C.wainscot);
  const pilaster = (grp: THREE.Group, u: number) => {
    box(0.4, WH - ROOM.dado, 0.12, u, ROOM.dado, 0.06, pilMat, grp);
    box(0.4, ROOM.dado, 0.14, u, 0, 0.07, pilLow, grp);
    box(0.48, 0.08, 0.18, u, ROOM.dado - 0.04, 0.09, M_.rail, grp, false);
    box(0.5, 0.14, 0.2, u, WH - 0.14, 0.1, M_.rail, grp, false);
  };
  for (const u of [-0.38, 0.38]) pilaster(north, u * lenNS);
  for (const u of [-1.55, 1.55]) pilaster(west, u);
  for (const u of [-0.3, 0.3]) pilaster(west, u * lenEW);
  // a fire extinguisher beside the door
  {
    const ex = new THREE.Group();
    ex.position.set(1.15, 0, 0.16);
    west.add(ex);
    const body = add(new THREE.CylinderGeometry(0.1, 0.1, 0.5, 12), M_.red, 0, 1.0, 0, ex);
    const cap = add(new THREE.CylinderGeometry(0.05, 0.08, 0.08, 10), M_.dark, 0, 1.29, 0, ex);
    box(0.03, 0.1, 0.18, 0.05, 1.3, 0, M_.dark, ex, false);
    box(0.14, 0.04, 0.1, 0, 0.78, -0.08, M_.steel, ex, false);
    for (const m of [body, cap]) m.userData.keep = true;
  }

  /* ----- frosted high windows on the east and south walls (daylight) ----- */
  const winMat = keep(new THREE.MeshBasicMaterial({ map: keep(tex(windowTexture(5), 1, 1, false)), color: 0xffffff }));
  const sill = (grp: THREE.Group, u: number) => {
    plane(1.8, 1.2, winMat, u, 3.75, 0.02, grp);
    box(1.92, 0.06, 0.12, u, 3.1, 0.06, M_.white, grp);
  };
  const winRow = (grp: THREE.Group, len: number, first: number, step: number) => {
    const us: number[] = [];
    for (let u = -len / 2 + first; u <= len / 2 - first + 0.2; u += step) { sill(grp, u); us.push(u); }
    for (let i = 0; i + 1 < us.length; i++) pilaster(grp, (us[i] + us[i + 1]) / 2);
  };
  winRow(east, lenEW, 2.2, 3.4);
  winRow(south, lenNS, 2.6, 3.6);

  /* ----- benches along the walls ----- */
  // benches and coolers, re-parented in world space into one group per wall (they batch, and go with a cut-away wall)
  const furn = walls.map(() => { const f = new THREE.Group(); scene.add(f); return f; });
  const settle = (g: THREE.Group, wi: number) => { g.updateMatrixWorld(true); for (const ch of [...g.children]) furn[wi].attach(ch); scene.remove(g); };
  const bench = (len: number, x: number, z: number, along: "x" | "z", wi: number) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    if (along === "z") g.rotation.y = Math.PI / 2;
    scene.add(g);
    const seatY = 0.46;
    box(len, 0.05, 0.19, 0, seatY - 0.05, -0.11, M_.wood, g);
    box(len, 0.05, 0.19, 0, seatY - 0.05, 0.11, M_.wood, g);
    for (const s of [-1, 1]) {
      const lx = s * (len / 2 - 0.18);
      box(0.05, seatY - 0.05, 0.05, lx, 0, -0.17, M_.steel, g);
      box(0.05, seatY - 0.05, 0.05, lx, 0, 0.17, M_.steel, g);
      box(0.05, 0.05, 0.4, lx, seatY - 0.1, 0, M_.steel, g);
      box(0.05, 0.04, 0.4, lx, 0.1, 0, M_.steel, g);
    }
    box(len - 0.36, 0.04, 0.04, 0, 0.12, 0, M_.steel, g);
    settle(g, wi);
  };
  const off = 0.62; // bench centre from the wall face
  const runs = (from: number, to: number, skip: [number, number][]) => {
    // benches of ~2.4 between `from` and `to`, leaving the skipped spans free
    const out: [number, number][] = [];
    let a = from;
    const spans = [...skip].sort((p, q) => p[0] - q[0]);
    for (const [s0, s1] of [...spans, [to, to] as [number, number]]) {
      const b = Math.min(s0, to);
      let u = a;
      while (b - u >= 1.6) {
        const len = Math.min(2.4, b - u);
        out.push([u + len / 2, len]);
        u += len + 0.5;
      }
      a = Math.max(a, s1);
    }
    return out;
  };
  // north wall: free under the clock? benches run under it; leave the corners and the cooler
  const coolerN = xL + 1.0;
  for (const [u, len] of runs(xL + 1.7, xR - 0.6, [[cx - 1.4, cx + 1.4]])) bench(len, u, zBack + off, "x", 0);
  for (const [u, len] of runs(xL + 0.6, xR - 0.6, [])) bench(len, u, zFront - off, "x", 1);
  // west wall: free around the door
  for (const [u, len] of runs(zBack + 0.6, zFront - 0.6, [[cz - 1.6, cz + 1.6]])) bench(len, xL + off, u, "z", 2);
  const coolerE = zFront - 1.0;
  for (const [u, len] of runs(zBack + 0.6, zFront - 1.7, [])) bench(len, xR - off, u, "z", 3);

  /* ----- water coolers: north-west corner and by the east wall's south end ----- */
  const cooler = (x: number, z: number, ry: number, wi: number) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = ry;
    scene.add(g);
    box(0.4, 0.98, 0.38, 0, 0, 0, M_.white, g);
    box(0.3, 0.38, 0.02, 0, 0.42, 0.2, M_.cream, g);
    box(0.32, 0.03, 0.12, 0, 0.36, 0.25, M_.steel, g); // drip tray
    box(0.04, 0.05, 0.05, -0.07, 0.62, 0.21, M_.blue, g);
    box(0.04, 0.05, 0.05, 0.07, 0.62, 0.21, M_.red, g);
    const bt = add(new THREE.CylinderGeometry(0.16, 0.16, 0.42, 14), M_.bottle, 0, 1.2, 0, g);
    bt.castShadow = false;
    const nk = add(new THREE.CylinderGeometry(0.06, 0.12, 0.08, 10), M_.bottle, 0, 1.0, 0, g);
    nk.castShadow = false;
    add(new THREE.CylinderGeometry(0.045, 0.045, 0.34, 8), M_.white, 0.24, 0.62, 0.05, g); // cup tube
    settle(g, wi);
  };
  cooler(coolerN, zBack + 0.45, 0, 0);
  cooler(xR - 0.45, coolerE, -Math.PI / 2, 3);

  /* ----- the ceiling (seen only from below) and the fluorescent fittings ----- */
  const ct = keep(tex(ceilingTexture(8), lenNS / 2, lenEW / 2));
  const ceil = add(new THREE.PlaneGeometry(lenNS, lenEW).rotateX(Math.PI / 2), keep(new THREE.MeshLambertMaterial({ map: ct, emissive: 0xffffff, emissiveMap: ct, emissiveIntensity: 0.22 })), cx, WH, cz, scene, false);
  ceil.receiveShadow = false;
  const fittings = new THREE.Group();
  scene.add(fittings);
  const tubeMat = keep(new THREE.MeshBasicMaterial({ color: new THREE.Color(0xeef6ff).multiplyScalar(2.6) }));
  const housing = flat(0xe8e8e2, { emissive: 0xffffff, emissiveIntensity: 0.15 });
  const nx = Math.max(2, Math.round(lenNS / 3.6)), nz = Math.max(2, Math.round(lenEW / 3.6));
  const lamps: THREE.Vector3[] = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
    const lx = xL + (lenNS * (i + 0.5)) / nx, lz = zBack + (lenEW * (j + 0.5)) / nz;
    lamps.push(new THREE.Vector3(lx, ROOM.lampY, lz));
    box(0.34, 0.07, 1.5, lx, ROOM.lampY + 0.04, lz, housing, fittings, false);
    for (const s of [-1, 1]) {
      const tb = add(new THREE.CylinderGeometry(0.035, 0.035, 1.4, 6).rotateX(Math.PI / 2), tubeMat, lx + s * 0.08, ROOM.lampY, lz, fittings, false);
      tb.castShadow = false;
      box(0.012, WH - ROOM.lampY - 0.1, 0.012, lx, ROOM.lampY + 0.1, lz + s * 0.6, M_.dark, fittings, false);
    }
  }
  // the light pools on the floor and a faint wash on the walls (additive, cool)
  const pt = keep(poolTexture());
  const poolMat = keep(new THREE.MeshBasicMaterial({ map: pt, color: new THREE.Color(0xdfeeff).multiplyScalar(0.11), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
  const poolGeo = keep(new THREE.PlaneGeometry(2.6, 3.4).rotateX(-Math.PI / 2));
  const pools = new THREE.Group();
  scene.add(pools);
  for (const l of lamps) {
    const m = new THREE.Mesh(poolGeo, poolMat);
    m.position.set(l.x, 0.012, l.z);
    pools.add(m);
  }

  /* ----- lights: soft cool fill from everywhere, a high key for gentle contact shadows ----- */
  const hemi = new THREE.HemisphereLight(0xf2f6ff, 0xc2b6a0, 1.05);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xfff8ee, 1.75);
  key.position.set(cx - 6, 30, cz + 9);
  key.target.position.set(cx, 0, cz);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  const half = Math.max(lenNS, lenEW) / 2 + 2;
  Object.assign(key.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 5, far: 80 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.03;
  key.shadow.radius = 3;
  scene.add(key, key.target);
  // a couple of soft point lights under the fittings: brighter middle of the room, falloff into the corners
  for (const [u, v] of [[0.3, 0.35], [0.7, 0.65]]) {
    const pl = new THREE.PointLight(0xeef4ff, 6, Math.max(lenNS, lenEW) * 0.9, 1.6);
    pl.position.set(xL + lenNS * u, ROOM.lampY - 0.4, zBack + lenEW * v);
    scene.add(pl);
  }

  batchStatic([scene, north, south, west, east, fittings, ...furn, pools, ...walls.map((w) => w.stub)], keep);
  void r;

  let fitHidden = false;
  return {
    bounds: { xL, xR, zFront, zBack },
    wallH: WH,
    update(_now, minutes) {
      const m = ((minutes % 720) + 720) % 720;
      minH.rotation.z = -(m / 60) * Math.PI * 2;
      hourH.rotation.z = -(m / 720) * Math.PI * 2;
      // the second hand steps once a second of replay time
      secH.rotation.z = -(Math.floor((m * 60) % 60) / 60) * Math.PI * 2;
    },
    view(cam) {
      // the fittings would block the view from above them
      const hide = cam.position.y > ROOM.lampY - 0.15;
      if (hide !== fitHidden) { fitHidden = hide; fittings.visible = !hide; }
      for (const w of walls) {
        const out = cam.position.clone().sub(w.p).dot(w.n) < 0.25;
        if (out !== w.cut) { w.cut = out; w.group.visible = !out; w.stub.visible = out; furn[walls.indexOf(w)].visible = !out; }
      }
    },
    dispose() { for (const d of disposables) d.dispose(); },
  };
}

