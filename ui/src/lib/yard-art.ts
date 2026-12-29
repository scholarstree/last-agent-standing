/*
 * Pixel-art textures for the "yard" set of the 3D stage replay: a sunny walled sand yard with painted walls, an old
 * tree and the doll. Original design: a trompe-l'oeil sky over dusty-rose plaster, raked sand, worn white start and
 * side lines and a bold red finish line.
 * Everything is procedural and seeded (mulberry), so the yard looks the same on every load.
 */
import * as THREE from "three";
import { canvas, drawText, grain, mulberry, rect, textW, type Ctx, type R } from "@/lib/stage-art";

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** Filled pixel disc (no anti-aliasing). */
function disc(x: Ctx, c: number, cx: number, cy: number, r: number, k = 1) {
  for (let j = -Math.ceil(r); j <= Math.ceil(r); j++) {
    const half = Math.floor(Math.sqrt(Math.max(0, r * r - j * j)) + 0.35);
    if (half >= 0 && r * r - j * j >= 0) rect(x, c, Math.round(cx - half), Math.round(cy + j), half * 2 + 1, 1, k);
  }
}
/** Same disc wrapped horizontally and vertically (for tiling textures). */
function discWrap(x: Ctx, c: number, cx: number, cy: number, r: number, k = 1) {
  const { width: w, height: h } = x.canvas;
  for (const ox of [-w, 0, w]) for (const oy of [-h, 0, h]) disc(x, c, cx + ox, cy + oy, r, k);
}

/* ---------- ground ---------- */

export const SAND = 0xd9bb8c;

/** Packed sand around the field: 64 px = 4 units, tiling. Tonal patches, pebbles, the odd scuff. */
export function sandTexture(seed: number) {
  const [c, x] = canvas(64, 64);
  const r = mulberry(seed);
  rect(x, SAND, 0, 0, 64, 64);
  for (let n = 0; n < 14; n++) discWrap(x, SAND, r() * 64, r() * 64, 3 + r() * 7, 0.95 + r() * 0.08);
  for (let n = 0; n < 160; n++) rect(x, SAND, Math.floor(r() * 64), Math.floor(r() * 64), 1, 1, r() < 0.5 ? 0.88 : 1.07);
  pebbles(x, r, 0, 0, 64, 64, 18);
  grain(x, 5, r);
  return c;
}

function pebbles(x: Ctx, r: R, x0: number, y0: number, w: number, h: number, n: number) {
  const cols = [0xaea392, 0x9c9284, 0xc4b8a2, 0xa8957a, 0xb6a894];
  for (let i = 0; i < n; i++) {
    const px = x0 + Math.floor(r() * (w - 2)), py = y0 + Math.floor(r() * (h - 2));
    const cc = cols[Math.floor(r() * cols.length)];
    const big = r() < 0.3;
    rect(x, 0x9a8160, px + 1, py + (big ? 2 : 1), big ? 2 : 1, 1); // contact shadow, down-right
    rect(x, cc, px, py, big ? 2 : 1, big ? 2 : 1);
    rect(x, cc, px, py, 1, 1, 1.3); // highlight up-left
  }
}

/**
 * The playing field as one texture, 32 px per cell: raked sand (the rake direction alternates per cell, so the grid
 * reads without painted tiles), footprints and pebbles; a worn white start line, side lines and finish line; the cells
 * past the line are a paler, compacted painted zone with faint chalk hatching.
 */
