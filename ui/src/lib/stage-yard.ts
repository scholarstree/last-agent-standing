/*
 * The "yard" set for the 3D stage replay: a sunny sand yard closed in by high painted walls, an old tree at the far
 * end and the giant doll beside it. Original design (our own mural and layout). Plain code, seeded textures;
 * it only knows the field size, the line and where the Watcher stands. Deliberately bare: walls (dusty-rose plaster
 * with pilasters and a cornice, a painted sky above), gate, ground, lines (the finish a red decal), tree, the doll's
 * plinth and the gun ports (slots in the plaster). The red light is carried by the mood, the doll's eyes and the
 * camera, not by lamps.
 *
 * World axes: x along the field width, z = -(row + 0.5) (north = -z), y up. The doll stands north of
 * the finish on a low plinth; the tree is beside her, a little behind, towards the side with more room.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { tex, metalTexture, stoneTexture, mulberry } from "@/lib/stage-art";
import {
  sandTexture, yardFieldTexture, concreteTexture, muralTexture, doorTexture, plateTexture, barkTexture,
  foliageTexture, dappleTexture, skyMaterial, finishLineTexture, FINISH, MURAL, type MuralOpts,
} from "@/lib/yard-art";

export interface SetGeo {
  W: number; H: number; beyond: number; line: number | null;
  wx: number; wz: number; platTop: number;
}

export interface Stage {
  hemi: THREE.HemisphereLight;
  key: THREE.DirectionalLight;
  bounds: { xL: number; xR: number; zFront: number; zBack: number };
  /** Advance the set's animated parts. red = eased 0..1 red-light mood; isRed = the turn's actual light. */
  update(red: number, isRed: boolean, now: number): void;
  /** Per-frame camera hook (cutaways, sky dome); called after the camera is placed. */
  view?(cam: THREE.PerspectiveCamera): void;
  dispose(): void;
}

/** Box whose UVs are in world units / (tw, th), so repeating textures keep their texel size on any box. */
export function wbox(w: number, h: number, d: number, tw = 1, th = 1) {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const spans = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let v = 0; v < 4; v++) {
    const i = f * 4 + v;
    uv.setXY(i, (uv.getX(i) * spans[f][0]) / tw, (uv.getY(i) * spans[f][1]) / th);
  }
  return g;
}

/** Batch the static set: one draw call per material and parent instead of one per box (single-material meshes only). */
export function batchStatic(parents: THREE.Object3D[], keep: <T extends { dispose(): void }>(x: T) => T) {
  for (const parent of parents) {
    const groups = new Map<string, THREE.Mesh[]>();
    for (const o of parent.children) {
      const m = o as THREE.Mesh;
      if (!m.isMesh || (m as unknown as THREE.InstancedMesh).isInstancedMesh || Array.isArray(m.material) || m.userData.keep) continue;
      const k = `${(m.material as THREE.Material).uuid}:${m.castShadow}`;
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(m);
    }
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const geos = list.map((m) => { m.updateMatrix(); return m.geometry.clone().applyMatrix4(m.matrix); });
      const merged = mergeGeometries(geos);
      geos.forEach((x) => x.dispose());
      if (!merged) continue;
      keep(merged);
      const mm = new THREE.Mesh(merged, list[0].material);
      mm.castShadow = list[0].castShadow; mm.receiveShadow = true;
      for (const m of list) parent.remove(m);
      parent.add(mm);
    }
  }
}

/** Yard dimensions in world units (a contestant is ~1.55 units tall, the doll ~3.8). */
export const YARD = {
  /** wall height: ~5.8x a contestant, so from every shot the walls close the view and only sky shows above them */
  wallH: 9.0,
  /** the hidden gun ports high on the side walls: their height and spacing along the wall */
  portY: 4.3,
  /** what is left of a wall the camera has cut away: the painted fence and the base */
  stubH: 1.3,
  portEvery: 3,
  /** wall thickness */
  wallT: 0.4,
  /** room between the field edge and the side walls */
  margin: 3.0,
  /** the south wall, behind the start line */
  front: 4.0,
  /** room north of the doll up to the north wall */
  back: 4.6,
  /** the doll's plinth height and her distance north of the finish edge */
  plinth: 0.3,
  dollBack: 2.3,
  /** the tree: this far to the side of the doll and behind her */
  treeDx: 2.2,
  treeDz: 1.0,
};

