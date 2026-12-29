/*
 * Real contestant numbers on borrowed characters (charDoubles). A double wears the drawn character's number: on the
 * back in the BACK3 font (3x7, light ink 'w' on the jacket) and on the chest patch in the CHEST font (3x5, dark ink
 * 'n' on the white patch); see art/characters/lib/parts/font.lua and lib/layers.lua. We find the borrowed number in
 * each drawn frame by exact template matching (cached per sheet frame), erase its ink with the surrounding colour and
 * paint the player's own number in the same font, skipping pixels that something (an arm) covers.
 */

const BACK3: Record<string, string[]> = {
  "0": ["###", "#.#", "#.#", "#.#", "#.#", "#.#", "###"], "1": [".#.", "##.", ".#.", ".#.", ".#.", ".#.", "###"],
  "2": ["###", "..#", "..#", "###", "#..", "#..", "###"], "3": ["###", "..#", "..#", ".##", "..#", "..#", "###"],
  "4": ["#.#", "#.#", "#.#", "###", "..#", "..#", "..#"], "5": ["###", "#..", "#..", "###", "..#", "..#", "###"],
  "6": ["###", "#..", "#..", "###", "#.#", "#.#", "###"], "7": ["###", "..#", "..#", ".#.", ".#.", ".#.", ".#."],
  "8": ["###", "#.#", "#.#", "###", "#.#", "#.#", "###"], "9": ["###", "#.#", "#.#", "###", "..#", "..#", "###"],
};
const CHEST: Record<string, string[]> = {
  "0": ["###", "#.#", "#.#", "#.#", "###"], "1": [".#.", "##.", ".#.", ".#.", "###"], "2": ["###", "..#", "###", "#..", "###"],
  "3": ["###", "..#", ".##", "..#", "###"], "4": ["#.#", "#.#", "###", "..#", "..#"], "5": ["###", "#..", "###", "..#", "###"],
  "6": ["###", "#..", "###", "#.#", "###"], "7": ["###", "..#", "..#", ".#.", ".#."], "8": ["###", "#.#", "###", "#.#", "###"],
  "9": ["###", "#.#", "###", "..#", "###"],
};
const INK_W: [number, number, number] = [242, 246, 238];
const INK_N: [number, number, number] = [30, 34, 44];
const TOL = 40;

const render = (font: Record<string, string[]>, text: string) =>
  font["0"].map((_, r) => [...text].map((c) => (font[c] ?? font["0"])[r]).join("."));

interface Hit { x: number; y: number; rows: string[]; ink: [number, number, number]; font: Record<string, string[]> }

function near(d: Uint8ClampedArray, o: number, c: [number, number, number]) {
  return d[o + 3] >= 200 && Math.abs(d[o] - c[0]) < TOL && Math.abs(d[o + 1] - c[1]) < TOL && Math.abs(d[o + 2] - c[2]) < TOL;
}

/** The best placement of `rows` (ink '#') in the image, or null (>= 85 % of the ink present, no stray ink in the box). */
function find(img: ImageData, rows: string[], ink: [number, number, number]): { x: number; y: number } | null {
  const h = rows.length, w = rows[0].length, W = img.width, H = img.height, d = img.data;
  const inkPts: number[] = [], bgPts: number[] = [];
  rows.forEach((r, y) => [...r].forEach((ch, x) => (ch === "#" ? inkPts : bgPts).push(y * W + x)));
  let best: { x: number; y: number; s: number } | null = null;
  for (let y = 0; y + h <= H; y++) for (let x = 0; x + w <= W; x++) {
    const base = y * W + x;
    // quick reject on the first ink pixel... unless it is the occluded one: test two
    if (!near(d, (base + inkPts[0]) * 4, ink) && !near(d, (base + inkPts[inkPts.length - 1]) * 4, ink)) continue;
    let hit = 0;
    for (const p of inkPts) if (near(d, (base + p) * 4, ink)) hit++;
    if (hit < inkPts.length * 0.85) continue;
    let stray = 0, opaque = true;
    for (const p of bgPts) { const o = (base + p) * 4; if (d[o + 3] < 200) { opaque = false; break; } if (near(d, o, ink)) stray++; }
    if (!opaque || stray > bgPts.length * 0.05) continue;
    const s = hit / inkPts.length - stray / bgPts.length;
    if (!best || s > best.s) best = { x, y, s };
  }
  return best ? { x: best.x, y: best.y } : null;
}