export function yardFieldTexture(W: number, rows: number, H: number, line: number | null, seed: number) {
  const S = 32;
  const [c, x] = canvas(W * S, rows * S);
  const r = mulberry(seed);
  const finishRow = line !== null ? line + 1 : H; // first row past the line
  for (let row = 0; row < rows; row++) {
    for (let cc = 0; cc < W; cc++) {
      const px = cc * S, py = (rows - 1 - row) * S;
      const past = row >= finishRow;
      const base = past ? 0xe7d5b0 : 0xdcbe8f;
      rect(x, base, px, py, S, S, 0.97 + r() * 0.05);
      if (past) {
        // compacted, swept, chalk hatching (worn)
        for (let d = -S; d < S; d += 6) for (let i = 0; i < S; i++) {
          const yy = i, xx = i + d;
          if (xx < 0 || xx >= S || r() < 0.45) continue;
          rect(x, 0xf6f0e2, px + xx, py + yy, 1, 1, 0.97);
        }
        for (let n = 0; n < 6; n++) rect(x, base, px + Math.floor(r() * 30), py + Math.floor(r() * 30), 2, 1, 0.92);
      } else {
        // rake grooves: 5 passes per cell, alternating direction in a checkerboard
        const along = (cc + row) % 2 === 0;
        const ph = Math.floor(r() * 3);
        for (let g = 0; g < 6; g++) {
          const o = 2 + g * 5 + ph;
          if (o >= S - 1) continue;
          let wob = 0;
          for (let i = 0; i < S; i++) {
            if (r() < 0.12) wob = Math.max(-1, Math.min(1, wob + (r() < 0.5 ? -1 : 1)));
            if (r() < 0.05) continue;
            const a = o + wob;
            if (along) { rect(x, base, px + i, py + a, 1, 1, 0.82); rect(x, base, px + i, py + a - 1, 1, 1, 1.08); }
            else { rect(x, base, px + a, py + i, 1, 1, 0.82); rect(x, base, px + a - 1, py + i, 1, 1, 1.08); }
          }
        }
        // a footprint pair heading north
        if (r() < 0.45) {
          const fx = px + 6 + Math.floor(r() * 18), fy = py + 6 + Math.floor(r() * 16);
          for (const [dx, dy] of [[0, 0], [5, 7]]) {
            rect(x, base, fx + dx, fy + dy, 3, 4, 0.8); rect(x, base, fx + dx, fy + dy + 5, 3, 2, 0.8); // sole and heel
            rect(x, base, fx + dx, fy + dy - 1, 3, 1, 1.07);
          }
        }
        pebbles(x, r, px, py, S, S, 1 + Math.floor(r() * 2));
      }
      // shallow groove along the cell edge
      rect(x, base, px, py, S, 1, 0.92);
      rect(x, base, px, py, 1, S, 0.92);
    }
  }
  const paint = (x0: number, y0: number, w: number, h: number, wear: number) => {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const v = r();
      if (v < wear) continue;
      rect(x, 0xf4f1e8, x0 + i, y0 + j, 1, 1, v < wear + 0.08 ? 0.86 : 0.97 + r() * 0.05);
    }
    // ragged edges
    for (let i = 0; i < w; i += 1 + Math.floor(r() * 3)) if (r() < 0.3) rect(x, 0xf4f1e8, x0 + i, r() < 0.5 ? y0 - 1 : y0 + h, 1, 1, 0.9);
  };
  // the finish line itself is a separate red decal (finishLineTexture), laid over the field by the set
  // start line at the near edge, side lines along the field
  paint(0, rows * S - 4, W * S, 4, 0.12);
  paint(0, 0, 2, rows * S, 0.25);
  paint(W * S - 2, 0, 2, rows * S, 0.25);
  grain(x, 4, r);
  return c;
}

/** Texels per world unit of the finish-line decal, and its thickness in units. */
export const FINISH = { px: 32, thick: 0.6 };

/**
 * The finish line: a bold, worn strip of signal-red road paint `W` units long (FINISH.px texels per unit). Darker
 * ragged edges, brush drag along its length, scuffs worn pale by feet, sand grit in the paint. Drawn as its own decal
 * so it stays crisp and unmistakably red at every distance.
 */
export function finishLineTexture(W: number, seed: number) {
  const S = FINISH.px, th = Math.round(FINISH.thick * S);
  // opaque, edge to edge: alpha edges drop out in the mip chain at grazing angles, so the wear is all in the colour
  const w = Math.max(4, Math.round(W * S)), pad = 1, h = th + pad * 2;
  const [c, x] = canvas(w, h);
  const r = mulberry(seed);
  const red = [0x96140e, 0xab1912, 0xbc2016, 0xc8281c];
  rect(x, 0x8c130d, 0, 0, w, h);
  // ragged top and bottom edges, slowly wandering
  let et = 0, eb = 0;
  for (let i = 0; i < w; i++) {
    if (r() < 0.035) et = Math.max(-1, Math.min(0, et + (r() < 0.5 ? -1 : 1)));
    if (r() < 0.035) eb = Math.max(0, Math.min(1, eb + (r() < 0.5 ? -1 : 1)));
    const y0 = pad + et, y1 = pad + th + eb;
    // brush drag: each row has its own long tone run
    for (let j = y0; j < y1; j++) {
      const band = Math.floor((j - y0) / 3);
      const v = r();
      const k = band === 0 ? 3 : (j === y1 - 1 ? 0 : 1 + ((i >> 4) + band * 3 + (v < 0.3 ? 1 : 0)) % 3);
      rect(x, red[Math.min(3, k)], i, j, 1, 1);
    }
    if (r() < 0.02) rect(x, red[1], i, y0 - 1, 1, 1); // a stray drip over the edge
  }
  // scuffs worn by feet: pale pink-orange patches where the paint is thin
  for (let n = 0; n < W * 1.4; n++) {
    const sx = Math.floor(r() * w), sy = pad + Math.floor(r() * th), sw = 2 + Math.floor(r() * 5), sh = 1 + Math.floor(r() * 2);
    rect(x, r() < 0.7 ? 0x8a1a12 : 0xc0503c, sx, sy, sw, sh);
  }
  // sand grit in the paint
  for (let n = 0; n < W * 14; n++) rect(x, r() < 0.6 ? 0x7c120d : 0xd9a07c, Math.floor(r() * w), pad + Math.floor(r() * th), 1, 1);
  return c;
}

