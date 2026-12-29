// Copies the built sprite sheets (art/out/sheets/*.png + *.json) into public/sprites/ and writes manifest.json
// (a list of sheet names) so the pixel replay can discover which sheets exist. Usage: pnpm sprites
//
// Wardens: there are no full warden sheets yet, only concept views (warden_<W>_<view>.png, tight 40x64 canvases).
// Each view is copied to public/sprites/wardens/ with a one-frame Aseprite-style JSON next to it (tag = view name),
// and listed in the manifest as "wardens/warden_<W>_<view>". Source folder, first that exists:
//   $LAS_WARDENS_DIR, ../art/out/concepts_v2/png, ui/art-src/wardens (a vendored copy of the concepts).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(process.env.LAS_SHEETS_DIR ?? path.join(here, "../../art/out/sheets"));
const dst = path.resolve(here, "../public/sprites");

if (!fs.existsSync(src)) {
  console.error(`sprites: no sheets folder at ${src}`);
  process.exit(1);
}
fs.rmSync(dst, { recursive: true, force: true });
fs.mkdirSync(dst, { recursive: true });
const sheets = [];
for (const f of fs.readdirSync(src).sort()) {
  if (!/\.(png|json)$/.test(f)) continue;
  fs.copyFileSync(path.join(src, f), path.join(dst, f));
  if (f.endsWith(".json") && fs.existsSync(path.join(src, f.replace(/\.json$/, ".png")))) sheets.push(f.replace(/\.json$/, ""));
}

// ----- wardens
const WARDEN_VIEWS = ["front", "back", "aim", "fire1", "fire2"];
const wardenSrc = [process.env.LAS_WARDENS_DIR, path.join(here, "../../art/out/concepts_v2/png"), path.join(here, "../art-src/wardens")]
  .filter(Boolean)
  .map((d) => path.resolve(d))
  .find((d) => fs.existsSync(d) && fs.readdirSync(d).some((f) => /^warden_.+\.png$/.test(f)));
/** PNG width and height from the IHDR chunk. */
const pngSize = (file) => {
  const b = fs.readFileSync(file);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
};
let wardens = 0;
if (wardenSrc) {
  const out = path.join(dst, "wardens");
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync(wardenSrc).sort()) {
    const m = /^warden_([A-Za-z0-9]+)_([a-z0-9]+)\.png$/.exec(f);
    if (!m || !WARDEN_VIEWS.includes(m[2])) continue;
    const name = f.replace(/\.png$/, "");
    const { w, h } = pngSize(path.join(wardenSrc, f));
    fs.copyFileSync(path.join(wardenSrc, f), path.join(out, f));
    const json = {
      frames: [{ filename: name, frame: { x: 0, y: 0, w, h }, rotated: false, trimmed: false, spriteSourceSize: { x: 0, y: 0, w, h }, sourceSize: { w, h }, duration: 100 }],
      // anchor: bottom-centre (feet on the last row)
      meta: { image: f, size: { w, h }, frameTags: [{ name: m[2], from: 0, to: 0, direction: "forward" }], anchor: { x: w / 2, y: h } },
    };
    fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(json) + "\n");
    sheets.push(`wardens/${name}`);
    wardens++;
  }
} else {
  console.warn("sprites: no warden views found; replays will run without Wardens");
}

fs.writeFileSync(path.join(dst, "manifest.json"), JSON.stringify({ sheets }, null, 1) + "\n");
console.log(`sprites: ${sheets.length} sheets (${wardens} warden views${wardenSrc ? ` from ${wardenSrc}` : ""}) -> ${path.relative(process.cwd(), dst) || dst}`);