const cache = new Map<string, Hit[]>();

/** Where the borrowed number `from` is drawn in this frame (back and/or chest). Cached by `key` (sheet frame). */
function locate(key: string, img: ImageData, from: string): Hit[] {
  const ck = `${key}:${from}`;
  const c = cache.get(ck);
  if (c) return c;
  const hits: Hit[] = [];
  for (const [font, ink] of [[BACK3, INK_W], [CHEST, INK_N]] as const) {
    const rows = render(font, from);
    const at = find(img, rows, ink);
    if (at) hits.push({ ...at, rows, ink, font });
  }
  cache.set(ck, hits);
  return hits;
}

/**
 * Repaint the number of a borrowed character: the frame was drawn at (x0, y0) in `ctx` with size w x h. `key` names
 * the sheet frame (for the cache), `from` is the borrowed character's number, `to` the player's own.
 */
export function fixBib(ctx: CanvasRenderingContext2D, x0: number, y0: number, w: number, h: number, key: string, from: string, to: string) {
  if (from === to || to.length !== from.length) return;
  const img = ctx.getImageData(x0, y0, w, h);
  const hits = locate(key, img, from);
  if (!hits.length) return;
  const d = img.data, W = img.width;
  for (const hit of hits) {
    const { x, y, rows, ink, font } = hit;
    const nrows = render(font, to);
    const bw = rows[0].length;
    // which ink pixels are really there (not covered), and the measured ink colour
    const isInk = (cx: number, cy: number) => rows[cy][cx] === "#" && near(d, ((y + cy) * W + x + cx) * 4, ink);
    let ic: [number, number, number] | null = null;
    for (let cy = 0; cy < rows.length && !ic; cy++) for (let cx = 0; cx < bw; cx++) if (isInk(cx, cy)) { const o = ((y + cy) * W + x + cx) * 4; ic = [d[o], d[o + 1], d[o + 2]]; break; }
    const covered = new Set<number>();
    for (let cy = 0; cy < rows.length; cy++) for (let cx = 0; cx < bw; cx++) if (rows[cy][cx] === "#" && !isInk(cx, cy)) covered.add(cy * bw + cx);
    // erase: each old ink pixel takes the colour of the nearest non-ink pixel of its row inside the box (or just outside)
    for (let cy = 0; cy < rows.length; cy++) {
      const row = rows[cy];
      for (let cx = 0; cx < bw; cx++) {
        if (row[cx] !== "#" || covered.has(cy * bw + cx)) continue;
        let src = -1;
        for (let k = 1; k <= bw + 1 && src < 0; k++) for (const sx of [cx - k, cx + k]) {
          if (sx < -1 || sx > bw) continue;
          const inBox = sx >= 0 && sx < bw;
          if (inBox && row[sx] === "#") continue;
          const o = ((y + cy) * W + x + sx) * 4;
          if (x + sx < 0 || x + sx >= W || d[o + 3] < 200 || near(d, o, ink)) continue;
          src = o; break;
        }
        if (src < 0) continue;
        const o = ((y + cy) * W + x + cx) * 4;
        d[o] = d[src]; d[o + 1] = d[src + 1]; d[o + 2] = d[src + 2];
      }
    }
    // paint the real number where nothing covers the box
    const c = ic ?? ink;
    for (let cy = 0; cy < nrows.length; cy++) for (let cx = 0; cx < bw; cx++) {
      if (nrows[cy][cx] !== "#" || covered.has(cy * bw + cx)) continue;
      const o = ((y + cy) * W + x + cx) * 4;
      if (d[o + 3] < 200) continue;
      d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2];
    }
  }
  ctx.putImageData(img, x0, y0);
}