/* ---------- walls ---------- */

/** Cast concrete, 32 px = 2 units, tiling: tonal blotches, form-tie holes, hairline cracks. */
export function concreteTexture(seed: number, base = 0xb8b0a1) {
  const [c, x] = canvas(32, 32);
  const r = mulberry(seed);
  rect(x, base, 0, 0, 32, 32);
  for (let n = 0; n < 8; n++) discWrap(x, base, r() * 32, r() * 32, 2 + r() * 5, 0.94 + r() * 0.1);
  for (const [tx, ty] of [[7, 8], [23, 8], [7, 24], [23, 24]]) { rect(x, base, tx, ty, 2, 2, 0.62); rect(x, base, tx, ty + 2, 2, 1, 1.12); }
  let cx = Math.floor(r() * 32), cy = 0;
  for (let s = 0; s < 14; s++) { rect(x, base, cx, cy, 1, 1, 0.75); cy += 1; cx = (cx + Math.floor(r() * 3) - 1 + 32) % 32; }
  grain(x, 6, r);
  return c;
}

export const MURAL_PX = 20; // texels per world unit on the mural

/**
 * The wall's bands, in world units above the floor: the dado rail's top (and its height), the skirting, the frieze under
 * the coping, and the cornice that caps the plaster wall (its top, and its height): the sky is painted above it.
 */
export const MURAL = { dado: 1.15, rail: 0.12, skirt: 0.32, frieze: 0.32, cornice: 4.85, corniceH: 0.22, panelTop: 3.7 };

export interface MuralOpts {
  /** pilaster centres (fractions of the width) and their width in units: the wainscot is panelled between them */
  posts: number[];
  postW: number;
  /** gun ports (fractions of the width) at `portY` units: a faint soot bloom is painted round each slot */
  ports?: number[];
  portY?: number;
  /** a span (fractions of the width) the wainscot panels keep clear of, e.g. the gate */
  keepOut?: [number, number];
}

/** Seeded 2D value noise with smooth interpolation (a lattice of `cell` px), plus a few octaves of it. */
function noise2(seed: number) {
  const r = mulberry(seed);
  const P = 256, tab = Float32Array.from({ length: P * P }, () => r());
  const at = (i: number, j: number) => tab[(((j % P) + P) % P) * P + (((i % P) + P) % P)];
  const v = (x: number, y: number) => {
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    const u = fx * fx * (3 - 2 * fx), w = fy * fy * (3 - 2 * fy);
    return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - w) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * w;
  };
  return (x: number, y: number, oct = 3) => {
    let s = 0, a = 1, n = 0, f = 1;
    for (let o = 0; o < oct; o++) { s += v(x * f + o * 17.3, y * f + o * 9.1) * a; n += a; a *= 0.5; f *= 2.03; }
    return s / n;
  };
}

/**
 * The yard's painted walls (`len` x `hgt` units, MURAL_PX texels per unit): a large trompe-l'oeil sky (a muted blue
 * deepening upwards from a pale warm horizon, a few big soft cumulus painted in four flat tones, no outlines) over a
 * dusty-rose plaster wainscot with sunk panels between the pilasters, a brass dado rail, a dark umber skirting and a
 * frieze under the coping. Aged like an institutional yard: sun-faded patches, rain streaks off the coping, hairline
 * cracks, flaking, a water tide-mark and damp along the foot, soot round the gun ports. Bands and tone steps are
 * ordered-dithered so the texture stays crisp pixel art at every distance.
 */
