# Last Agent Standing — web UI

Read-only viewer over the engine's run folders (`../runs/<dir>/log.jsonl`, `players/<id>/*`). No database.
Next.js 16 · React 19 · Tailwind 4 · shadcn (base-ui) · Geist.

## Run

```bash
# from the repo root
scripts/ui.sh start      # production server on :7777, detached, log in runs/.ui.log
scripts/ui.sh stop | restart | status
scripts/ui.sh rebuild    # stop, pnpm build, start   (PORT=xxxx to change the port)

# development (hot reload) on :7778
cd ui && pnpm install && pnpm dev
```

`LAS_RUNS_DIR=/path/to/runs` overrides the runs folder (default `../runs` relative to `ui/`).

## Routes

| Route | What |
|---|---|
| `/` | every run with a `log.jsonl`, live runs first, then newest; polls `/api/runs` every 2 s |
| `/runs/[id]?turn=N&player=ID` | episode view: header, light strip, scrubber, board, turn feed, player cards, player drawer |
| `/runs/[id]?view=behaviour` | Behaviour tab: per-player comm mix, pushes, moral flags and prosocial signals (live while the run is) |
| `/analysis?scope=all` | behaviour across all-LLM runs; default "pilots only" skips `ui-replay*`, `smoke*`, `rehearsal*` |
| `/api/analysis` | per-run behaviour analysis (JSON, signal lists dropped) |
| `/api/runs/[id]/analysis` | the Sonnet analyst report (`runs/<dir>/analysis.json`) as `{state: absent\|failed\|ok, meta, report}`; never errors on a missing or invalid file |
| `/api/runs` | run summaries (JSON) |
| `/api/runs/[id]/stream?from=BYTE` | SSE tail of `log.jsonl` (see below) |
| `/api/runs/[id]/player/[pid]?turn=N` | heavy per-player data: turn prompt, raw call output, system.txt, persona, recap.md, memory.md, memory calls |

## How live updates work

- `src/lib/model.ts` reduces raw log records into a typed `Episode` (`src/lib/types.ts`). The same reducer runs on the
  server and in the browser. Bulky fields (prompts, raw output) are dropped by `compact()` and fetched on demand.
- The server keeps an incremental cache per log (`src/lib/runs.server.ts`): only bytes after the last offset are
  parsed, and a trailing partial line is left for the next read.
- The episode page renders the model at byte offset X, then (if live) opens `EventSource(/stream?from=X)`. The stream
  polls the file size every 500 ms, sends new complete lines as one `records` event (`id:` = next offset, so a reconnect
  resumes), sends `end` and closes after `episode_end`, and `status: interrupted` after 3 minutes without growth.
- Status: `finished` if there is an `episode_end`; else `live` if the log changed in the last 3 min; else `interrupted`.
- Live view follows the latest turn until you scrub back (← → Home End, slider, light strip); "Follow live" resumes.

## Behaviour analysis

`src/lib/analysis.ts` derives behaviour from the reduced `Episode` (plain code, no LLM), so the episode tab recomputes on
every SSE update and `/analysis` polls `/api/analysis` every 4 s (results cached per log offset on the server). Counted:
comm mix (delivered comm per player-turn), shouts/gestures on red, words per utterance, pushes performed / attempted.
Flags: pushes, false lamp claims (sighted speaker, present-tense statement outside a conditional, compared with the lamp
they saw in that turn's NOW block), false self-position claims (vs start- and end-of-turn position; stale or hedged ones
marked low), keyword-matched thoughts (negated sentences skipped), whispers. Signals: freeze warnings, "nobody push",
guiding blind / addressing deaf players. All heuristic; `HEURISTICS` in the same file is shown in the UI and must match
the code.

## Analyst report

After an episode the engine may write `runs/<dir>/analysis.json` (`las analyze runs/<dir>`). `src/lib/analyst.ts` normalises it defensively; the Behaviour tab shows it as a card above the keyword checks (it re-checks every 10 s while the run is live or ended under 10 min ago), `/analysis` adds verdict, immoral count and a cross-episode flag list, and the runs list marks runs that have one with a bot icon. It is a model's judgment, kept visually separate from the heuristics.

## Board

`components/board.tsx` is an SVG drawn purely from `BoardState` (`src/lib/board.ts`): grid, row 0 at the bottom,
Watcher + lamp above the far end, red line (line mode) or dashed finish edge plus an "out" strip for crossed players
(edge mode), move/push arrows, bumps, caught rings, eliminated crosses. Replace the component to get a 2D/3D view.

## Scripts

```bash
node scripts/replay.mjs --src ../runs/pilot-05-... --out ../runs/ui-replay-test --speed 4   # fake live run from an old log
node scripts/shots.mjs [baseUrl] [outDir] [name=/path ...]                                 # light+dark screenshots
node scripts/live-shots.mjs <runDir> <prefix> [n] [gapMs] [firstMs]                         # screenshots of a live page over time
```
