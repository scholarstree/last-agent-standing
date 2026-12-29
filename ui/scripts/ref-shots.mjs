import { chromium } from "playwright";
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
await ctx.addInitScript(() => { try { localStorage.setItem("um.theme", "dark"); } catch {} });
const p = await ctx.newPage();
await p.goto("http://localhost:4417/stats", { waitUntil: "networkidle" });
await p.screenshot({ path: `shots/ref-stats-dark.png` });
await b.close();