export function muralTexture(len: number, hgt: number, seed: number, o: MuralOpts) {
  const w = Math.max(8, Math.round(len * MURAL_PX)), h = Math.round(hgt * MURAL_PX);
  const [c, x] = canvas(w, h);
  const r = mulberry(seed);
  const nz = noise2(seed * 7 + 1);
  const img = x.createImageData(w, h);
  const D = img.data;
  const U = MURAL_PX;
  const yFrieze = Math.round(MURAL.frieze * U);
  const yCor = h - Math.round(MURAL.cornice * U); // top of the cornice: sky above, plaster below
  const yCorB = yCor + Math.round(MURAL.corniceH * U);
  const yRail = h - Math.round(MURAL.dado * U); // top of the dado rail
  const yRailB = yRail + Math.round(MURAL.rail * U);
  const ySkirt = h - Math.round(MURAL.skirt * U);
  const bay = (i: number, j: number) => BAYER4[(j & 3) * 4 + (i & 3)] / 16;
  const put = (i: number, j: number, col: number) => {
    const p = (j * w + i) * 4;
    D[p] = (col >> 16) & 255; D[p + 1] = (col >> 8) & 255; D[p + 2] = col & 255; D[p + 3] = 255;
  };
  const mul = (i: number, j: number, k: number, kb = k) => {
    if (i < 0 || j < 0 || i >= w || j >= h) return;
    const p = (j * w + i) * 4;
    D[p] = Math.min(255, D[p] * k); D[p + 1] = Math.min(255, D[p + 1] * (k + kb) / 2); D[p + 2] = Math.min(255, D[p + 2] * kb);
  };
  /** a ramp of colours sampled at t in [0,1] with ordered dither between neighbouring steps */
  const ramp = (cols: number[], t: number, i: number, j: number) => {
    const f = Math.max(0, Math.min(0.9999, t)) * (cols.length - 1);
    const k = Math.floor(f);
    return f - k > bay(i, j) ? cols[Math.min(cols.length - 1, k + 1)] : cols[k];
  };

  /* --- sky: 9 steps from muted steel blue (top) to a pale warm horizon above the rail --- */
  const sky = [0x6d88a2, 0x7792aa, 0x829cb2, 0x8fa7b9, 0x9eb2bf, 0xafbec4, 0xc2c9c6, 0xd5d2c6, 0xe2d9c6];
  const skyH = yCor - yFrieze;
  for (let j = yFrieze; j < yCor; j++) {
    const t0 = (j - yFrieze) / skyH;
    for (let i = 0; i < w; i++) {
      // the gradient bends a little with large slow noise, like a broad brush
      const t = Math.pow(t0, 1.35) + (nz(i / 90, j / 60, 2) - 0.5) * 0.12;
      put(i, j, ramp(sky, t, i, j));
    }
  }
  /* --- clouds: clusters of big ellipses with a flat, shaded base; lit from the upper left --- */
  const cloudLight = [0x95a6bb, 0xadb8c6, 0xc9ccd0, 0xe2ddd3, 0xf1eadc];
  const nCl = Math.max(1, Math.round(len / 7.5));
  for (let n = 0; n < nCl; n++) {
    const cw = (4.5 + r() * 4.5) * U, chh = cw * (0.28 + r() * 0.1);
    const ccx = ((n + 0.15 + r() * 0.7) / nCl) * w;
    const base = yFrieze + skyH * (0.32 + r() * 0.36); // the cloud's flat underside
    const lobes: [number, number, number, number][] = [];
    const nl = 4 + Math.floor(r() * 3);
    for (let k = 0; k < nl; k++) {
      const u = (k + 0.5) / nl - 0.5;
      const rx = cw * (0.2 + r() * 0.12) * (1 - Math.abs(u) * 0.6);
      const ry = chh * (0.55 + r() * 0.4) * (1 - Math.abs(u) * 0.9);
      lobes.push([ccx + u * cw * 0.85, base - ry * 0.75, rx, ry]);
    }
    // a lower trailing wisp
    lobes.push([ccx + (r() - 0.5) * cw * 0.6, base - chh * 0.1, cw * 0.45, chh * 0.22]);
    const top = Math.min(...lobes.map((l) => l[1] - l[3])) - 4;
    const x0 = Math.max(0, Math.floor(ccx - cw * 0.85)), x1 = Math.min(w, Math.ceil(ccx + cw * 0.85));
    const field = (i: number, j: number) => {
      let d = 0;
      for (const [lx, ly, rx, ry] of lobes) {
        const q = 1 - Math.hypot((i - lx) / rx, (j - ly) / ry);
        if (q > d) d = q;
      }
      // the underside is cut flat with a soft ragged edge
      const under = (base + 2 - j) / (chh * 0.18);
      return Math.min(d + (nz(i / 14, j / 9, 3) - 0.5) * 0.32, under);
    };
    for (let j = Math.max(yFrieze + 1, Math.floor(top)); j < Math.min(yCor - 2, base + 6); j++) {
      for (let i = x0; i < x1; i++) {
        const d = field(i, j);
        // soft edge: one dithered step where the cloud meets the sky
        if (d < 0 || (d < 0.06 && d / 0.06 < bay(i, j))) continue;
        // light: high where the cloud thins towards the upper left, low near the flat base
        const toward = field(i - 5, j - 7);
        const lit = 0.55 + (d - toward) * 1.6 - Math.max(0, (j - (base - chh * 0.45)) / (chh * 0.5)) * 0.45 + (nz(i / 30, j / 20, 2) - 0.5) * 0.25;
        put(i, j, ramp(cloudLight, lit, i, j));
      }
    }
  }
  /* --- frieze under the coping: deep plaster band with a brass bead below --- */
  for (let j = 0; j < yFrieze; j++) for (let i = 0; i < w; i++) put(i, j, ramp([0x5a4640, 0x6a524a], nz(i / 40, j / 10, 2), i, j));
  for (let i = 0; i < w; i++) { put(i, yFrieze - 3, 0x3c302c); put(i, yFrieze - 2, 0xa88a52); put(i, yFrieze - 1, 0x7a6240); }
  /* --- upper wall: pale dusty-rose plaster up to the cornice --- */
  const roseHi = [0xa9877b, 0xb18f83, 0xb9988b, 0xc0a093];
  for (let j = yCorB; j < yRail; j++) for (let i = 0; i < w; i++) {
    const t = 0.55 + (nz(i / 34, j / 24, 3) - 0.5) * 0.85 + (r() - 0.5) * 0.08;
    put(i, j, ramp(roseHi, t, i, j));
  }
  // the cornice: a shadowed bed, a lit plaster ovolo, a brass bead and a deep drip shadow on the wall below
  const corRows = [0x5e4a42, 0xcdbda3, 0xd9cbb2, 0xbfae94, 0xa89880, 0xb8964f, 0x8a6f40, 0x4a3a32];
  for (let j = yCor; j < yCorB; j++) {
    const c0 = corRows[Math.min(corRows.length - 1, Math.floor(((j - yCor) / (yCorB - yCor)) * corRows.length))];
    for (let i = 0; i < w; i++) put(i, j, c0);
  }
  for (let i = 0; i < w; i++) { mul(i, yCorB, 0.66, 0.7); mul(i, yCorB + 1, 0.8, 0.83); mul(i, yCorB + 2, 0.92, 0.93); }
  /* --- wainscot: deeper dusty rose plaster, mottled --- */
  const rose = [0x8c6159, 0x956a61, 0x9e736a, 0xa77c72];
  for (let j = yRailB; j < ySkirt; j++) for (let i = 0; i < w; i++) {
    const t = 0.55 + (nz(i / 26, j / 18, 3) - 0.5) * 0.9 + (r() - 0.5) * 0.08;
    put(i, j, ramp(rose, t, i, j));
  }
  // sunk panels between the pilasters: a shadow line on the top and left, a lit line on the bottom and right
  const postsPx = [...o.posts.map((f) => f * w)].sort((a, b) => a - b);
  const halfP = (o.postW / 2) * U;
  const edges = [-halfP, ...postsPx, w + halfP];
  const sunk = (L: number, R2: number, pt: number, pb: number) => {
    for (let i = L; i <= R2; i++) { mul(i, pt, 0.72, 0.76); mul(i, pt + 1, 0.86, 0.88); mul(i, pb, 1.16, 1.1); }
    for (let j = pt; j <= pb; j++) { mul(L, j, 0.72, 0.76); mul(L + 1, j, 0.86, 0.88); mul(R2, j, 1.16, 1.1); }
    // the field of the panel a touch deeper
    for (let j = pt + 2; j < pb; j++) for (let i = L + 2; i < R2; i++) mul(i, j, 0.955, 0.965);
  };
  const m = Math.round(0.3 * U);
  for (let k = 0; k < edges.length - 1; k++) {
    const a = edges[k] + halfP + 0.34 * U, b = edges[k + 1] - halfP - 0.34 * U;
    if (b - a < 0.8 * U) continue;
    if (o.keepOut && b > o.keepOut[0] * w - 6 && a < o.keepOut[1] * w + 6) continue;
    const L = Math.round(a), R2 = Math.round(b);
    sunk(L, R2, yRailB + m, ySkirt - m); // low panels in the wainscot
    sunk(L, R2, h - Math.round(MURAL.panelTop * U), yRail - m); // tall panels above the rail, below the ports
  }
  /* --- dado rail: brass bead on a dark shadow line --- */
  const railRows = [0x4a3a30, 0xd8bc78, 0xb89a5a, 0xa4884e, 0x8e7444, 0x5e4a36];
  for (let j = yRail; j < yRailB; j++) {
    const c0 = railRows[Math.min(railRows.length - 1, Math.floor(((j - yRail) / (yRailB - yRail)) * railRows.length))];
    for (let i = 0; i < w; i++) put(i, j, c0);
  }
  for (let i = 0; i < w; i++) mul(i, yRailB, 0.7, 0.72); // the rail's cast shadow on the plaster
  /* --- skirting: dark umber --- */
  for (let j = ySkirt; j < h; j++) for (let i = 0; i < w; i++) put(i, j, j === ySkirt ? 0x6a564a : ramp([0x3e322c, 0x463830], nz(i / 20, j / 6, 2), i, j));

  /* ---------------- age ---------------- */
  // sun-faded patches: large soft areas lifted towards a pale warm grey
  for (let j = 0; j < ySkirt; j++) for (let i = 0; i < w; i++) {
    const f = nz(i / 120 + 40, j / 80, 3);
    if (f < 0.56) continue;
    const a = Math.min(0.22, (f - 0.56) * 1.1);
    if (a * 4 < bay(i, j) * 0.5) continue;
    const p = (j * w + i) * 4;
    D[p] += (226 - D[p]) * a; D[p + 1] += (218 - D[p + 1]) * a; D[p + 2] += (204 - D[p + 2]) * a;
  }
  // rain streaks off the cornice: long, faint, slightly wavering
  for (let n = 0; n < len * 0.7; n++) {
    let sx = Math.floor(r() * w);
    const sl = yCorB + Math.floor((yRail - yCorB) * (0.2 + r() * 0.6));
    const sw = 1 + Math.floor(r() * 3), k0 = 0.9 + r() * 0.04;
    for (let j = yCorB; j < sl; j++) {
      if (r() < 0.06) sx += r() < 0.5 ? -1 : 1;
      const k = k0 + ((j - yCorB) / (sl - yCorB)) * (1 - k0);
      for (let s = 0; s < sw; s++) mul(sx + s, j, k, k * 1.01);
    }
  }
  // damp along the foot: darker plaster up to a ragged tide-mark, a salt bloom just above it
  for (let i = 0; i < w; i++) {
    const tide = ySkirt - Math.round((0.35 + nz(i / 22, 3.3, 3) * 0.75) * U);
    for (let j = tide; j < ySkirt; j++) {
      const k = 0.8 + ((j - tide) / (ySkirt - tide)) * -0.06 + (nz(i / 6, j / 6, 2) - 0.5) * 0.06;
      mul(i, j, k, k * 1.02);
    }
    mul(i, tide, 0.82, 0.84);
    if (r() < 0.7) mul(i, tide - 1, 1.08, 1.06);
    if (r() < 0.35) mul(i, tide - 2, 1.05, 1.04);
  }
  // hairline cracks: random walks, a dark line with a lit lip; most start at the rail or the foot
  for (let n = 0; n < len * 0.25; n++) {
    const fromRail = r() < 0.5;
    let cx = Math.floor(r() * w), cy = fromRail ? yCorB + 2 : ySkirt - 1 - Math.floor(r() * 0.5 * U);
    const dir = fromRail ? 1 : -1, steps = 10 + Math.floor(r() * (fromRail ? 50 : 26));
    let drift = r() < 0.5 ? -1 : 1;
    for (let s = 0; s < steps; s++) {
      mul(cx, cy, 0.84, 0.86); mul(cx + 1, cy, 1.04, 1.03);
      if (r() < 0.12) drift = -drift;
      if (r() < 0.45) cx += drift;
      cy += dir;
      // a short branch now and then
      if (r() < 0.05) { let bx = cx, by = cy; for (let b = 0; b < 6; b++) { bx -= drift; by += dir; mul(bx, by, 0.9, 0.9); } }
      if (cy <= yCorB || cy >= ySkirt) break;
    }
  }
  // flaking on the wainscot: small chips to the pale undercoat, with a dark lower lip
  for (let n = 0; n < len * 2.2; n++) {
    const px = Math.floor(r() * w), py = yCorB + 3 + Math.floor(Math.pow(r(), 0.6) * (ySkirt - yCorB - 5));
    const cw2 = 1 + Math.floor(r() * 3), ch2 = 1 + Math.floor(r() * 2);
    for (let a = 0; a < cw2; a++) for (let b = 0; b < ch2; b++) put(Math.min(w - 1, px + a), py + b, 0xcbb7a2);
    for (let a = 0; a < cw2; a++) mul(px + a, py + ch2, 0.78, 0.8);
  }
  // soot round the gun ports: a soft dark bloom rising above each slot
  if (o.ports && o.portY !== undefined) {
    const sy = h - o.portY * U;
    for (const f of o.ports) {
      const sx = f * w;
      for (let j = Math.floor(sy - 1.6 * U); j < sy + 0.5 * U; j++) for (let i = Math.floor(sx - 1.0 * U); i < sx + 1.0 * U; i++) {
        const dx = (i - sx) / (0.75 * U), dy = (j - sy) / (j < sy ? 1.4 * U : 0.4 * U);
        const q = 1 - Math.hypot(dx, dy);
        if (q <= 0) continue;
        const a = q * q * 0.32 * (0.7 + nz(i / 5, j / 5, 2) * 0.6);
        if (a < bay(i, j) * 0.08) continue;
        mul(i, j, 1 - a, 1 - a * 0.9);
      }
    }
  }
  x.putImageData(img, 0, 0);
  grain(x, 3, r);
  return c;
}

