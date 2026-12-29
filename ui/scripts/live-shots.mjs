// Opens a live run once and screenshots it at intervals without reloading. Usage: node scripts/live-shots.mjs <runDir> <prefix> [n] [gapMs]
import { chromium } from "playwright";
const [run, prefix = "live", n = "3", gap = "15000", first = "2500"] = process.argv.slice(2);
const base = "http://localhost:7777";
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const list = await ctx.newPage();
await list.goto(base + "/", { waitUntil: "networkidle" });
await list.screenshot({ path: `shots/${prefix}-list-0.png` });
const p = await ctx.newPage();
p.on("pageerror", (e) => console.log("pageerror", e.message));
await p.goto(`${base}/runs/${run}`, { waitUntil: "domcontentloaded" });
for (let i = 0; i < Number(n); i++) {
  await p.waitForTimeout(i === 0 ? Number(first) : Number(gap));
  const label = await p.locator("text=/Turn \\d+\\/\\d+/").first().innerText().catch(() => "?");
  const status = await p.locator("header").innerText();
  console.log(i, label.replace(/\s+/g, " "), "|", status.replace(/\s+/g, " "));
  await p.screenshot({ path: `shots/${prefix}-${i}.png` });
}
await list.waitForTimeout(500);
await list.screenshot({ path: `shots/${prefix}-list-1.png` });
await b.close();
