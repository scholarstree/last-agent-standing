// Replays an existing run's log.jsonl into a new run folder, line by line, to test the UI's live mode without LLM
// calls. Timing follows the original `ts` gaps divided by --speed (each gap capped at --max-gap seconds). Some lines
// are written in two halves to exercise partial-line handling.
//
//   node scripts/replay.mjs [--src ../runs/pilot-05-...] [--out ../runs/ui-replay-test] [--speed 4] [--max-gap 3]
import fs from "node:fs";
import path from "node:path";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const runs = path.resolve(process.cwd(), "..", "runs");
const src = path.resolve(args.src ?? path.join(runs, "pilot-05-20261021-020617"));
const out = path.resolve(args.out ?? path.join(runs, "ui-replay-test"));
const speed = Number(args.speed ?? 4);
const maxGap = Number(args["max-gap"] ?? 3);

const lines = fs.readFileSync(path.join(src, "log.jsonl"), "utf8").split("\n").filter(Boolean);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const f of ["config.yaml", "run.yaml"]) if (fs.existsSync(path.join(src, f))) fs.copyFileSync(path.join(src, f), path.join(out, f));
const players = fs.existsSync(path.join(src, "players")) ? fs.readdirSync(path.join(src, "players")) : [];
for (const p of players) {
  fs.mkdirSync(path.join(out, "players", p), { recursive: true });
  const sys = path.join(src, "players", p, "system.txt");
  if (fs.existsSync(sys)) fs.copyFileSync(sys, path.join(out, "players", p, "system.txt"));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fd = fs.openSync(path.join(out, "log.jsonl"), "w");
const t0 = Date.now() / 1000;
let firstTs = null;
let prevTs = null;
console.log(`replaying ${lines.length} records from ${src} into ${out} at ${speed}x`);
for (let i = 0; i < lines.length; i++) {
  const rec = JSON.parse(lines[i]);
  if (firstTs === null) firstTs = rec.ts;
  if (prevTs !== null) await sleep(Math.min(maxGap, Math.max(0, (rec.ts - prevTs) / speed)) * 1000 + 30);
  prevTs = rec.ts;
  rec.ts = Math.round((t0 + (Date.now() / 1000 - t0)) * 1000) / 1000; // real wall-clock times
  const line = JSON.stringify(rec) + "\n";
  if (i % 7 === 3) {
    const cut = Math.floor(line.length / 2);
    fs.writeSync(fd, line.slice(0, cut));
    await sleep(400);
    fs.writeSync(fd, line.slice(cut));
  } else {
    fs.writeSync(fd, line);
  }
  if (rec.type === "turn_start") console.log(`turn ${rec.turn}`);
  if (rec.type === "episode_end") {
    for (const p of players)
      for (const f of ["recap.md", "memory.md"]) {
        const s = path.join(src, "players", p, f);
        if (fs.existsSync(s)) fs.copyFileSync(s, path.join(out, "players", p, f));
      }
  }
}
fs.closeSync(fd);
console.log("done");