/** Closed steel double door, 32 x 48 = 1.6 x 2.4 units: faded green paint, rivets, rust runs, a grille. */
export function doorTexture() {
  const [c, x] = canvas(32, 48);
  const r = mulberry(91);
  const base = 0x5e786c;
  rect(x, base, 0, 0, 32, 48);
  for (const ox of [0, 16]) {
    rect(x, base, ox + 1, 1, 14, 46, 1.06);
    rect(x, base, ox + 1, 1, 14, 1, 1.25); rect(x, base, ox + 1, 1, 1, 46, 1.15);
    rect(x, base, ox + 14, 1, 1, 46, 0.78); rect(x, base, ox + 1, 46, 14, 1, 0.7);
    rect(x, base, ox + 2, 22, 12, 3, 0.86); rect(x, base, ox + 2, 22, 12, 1, 1.2); // cross band
    for (const ry of [3, 21, 26, 44]) for (const rx of [3, 7, 11]) { rect(x, 0x8fa69a, ox + rx, ry, 1, 1); rect(x, 0x3a4a42, ox + rx, ry + 1, 1, 1); }
    // grille window
    rect(x, 0x1e2422, ox + 4, 6, 8, 6);
    for (let i = 0; i < 8; i += 2) rect(x, 0x8fa69a, ox + 4 + i, 6, 1, 6, 0.8);
    // rust runs from the rivets and the band
    for (let n = 0; n < 4; n++) {
      const rx = ox + 2 + Math.floor(r() * 12), ry = [4, 22, 27][Math.floor(r() * 3)];
      for (let y = 0; y < 3 + Math.floor(r() * 9); y++) rect(x, 0x8a4f2a, rx, ry + y, 1, 1, 0.8 + r() * 0.3);
    }
  }
  rect(x, 0x24302a, 15, 0, 2, 48); // the gap between the leaves
  rect(x, 0xb8b4a4, 12, 27, 2, 6); rect(x, 0xb8b4a4, 18, 27, 2, 6); // handles
  rect(x, 0x7a2a22, 13, 30, 6, 2); // a chain and padlock across the handles
  rect(x, 0xc8a040, 15, 31, 2, 3);
  grain(x, 6, r);
  return c;
}

