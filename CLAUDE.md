# Last Agent Standing

A simulation engine for elimination games played by LLM agents. The game is Freeze (red light / green light with a watching doll). Each run writes a complete log that feeds studies, behaviour reports and YouTube episodes. The engine works end to end: a frozen baseline game (currently `config/baseline-v4.yaml`, which has no think field; earlier versions stay as `baseline-v1.yaml` etc.), batches, and an experiment framework (`las experiment`) that runs arms x seeds and writes a comparison report. The repo is shared with friends who run their own experiments.

## Read first

- `docs/decisions.md`: the record of every rule and change. It overrides the original spec where they differ.
- `config/baseline-v4.yaml`: the game every experiment starts from (`baseline-v4-20.yaml` for 20 players).
- `config/baseline-v5-20.yaml`: the standard full episode: waiting room, game, then the standard vote (`config/vote-standard.yaml`: own summary, 5 rounds of talk, open continue/stop vote, notes carried into the next game via `carry_notes`).
- `config/bridge-v1-18.yaml`: Bridge, the second game (`src/las/bridge.py`, decisions 128): 3 groups of 6 at dark bridges, then the standard vote. `config/bridge-v2-18.yaml` is the same with the lights on (`bridge.sight: all`, decisions 129); `config/bridge-v3-18.yaml` is a lit line of one board a row where players step or jump, and a jump over a player may knock them off (`bridge.line`, decisions 130). `las run` only for now.
- `config/marbles-v1-18.yaml`: Liar's Marbles, the third game (`src/las/marbles.py`, decisions 132): 9 random pairs duel in separate rooms with 5 marbles each, recoloured every round; rising claims or LIAR, the loser pays 1, 0 marbles is death, 80 actions a duel then both die; then the standard vote. `las run` only for now.
- `config/marbles-v1-18-m3-pick.yaml`, `config/bridge-v3-18-pick.yaml`: the team pick (`team_pick`, `src/las/teampick.py`, decisions 134): before the game all players talk in one room, then each privately names who it wants in its team (told only "teams of N"); mutual picks are matched first, the rest drawn, and the game uses those pairs or groups. `las run` only for now.
- `experiments/README.md`: how experiments are written and run.
- `docs/pilot-spec.md`: the original spec. `docs/vision.md`: wider context only; build nothing from it unless asked.
- `README.md`: setup, commands, run configs, costs.

## Stack

- Python 3.11+ under `src/las/`, tests under `tests/`: `pydantic`, `pyyaml`, `pytest`. No other dependencies without asking.
- The live viewer is Next.js in `ui/` (`scripts/ui.sh start`, port 7777).
- Entry point: `las` (`run`, `batch`, `experiment`, `analyze`, `replay`, `smoke`, `vote`). Use `.venv/bin/las`.

## Hard rules

1. **No hard-coded game numbers.** Every range, cost, probability, limit and wording comes from `config/` or `content/`. If a value isn't in config, add it to config.
2. **Deterministic and replayable.** All randomness comes from one `random.Random(seed)` (or child generators derived from it in a fixed order). The same config and seed with scripted players must produce a byte-identical log.
3. **No LLM inside the game.** The Environment, Referee, Observation filter, Watcher and Host are plain code. LLMs are called only for player turns, player memory writes and summaries, and outside the game (the analyst).
4. **Players never see what they can't perceive.** Every prompt is built only from that player's filtered observations. Never pass the true state, other players' thoughts, other players' sense profiles or models, or the light of the current turn into a player prompt.
5. **Players have no tools, with any provider.** The `claude_cli` adapter keeps the exact flags: `--tools ""`, `--disallowedTools "mcp__*"`, `--system-prompt-file`, `--safe-mode`, `--no-session-persistence`. Other providers (OpenRouter, Ollama) send no tools either.
6. **Log everything.** If it happened, it is in `log.jsonl`. The log is the product.
7. **Engine first, LLM last.** Every new rule or feature must run end to end and pass tests with scripted players before any LLM game uses it.

## Working rules

- Start every experiment from `config/baseline-v4.yaml`. Players reply with feel, action and comm only: no think field, by the owner's choice (decisions 116). Never edit a frozen baseline; make the next version (`baseline-v6.yaml`) and record it in `docs/decisions.md`.
- One dial per experiment arm. The first arm is the plain baseline (`{}`). Same seeds for every arm. 1 seed to screen, 3-5 to report.
- Every new rule or dial is a config switch that defaults to off, so old configs and logs stay identical. New random draws go in a new stream appended to `rng.STREAMS`.
- Record every rule change as a new numbered entry in `docs/decisions.md`.
- Write unit tests for every resolution rule. The rules are subtle; tests are the specification in code.
- Keep prompt wording exactly as specified. All wording lives in `content/`, never in code.
- Resolve spec ambiguities yourself and record the choice in `docs/decisions.md`, rather than stopping to ask. Ask only when the choice is a game-design decision the owner should make.
- Dry-run with scripted players (`--players scripted:random`) before any model run.

## Cost rule

- Haiku runs and local Ollama runs may be started freely.
- Never run OpenRouter models or Sonnet players without the user's explicit confirmation for that run. Give a cost estimate first. Only then pass `--allow-paid`.
- The Sonnet analyst report after Haiku games is normal.
- Skip analyst reports when screening: `--no-analysis` or `config/run-batch.yaml`.
- Rough costs: Haiku game $0.25-0.5; analyst report $0.15-0.2; Sonnet player game about $5; Grok game $1.2-1.6.

## Building rule

- Build and review with Sonnet or Opus subagents, never Haiku. Haiku is only an in-game player.

## Git

- Never commit `.env`, `.venv/`, `ui/node_modules/`, `ui/.next/`, `state/` or raw `runs/`.
- Selected experiments go under `studies/<name>/` with their report and compressed logs.
- Experiment status convention: `status: screen | candidate | selected` in the experiment file, mirrored in `experiments/LOG.md`.
