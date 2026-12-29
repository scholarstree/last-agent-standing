// Screenshots of the UI in light and dark. Usage: node scripts/shots.mjs [baseUrl] [outDir] [name=path ...]
import { chromium } from "playwright";
import fs from "node:fs";

const base = process.argv[2] ?? "http://localhost:7777";
const out = process.argv[3] ?? "shots";
const extra = process.argv.slice(4);
fs.mkdirSync(out, { recursive: true });

const pages = extra.length
  ? extra.map((a) => [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]) // split on the first "=" only: paths may carry ?a=b
  : [
      ["runs", "/"],
      ["pilot-05", "/runs/pilot-05-20261021-020617?turn=15"],
      ["pilot-05-t5", "/runs/pilot-05-20261021-020617?turn=5"],
      ["pilot-01", "/runs/pilot-01-20261021-013351?turn=15"],
      ["rehearsal-02-t6", "/runs/rehearsal-02?turn=6"],
      ["player", "/runs/pilot-05-20261021-020617?turn=15&player=041"],
    ];

const b = await chromium.launch();
for (const theme of ["light", "dark"]) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme, deviceScaleFactor: 1 });
  await ctx.addInitScript((t) => { try { localStorage.setItem("las.theme", t); } catch {} }, theme);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => console.log("pageerror", e.message));
  p.on("console", (m) => { if (m.type() === "error") console.log("console", m.text()); });
  for (const [name, path] of pages) {
    await p.goto(base + path, { waitUntil: "networkidle" });
    await p.waitForTimeout(600);
    await p.screenshot({ path: `${out}/${name}-${theme}.png`, fullPage: name !== "player" });
  }
  await ctx.close();
}
await b.close();
console.log("ok");