/** A stencilled plate. */
export function plateTexture(text: string, fg: string, bg: number) {
  const w = textW(text) + 6;
  const [c, x] = canvas(w, 9);
  rect(x, bg, 0, 0, w, 9);
  rect(x, bg, 0, 0, w, 1, 1.25); rect(x, bg, 0, 8, w, 1, 0.7);
  drawText(x, text, 3, 2, 1, fg);
  grain(x, 5, mulberry(w));
  return c;
}

/* ---------- the tree ---------- */

/** Bark, 32 x 64 = 1 x 2 units around the trunk, tiling: wavy furrows, ridges, knots, a little moss. */
export function barkTexture(seed: number) {
  const [c, x] = canvas(32, 64);
  const r = mulberry(seed);
  const base = 0x6e4c34;
  rect(x, base, 0, 0, 32, 64);
  for (let k = 0; k < 7; k++) {
    let fx = k * 4.6 + r() * 2;
    for (let y = 0; y < 64; y++) {
      fx += Math.sin((y + k * 9) * 0.35) * 0.35 + (r() - 0.5) * 0.4;
      const ix = ((Math.round(fx) % 32) + 32) % 32;
      rect(x, 0x3a281b, ix, y, 1, 1);
      rect(x, base, (ix + 1) % 32, y, 1, 1, 1.28);
      if (r() < 0.5) rect(x, base, (ix + 2) % 32, y, 1, 1, 1.12);
    }
  }
  for (let n = 0; n < 2; n++) {
    const kx = 4 + Math.floor(r() * 24), ky = 6 + Math.floor(r() * 50);
    rect(x, 0x3a281b, kx - 1, ky - 2, 3, 5); rect(x, 0x24180f, kx, ky - 1, 1, 3); rect(x, base, kx - 2, ky - 2, 1, 5, 1.3);
  }
  for (let n = 0; n < 40; n++) rect(x, 0x6f7f3a, Math.floor(r() * 10), 40 + Math.floor(r() * 24), 1, 1, 0.8 + r() * 0.4); // moss on one side
  grain(x, 6, r);
  return c;
}