/** The tree goes to the doll's right (+x) unless the side wall is too close. */
/** Layer for cut-away walls: seen by the sun's shadow camera only. */
const CUT_LAYER = 1;

export const yardTreeSide = (W: number, wx: number) => (wx + YARD.treeDx + 1.2 <= W + YARD.margin - 0.4 ? 1 : -1);

export interface YardStage extends Stage {
  tree: { x: number; z: number; side: number; top: number; canopyR: number };
  /** gun ports on the side walls (world position of the slot, side -1 west / 1 east, flash material) */
  ports: { x: number; y: number; z: number; side: number; flash: THREE.MeshBasicMaterial }[];
  /** height of a cut-away wall's stub, and whether the side wall (-1 west, 1 east) is cut away right now */
  stubH: number;
  wallCut(side: number): boolean;
  wallH: number;
}

export function buildYard(scene: THREE.Scene, g: SetGeo): YardStage {
  const { W, H, beyond, line, wx, wz, platTop } = g;
  const D = H + beyond;
  const WH = YARD.wallH, T = YARD.wallT;
  const xL = -YARD.margin, xR = W + YARD.margin, zFront = YARD.front, zBack = wz - YARD.back;
  const cx = (xL + xR) / 2, cz = (zFront + zBack) / 2;
  const side = yardTreeSide(W, wx);
  const tx = wx + side * YARD.treeDx, tz = wz - YARD.treeDz;
  const disposables: { dispose(): void }[] = [];
  const keep = <T2 extends { dispose(): void }>(x: T2) => { disposables.push(x); return x; };
  const r = mulberry(4242);

  /* ----- materials ----- */
  const lam = (c: HTMLCanvasElement | THREE.Texture, o: THREE.MeshLambertMaterialParameters = {}) =>
    keep(new THREE.MeshLambertMaterial({ map: c instanceof THREE.Texture ? c : keep(tex(c)), ...o }));
  const M = {
    concrete: lam(concreteTexture(3)),
    coping: lam(concreteTexture(5, 0xcdc6b6)),
    cap: lam(concreteTexture(6, 0x8f8a80)),
    base: lam(concreteTexture(8, 0x4a3c34)),
    /** the pilasters, port surrounds and frieze moulding: pale warm plaster over stone */
    plaster: lam(concreteTexture(21, 0xd4c7ad)),
    plasterDk: lam(concreteTexture(22, 0xb8a98e)),
    brass: lam(metalTexture(0xa88a52)),
    stone: lam(stoneTexture(4)),
    iron: lam(metalTexture(0x4a4f52)),
    steel: lam(metalTexture(0x8c9294)),
    bark: lam(barkTexture(7), { flatShading: true }),
    leaf: [0x3d7434, 0x56943c, 0x7cb24a].map((c, i) => lam(foliageTexture(30 + i, c))),
  };
  const glow = (c: number) => keep(new THREE.MeshBasicMaterial({ color: c }));

  const add = (geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], x: number, y: number, z: number, parent: THREE.Object3D = scene, shadow = true) => {
    keep(geo);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = shadow; m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const box = (w: number, h: number, d: number, x: number, y0: number, z: number, mat: THREE.Material | THREE.Material[], tw = 1, th = 1, parent?: THREE.Object3D) =>
    add(wbox(w, h, d, tw, th), mat, x, y0 + h / 2, z, parent);
  const plane = (w: number, h: number, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = scene, ry = 0, rx = 0) => {
    const m = add(new THREE.PlaneGeometry(w, h), mat, x, y, z, parent, false);
    m.rotation.set(rx, ry, 0, "YXZ");
    return m;
  };
  /** A cylinder from a to b. */
  const limb = (a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number, mat: THREE.Material, parent: THREE.Object3D = scene, seg = 6) => {
    const len = a.distanceTo(b);
    const m = add(new THREE.CylinderGeometry(r1, r0, len, seg, 1), mat, 0, 0, 0, parent);
    m.position.copy(a).lerp(b, 0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    return m;
  };

  /* ----- ground ----- */
  const fw = xR - xL + 2 * T, fd = zFront - zBack + 2 * T; // just under the walls: nothing outside but sky
  const st = keep(tex(sandTexture(11), fw / 4, fd / 4));
  add(new THREE.PlaneGeometry(fw, fd).rotateX(-Math.PI / 2), lam(st), cx, 0, cz, scene, false);
  add(new THREE.PlaneGeometry(W, D).rotateX(-Math.PI / 2), lam(yardFieldTexture(W, D, H, line, 12)), W / 2, 0.012, -D / 2, scene, false);
  // the finish line: a bold red painted decal laid just over the field across its whole width, between the last row
  // and the first row past it (at the far edge when the field has no line); emissive so it holds its red in every mood
  const finishRow = line !== null ? line + 1 : H;
  let finishMat: THREE.MeshLambertMaterial;
  {
    const fc = finishLineTexture(W + 0.2, 31);
    const ft = keep(tex(fc));
    finishMat = keep(new THREE.MeshLambertMaterial({
      map: ft, emissiveMap: ft, emissive: 0xffffff, emissiveIntensity: 0.1,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }));
    const fl = add(new THREE.PlaneGeometry(fc.width / FINISH.px, fc.height / FINISH.px).rotateX(-Math.PI / 2), finishMat, W / 2, 0.02, -finishRow, scene, false);
    fl.renderOrder = 1;
  }

  /*
   * ----- walls: concrete, a painted mural on the inside face (sky over a plaster wainscot), slim plaster pilasters,
   * a brass dado rail, a coping; each wall a group so the camera can cut it away -----
   */
  interface Wall { group: THREE.Group; stub: THREE.Group; p: THREE.Vector3; n: THREE.Vector3; cut: boolean }
  const walls: Wall[] = [];
  const PW = 0.44, PD = 0.12; // pilaster width and depth
  /** `posts` and `portsU` are local x positions along the wall (-len/2..len/2) */
  const makeWall = (len: number, x: number, z: number, ry: number, seed: number, posts: number[], portsU: number[] = [], keepOut?: [number, number]) => {
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    group.rotation.y = ry;
    scene.add(group);
    box(len, WH, T, 0, 0, -T / 2, M.concrete, 2, 2, group);
    const f = (u: number) => (u + len / 2) / len;
    const o: MuralOpts = {
      posts: posts.map(f), postW: PW, ports: portsU.map(f), portY: YARD.portY,
      keepOut: keepOut ? [f(keepOut[0]), f(keepOut[1])] : undefined,
    };
    // paint: a reduced diffuse plus an emissive base of the same texture, so the colours hold in full sun (no wash to
    // white) and in shade (no blue-grey cast from the sky fill)
    const mt = keep(tex(muralTexture(len, WH, seed, o)));
    const paintMat = (m: THREE.Texture) => keep(new THREE.MeshLambertMaterial({ map: m, color: 0x9a9a9a, emissiveMap: m, emissive: 0xffffff, emissiveIntensity: 0.32 }));
    const mural = add(new THREE.PlaneGeometry(len, WH), paintMat(mt), 0, WH / 2, 0.012, group, false);
    mural.receiveShadow = true;
    box(len + 0.04, 0.2, T + 0.24, 0, WH, -T / 2 + 0.02, M.cap, 2, 2, group);
    box(len, MURAL.skirt, 0.06, 0, 0, 0.03, M.base, 2, 2, group); // umber skirting along the foot
    box(len, 0.07, 0.07, 0, MURAL.dado - 0.07, 0.035, M.brass, 2, 2, group); // the dado rail's brass bead
    box(len, 0.1, 0.1, 0, WH - MURAL.frieze - 0.02, 0.05, M.plasterDk, 2, 2, group); // a moulding under the frieze
    // the cornice that caps the plaster wall: the painted sky rises above it
    box(len, 0.1, 0.16, 0, MURAL.cornice - 0.1, 0.08, M.plaster, 2, 2, group);
    box(len, 0.08, 0.1, 0, MURAL.cornice - MURAL.corniceH, 0.05, M.plasterDk, 2, 2, group);
    // the pilasters: shaft, a stepped base and a capital that carries the moulding
    const pilaster = (u: number, top: number, parent: THREE.Group) => {
      box(PW + 0.16, 0.5, PD + 0.08, u, 0, (PD + 0.08) / 2, M.plasterDk, 1, 1, parent);
      box(PW + 0.08, 0.08, PD + 0.04, u, 0.5, (PD + 0.04) / 2, M.plaster, 1, 1, parent);
      box(PW, top - 0.58, PD, u, 0.58, PD / 2, M.plaster, 1, 1, parent);
      if (top > YARD.stubH) {
        // the capital carries the cornice
        box(PW + 0.08, 0.08, PD + 0.04, u, top - 0.42, (PD + 0.04) / 2, M.plasterDk, 1, 1, parent);
        box(PW + 0.18, 0.24, PD + 0.1, u, top - 0.34, (PD + 0.1) / 2, M.plaster, 1, 1, parent);
      }
    };
    for (const u of posts) pilaster(u, MURAL.cornice - 0.1, group);
    // the cutaway stub: the foot of the same wall, its paint, skirting and pilaster stumps, with a cap
    const SH = YARD.stubH;
    const stub = new THREE.Group();
    stub.position.copy(group.position); stub.rotation.y = ry;
    box(len, SH, T, 0, 0, -T / 2, M.concrete, 2, 2, stub);
    const st2 = keep(mt.clone());
    st2.repeat.set(1, SH / WH);
    st2.needsUpdate = true;
    add(new THREE.PlaneGeometry(len, SH), paintMat(st2), 0, SH / 2, 0.012, stub, false);
    box(len, MURAL.skirt, 0.06, 0, 0, 0.03, M.base, 2, 2, stub);
    for (const u of posts) pilaster(u, SH, stub);
    box(len + 0.04, 0.14, T + 0.2, 0, SH, -T / 2 + 0.02, M.cap, 2, 2, stub);
    stub.visible = false;
    scene.add(stub);
    const n = new THREE.Vector3(Math.sin(ry), 0, Math.cos(ry));
    walls.push({ group, stub, p: new THREE.Vector3(x, 0, z), n, cut: false });
    return group;
  };
  const lenNS = xR - xL + 2 * T, lenEW = zFront - zBack;
  // where the gun ports go (z along the side walls)
  const fin = line !== null ? line + 1 : H;
  const portZ: number[] = [];
  for (let row = 1; row < fin + YARD.portEvery; row += YARD.portEvery) portZ.push(-Math.min(row + 0.5, fin + 0.5));
  // west wall: local +x runs north, so a world z sits at u = (zFront - z) - len / 2; east wall: u = (z - zBack) - len / 2
  const westU = portZ.map((z) => zFront - z - lenEW / 2), eastU = portZ.map((z) => z - zBack - lenEW / 2);
  /** pilasters on a side wall: one midway between neighbouring ports, then on at the port spacing to both ends */
  const sidePosts = (pu: number[]) => {
    const s = [...pu].sort((a, b) => a - b), out: number[] = [];
    const step = YARD.portEvery;
    for (let i = 0; i < s.length - 1; i++) out.push((s[i] + s[i + 1]) / 2);
    const lo = s.length > 1 ? (s[0] + s[1]) / 2 : s[0] + step / 2, hi = out.length ? out[out.length - 1] : lo;
    for (let u = lo - step; u > -lenEW / 2 + 0.7; u -= step) out.push(u);
    for (let u = hi + step; u < lenEW / 2 - 0.7; u += step) out.push(u);
    if (s.length === 1) out.push(lo);
    return out.filter((u) => s.every((p) => Math.abs(u - p) > 0.75));
  };
  /** pilasters on an end wall: evenly spaced, about every 3.2 units, clear of `skip` */
  const endPosts = (len: number, skip?: [number, number]) => {
    const nb = Math.max(2, Math.round(len / 3.2)), out: number[] = [];
    for (let k = 1; k < nb; k++) {
      const u = -len / 2 + (len * k) / nb;
      if (!skip || u < skip[0] - 0.4 || u > skip[1] + 0.4) out.push(u);
    }
    return out;
  };
  // the gate: a closed steel double door in the south wall, near the west corner (south wall local +x = world -x)
  const gateU = cx - (xL + 2.3);
  const gateSpan: [number, number] = [gateU - 1.05, gateU + 1.05];
  makeWall(lenNS, cx, zBack, 0, 101, endPosts(lenNS));
  const south = makeWall(lenNS, cx, zFront, Math.PI, 102, endPosts(lenNS, gateSpan), [], gateSpan);
  makeWall(lenEW, xL, cz, Math.PI / 2, 103, sidePosts(westU), westU);
  makeWall(lenEW, xR, cz, -Math.PI / 2, 104, sidePosts(eastU), eastU);
  plane(1.7, 2.55, lam(doorTexture()), gateU, 1.275, 0.03, south);
  box(0.14, 2.75, 0.12, gateU - 0.92, 0, 0.06, M.iron, 1, 1, south);
  box(0.14, 2.75, 0.12, gateU + 0.92, 0, 0.06, M.iron, 1, 1, south);
  box(1.98, 0.16, 0.14, gateU, 2.6, 0.07, M.iron, 1, 1, south);
  plane(1.1, 0.25, lam(plateTexture("GATE B", "#f2eee2", 0x2e3a36)), gateU, 3.0, 0.05, south);

  /* ----- the doll's plinth ----- */
  add(new THREE.CylinderGeometry(1.15, 1.28, platTop, 12), M.stone, wx, platTop / 2, wz);
  add(new THREE.CylinderGeometry(1.3, 1.36, 0.06, 12), M.coping, wx, 0.03, wz);
  /*
   * the gun ports: on both side walls, one in each bay between two pilasters, a narrow dark slot sunk in a plaster
   * surround (lintel, jambs, a projecting sill) so they read as part of the architecture; parented to their wall so
   * the cutaway takes them too
   */
  const ports: { x: number; y: number; z: number; side: number; flash: THREE.MeshBasicMaterial }[] = [];
  const slotMat = glow(0x141516);
  const PY = YARD.portY, SW = 0.78, SHt = 0.22; // slot width and height
  for (const pz of portZ) {
    for (const sd of [-1, 1]) {
      const fx = sd < 0 ? xL : xR;
      const flash = glow(0x0b0b0c);
      const wallG = walls[sd < 0 ? 2 : 3].group;
      const out = (d: number) => fx - sd * d;
      const slot = add(new THREE.PlaneGeometry(SW, SHt), slotMat, out(0.074), PY, pz, scene, false);
      slot.rotation.y = -sd * Math.PI / 2;
      const parts = [
        slot,
        box(0.03, 0.04, SW, out(0.085), PY + SHt / 2 - 0.04, pz, M.base), // the shadow under the slot's head
        box(0.05, SHt + 0.08, 0.04, out(0.095), PY - SHt / 2 - 0.04, pz - SW / 2 - 0.02, M.plasterDk), // reveals
        box(0.05, SHt + 0.08, 0.04, out(0.095), PY - SHt / 2 - 0.04, pz + SW / 2 + 0.02, M.plasterDk),
        box(0.12, 0.05, SW + 0.16, out(0.12), PY - SHt / 2 - 0.05, pz, M.plasterDk), // a small sill
        add(new THREE.PlaneGeometry(0.46, 0.1), flash, out(0.08), PY - 0.01, pz, scene, false),
      ];
      parts[parts.length - 1].rotation.y = -sd * Math.PI / 2;
      for (const m of parts) { m.userData.keep = true; wallG.attach(m); }
      ports.push({ x: fx - sd * 0.12, y: PY, z: pz, side: sd, flash });
    }
  }
  /* ----- the tree ----- */
  const tree = new THREE.Group();
  scene.add(tree);
  const limbsG = new THREE.Group(); // the limbs inside the crown: hidden with it in the reverse shot
  scene.add(limbsG);
  const canopy = new THREE.Group();
  const crownY = 2.6;
  canopy.position.set(tx, crownY, tz);
  scene.add(canopy);
  {
    // trunk: stacked tapering low-poly sections with a slight lean, and a flared base
    const lean = new THREE.Vector3(-side * 0.18, 0, 0.1);
    const pts = [new THREE.Vector3(tx, 0, tz), new THREE.Vector3(tx, 1.1, tz).addScaledVector(lean, 0.6), new THREE.Vector3(tx, 2.2, tz).addScaledVector(lean, 1.2), new THREE.Vector3(tx, crownY + 0.2, tz).addScaledVector(lean, 1.1)];
    const radii = [0.62, 0.5, 0.42, 0.36];
    for (let i = 0; i < pts.length - 1; i++) limb(pts[i], pts[i + 1], radii[i], radii[i + 1], M.bark, tree, 7);
    add(new THREE.CylinderGeometry(0.6, 0.95, 0.45, 7), M.bark, tx, 0.2, tz, tree);
    // roots: tapered wedges radiating out and sinking into the sand
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2 + 0.4 + r() * 0.4;
      const len = 1.0 + r() * 0.8;
      limb(new THREE.Vector3(tx + Math.cos(a) * 0.45, 0.32, tz + Math.sin(a) * 0.45), new THREE.Vector3(tx + Math.cos(a) * (0.45 + len), -0.06, tz + Math.sin(a) * (0.45 + len)), 0.22, 0.05, M.bark, tree, 5);
    }
    // main limbs up into the crown
    const top = pts[3];
    const limbs: [number, number, number][] = [[-side * 1.8, 1.1, 0.7], [side * 1.6, 1.3, -0.5], [0.2, 1.8, 1.3], [-0.3, 1.6, -1.4]];
    for (const [dx, dy, dz] of limbs) limb(top, new THREE.Vector3(top.x + dx, top.y + dy, top.z + dz), 0.24, 0.1, M.bark, limbsG, 6);
    // a low branch on the outer side, away from the doll
    limb(new THREE.Vector3(tx, 2.2, tz).addScaledVector(lean, 1.0), new THREE.Vector3(tx + side * 1.8, 3.1, tz + 1.0), 0.16, 0.07, M.bark, tree, 6);
  }
  // canopy: lumpy flat-shaded blobs in three greens; jittered by position so shared vertices move together
  const blobGeo = (rad: number, seed: number) => {
    const geo = new THREE.IcosahedronGeometry(rad, 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const h = Math.sin(v.x * 12.9898 + v.y * 78.233 + v.z * 37.719 + seed) * 43758.5453;
      const k = 1 + ((h - Math.floor(h)) - 0.5) * 0.22;
      v.multiplyScalar(k);
      v.y *= 0.82;
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    geo.computeVertexNormals();
    return geo;
  };
  // [x, y, z, radius, tone] around the crown point: a wide, slightly flattened dome
  const blobs: [number, number, number, number, number][] = [
    [0, 2.9, 0, 1.7, 1], [0.3, 3.7, -0.3, 1.25, 2], [-0.6, 3.5, 0.6, 1.1, 2],
    [-2.0, 2.2, 0.5, 1.3, 0], [2.0, 2.3, -0.3, 1.35, 1], [0.4, 2.1, 1.9, 1.25, 1], [-0.4, 2.3, -1.9, 1.3, 0],
    [-1.4, 3.1, 1.3, 1.1, 2], [1.5, 3.2, 1.0, 1.05, 1], [1.3, 3.0, -1.5, 1.1, 2], [-1.6, 2.9, -1.2, 1.05, 1],
    [-side * 2.9, 1.7, 1.0, 0.95, 0], [side * 2.8, 1.8, 0.3, 0.95, 0], [0.2, 1.5, 0.4, 1.2, 0], [-1.0, 1.6, 1.6, 0.9, 1], [1.1, 1.7, 1.4, 0.85, 2],
  ];
  const dapple = keep(dappleTexture(77));
  dapple.repeat.set(2, 2);
  const dappleDepth = keep(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, alphaMap: dapple, alphaTest: 0.5 }));
  blobs.forEach(([bx, by, bz, br, tone], i) => {
    const m = add(blobGeo(br, i * 3.7), M.leaf[tone], bx, by, bz, canopy);
    m.rotation.set(r() * 0.6, r() * Math.PI, r() * 0.6);
  });
  // small tufts scattered over the crown's surface break the outline into leafy clumps
  for (let i = 0; i < 34; i++) {
    const [bx, by, bz, br] = blobs[Math.floor(r() * blobs.length)];
    const th = r() * Math.PI * 2, ph = Math.acos(1 - r() * 1.3);
    const d = br * 0.92;
    add(blobGeo(0.38 + r() * 0.32, 90 + i), M.leaf[Math.floor(r() * 3)], bx + Math.sin(ph) * Math.cos(th) * d, by + Math.cos(ph) * d * 0.82, bz + Math.sin(ph) * Math.sin(th) * d, canopy);
  }
  const canopyR = 3.6, treeTop = crownY + 3.7 + 1.1;

  /*
   * ----- outside: a sand apron at ground level fading into haze, so a view past a cut-away wall sees ground, not sky
   * below the horizon; above the wall tops there is only sky (gradient and blocky clouds, see skyMaterial) -----
   */
  const apronR = 140;
  const ap = keep(tex(sandTexture(15), (apronR * 2) / 4, (apronR * 2) / 4));
  add(new THREE.PlaneGeometry(apronR * 2, apronR * 2).rotateX(-Math.PI / 2), lam(ap, { color: 0xe8ddca }), cx, -0.03, cz, scene, false);
  const hazeIn = Math.hypot(xR - xL, zFront - zBack) / 2 + 2;
  const hazeGeo = keep(new THREE.RingGeometry(hazeIn, apronR, 64, 6).rotateX(-Math.PI / 2));
  {
    const pos = hazeGeo.attributes.position as THREE.BufferAttribute;
    const rgba = new Float32Array(pos.count * 4);
    for (let i = 0; i < pos.count; i++) {
      const u = (Math.hypot(pos.getX(i), pos.getZ(i)) - hazeIn) / (apronR - hazeIn);
      rgba.set([1, 1, 1, Math.min(1, Math.pow(Math.max(0, u), 0.6) * 1.15)], i * 4);
    }
    hazeGeo.setAttribute("color", new THREE.BufferAttribute(rgba, 4));
  }
  const hazeMat = keep(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, fog: false }));
  const haze = new THREE.Mesh(hazeGeo, hazeMat);
  haze.position.set(cx, -0.02, cz);
  haze.renderOrder = -0.5;
  scene.add(haze);
  const sky = new THREE.Mesh(keep(new THREE.SphereGeometry(150, 24, 12)), keep(skyMaterial()));
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  scene.add(sky);

  // falling leaves
  const NL = 26;
  const lr = Array.from({ length: NL * 4 }, () => r());
  const lpos = new Float32Array(NL * 3);
  const lcol = new Float32Array(NL * 3);
  for (let i = 0; i < NL; i++) {
    const c = new THREE.Color([0x7cb24a, 0xc9b24a, 0x56943c][i % 3]);
    lcol.set([c.r, c.g, c.b], i * 3);
  }
  const lg = keep(new THREE.BufferGeometry());
  lg.setAttribute("position", new THREE.BufferAttribute(lpos, 3));
  lg.setAttribute("color", new THREE.BufferAttribute(lcol, 3));
  const leaves = new THREE.Points(lg, keep(new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors: true })));
  leaves.frustumCulled = false;
  scene.add(leaves);

  /* ----- lights ----- */
  const hemi = new THREE.HemisphereLight(0xcfe6ff, 0xcdb08a, 0.95);
  scene.add(hemi);
  const sunDir = new THREE.Vector3(side * 0.45, 1.25, 0.22).normalize();
  const key = new THREE.DirectionalLight(0xfff1d8, 2.7);
  key.target.position.set(cx, 0, cz);
  key.position.copy(key.target.position).addScaledVector(sunDir, 50);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  const half = Math.max(xR - xL, zFront - zBack) / 2 + 4;
  Object.assign(key.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 10, far: 100 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.camera.layers.enable(CUT_LAYER); // cut-away walls still cast their shadows
  key.shadow.bias = -0.0005;
  key.shadow.normalBias = 0.04;
  scene.add(key, key.target);
  (sky.material as THREE.ShaderMaterial).uniforms.sunDir.value.copy(sunDir);

  /* ----- batch the static pieces ----- */
  batchStatic([scene, tree, limbsG, canopy, ...walls.flatMap((w) => [w.group, w.stub])], keep);
  for (const o of canopy.children) {
    const m = o as THREE.Mesh;
    if (m.isMesh) m.customDepthMaterial = dappleDepth;
  }

  const cG = { hemiSky: new THREE.Color(0xd4e8ff), hemiGround: new THREE.Color(0xcdb08a), key: new THREE.Color(0xfff0d6), zen: new THREE.Color(0x4a96dc), hor: new THREE.Color(0xc4def0), glow: new THREE.Color(0xfff0c0) };
  const cR = { hemiSky: new THREE.Color(0xa8b4d0), hemiGround: new THREE.Color(0x9a8a80), key: new THREE.Color(0xd8dcff), zen: new THREE.Color(0x6f8cb4), hor: new THREE.Color(0xc0c8d6), glow: new THREE.Color(0xd8d8e8) };
  const skyU = (sky.material as THREE.ShaderMaterial).uniforms;
  let crownCut = false;

  return {
    hemi, key,
    bounds: { xL, xR, zFront, zBack },
    tree: { x: tx, z: tz, side, top: treeTop, canopyR },
    ports,
    stubH: YARD.stubH,
    wallCut: (sd) => walls[sd < 0 ? 2 : 3].cut,
    wallH: WH,
    update(red, _isRed, now) {
      const k = red;
      const mix = (a: number, b: number) => a + (b - a) * k;
      hemi.intensity = mix(0.95, 0.85);
      hemi.color.copy(cG.hemiSky).lerp(cR.hemiSky, k);
      hemi.groundColor.copy(cG.hemiGround).lerp(cR.hemiGround, k);
      key.intensity = mix(2.7, 1.8);
      // the red line glows a little more under the red light's cool, desaturated grade, so it stays signal red
      finishMat.emissiveIntensity = mix(0.1, 0.7);
      key.color.copy(cG.key).lerp(cR.key, k);
      (skyU.zenith.value as THREE.Color).copy(cG.zen).lerp(cR.zen, k);
      (skyU.horizon.value as THREE.Color).copy(cG.hor).lerp(cR.hor, k);
      (skyU.glow.value as THREE.Color).copy(cG.glow).lerp(cR.glow, k);
      hazeMat.color.copy(skyU.horizon.value as THREE.Color); // the apron fades into the sky's own horizon
      // the canopy sways in the breeze
      canopy.rotation.z = Math.sin(now * 0.0011) * 0.012 + Math.sin(now * 0.0029 + 1) * 0.005;
      canopy.rotation.x = Math.sin(now * 0.0009 + 2) * 0.01;
      skyU.time.value = now;
      // falling leaves drift down from the crown and loop
      for (let i = 0; i < NL; i++) {
        const fall = crownY + 2.6;
        const t = (now * 0.00008 * (0.6 + lr[i * 4]) + lr[i * 4 + 1]) % 1;
        const a = lr[i * 4 + 2] * Math.PI * 2, rr = 0.6 + lr[i * 4 + 3] * canopyR;
        lpos[i * 3] = tx + Math.cos(a) * rr + Math.sin(now * 0.002 + i) * 0.35 + t * 1.2;
        lpos[i * 3 + 1] = fall * (1 - t) + 0.03;
        lpos[i * 3 + 2] = tz + Math.sin(a) * rr + Math.cos(now * 0.0017 + i * 1.3) * 0.25 + t * 0.8;
      }
      lg.attributes.position.needsUpdate = true;
    },
    view(cam) {
      sky.position.copy(cam.position);
      // seen from behind the tree (the reverse shot over the doll's shoulder) the crown would hide her and the field:
      // it leaves the camera's layer and only keeps casting its dappled shadow
      const behindTree = cam.position.z < tz + 0.8 && Math.abs(cam.position.x - tx) < canopyR + 6 && cam.position.y < treeTop + 4;
      if (behindTree !== crownCut) { crownCut = behindTree; for (const g of [canopy, limbsG]) g.traverse((o) => o.layers.set(behindTree ? CUT_LAYER : 0)); }
      // cut away a wall when the camera stands outside it (or just inside, too close to see past it)
      for (const w of walls) {
        const out = cam.position.clone().sub(w.p).dot(w.n) < 0.25;
        if (out !== w.cut) {
          w.cut = out;
          w.group.traverse((o) => o.layers.set(out ? CUT_LAYER : 0));
          w.stub.visible = out;
        }
      }
    },
    dispose() { for (const d of disposables) d.dispose(); },
  };
}