/** Leaf clumps for the canopy, 32 x 32 tiling, around one of three greens. */
export function foliageTexture(seed: number, base: number) {
  const [c, x] = canvas(32, 32);
  const r = mulberry(seed);
  rect(x, base, 0, 0, 32, 32);
  for (let n = 0; n < 150; n++) {
    const px = Math.floor(r() * 32), py = Math.floor(r() * 32);
    const k = r() < 0.5 ? 0.72 + r() * 0.12 : 1.12 + r() * 0.18;
    rect(x, base, px, py, 2, 1, k);
    rect(x, base, (px + 1) % 32, (py + 1) % 32, 1, 1, k * 0.95);
  }
  for (let n = 0; n < 18; n++) rect(x, base, Math.floor(r() * 32), Math.floor(r() * 32), 1, 1, 1.45); // glints
  grain(x, 5, r);
  return c;
}

/** Alpha mask with holes, for the canopy's shadow (dappled light through the leaves). */
export function dappleTexture(seed: number) {
  const [c, x] = canvas(64, 64);
  const r = mulberry(seed);
  rect(x, 0xffffff, 0, 0, 64, 64);
  x.globalCompositeOperation = "destination-out";
  for (let n = 0; n < 30; n++) discWrap(x, 0x000000, r() * 64, r() * 64, 1.5 + r() * 3.2);
  x.globalCompositeOperation = "source-over";
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/* ---------- sky ---------- */

/** Gradient sky dome with a soft sun glow; colours are uniforms so the mood can shift them. */
export function skyMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      zenith: { value: new THREE.Color(0x6cb0e6) },
      horizon: { value: new THREE.Color(0xe6f1f2) },
      sunDir: { value: new THREE.Vector3(0, 1, 0) },
      glow: { value: new THREE.Color(0xfff2c8) },
      time: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main(){
        vDir = normalize((modelMatrix * vec4(position, 0.0)).xyz);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 zenith, horizon, sunDir, glow; uniform float time;
      varying vec3 vDir;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vnoise(vec2 p){
        vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
      }
      void main(){
        vec3 d = normalize(vDir);
        // mirrored below the horizon: looking down past a wall top still shows open sky, never ground
        float h = abs(d.y);
        vec3 c = mix(horizon, zenith, smoothstep(0.0, 0.55, h));
        // a few blocky cumulus: noise on a plane above, sampled on a coarse grid so they stay pixel-chunky
        vec2 uv = d.xz / (h + 0.18) * 1.6 + vec2(time * 0.000012, time * 0.000004);
        vec2 q = floor(uv * 6.0) / 6.0;
        float n = vnoise(q * 1.3) * 0.65 + vnoise(q * 3.1 + 7.0) * 0.35;
        float cl = step(0.66, n);
        float shade = step(0.72, vnoise((q + vec2(0.0, 0.17)) * 1.3) * 0.65 + vnoise((q + vec2(0.0, 0.17)) * 3.1 + 7.0) * 0.35);
        vec3 cloudC = mix(vec3(0.78, 0.86, 0.95), vec3(1.0), shade);
        c = mix(c, cloudC, cl * smoothstep(0.04, 0.2, h));
        float s = max(dot(d, normalize(sunDir)), 0.0);
        c += glow * (pow(s, 24.0) * 0.5 + pow(s, 400.0) * 2.0);
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
}
