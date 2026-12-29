"""Experiments: one question, a frozen baseline, arms that each change a few dials, the same seeds for every arm,
and a comparison report (docs/decisions.md 97).

    question: Does telling players the doll hears voices change who survives?
    baseline: config/baseline-v3.yaml
    seeds: [7741]
    arms:
      hidden: {}
      told: {announcements.briefing_file: content/briefing-06.txt}
      off: {rules.say_on_red: false}

An arm's keys are dotted config paths; inside `cast`, a player id picks the player (`cast.041.profile: blind`).
`model` is a shortcut that sets every player's model and the Summarizer; `persona` sets every player's persona file.
"""
from __future__ import annotations

import asyncio
import json
import statistics
import time
from pathlib import Path
from typing import Any

import yaml

from .batch import METRICS, run_metrics
from .config import EpisodeConfig, check_config, load_episode, load_run, project_root_for

FREE_MODELS = ("claude-haiku", "ollama/")  # anything else costs real money: needs --allow-paid
REPORT_METRICS = ("crossed", "eliminated_watcher", "eliminated_struck", "timed_out", "catches", "speech_on_red",
                  "warn_stand_pct", "clear_stand_pct", "messages", "questions", "whispers", "aimed", "passes",
                  "strikes", "cost_usd")


def load_spec(path: Path) -> dict:
    spec = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    for key in ("question", "baseline", "seeds", "arms"):
        if key not in spec:
            raise SystemExit(f"{path}: missing '{key}'")
    if not spec["arms"]:
        raise SystemExit(f"{path}: no arms")
    if any(not isinstance(a, str) for a in spec["arms"]):  # YAML reads on/off/yes/no as booleans
        raise SystemExit(f"{path}: arm names must be words, not {[a for a in spec['arms'] if not isinstance(a, str)]}")
    return spec


def _step(node: Any, key: str, dotted: str) -> Any:
    """One step down a config path. In a list of players, a key is a player id: cast.041.profile."""
    if isinstance(node, dict) and isinstance(node.get(key), (dict, list)):
        return node[key]
    if isinstance(node, list):
        for item in node:
            if isinstance(item, dict) and str(item.get("id")) == key:
                return item
    raise SystemExit(f"unknown config path: {dotted}")


def _set(d: dict, dotted: str, value: Any) -> None:
    keys = dotted.split(".")
    for k in keys[:-1]:
        d = _step(d, k, dotted)
    if not isinstance(d, dict) or keys[-1] not in d:
        raise SystemExit(f"unknown config path: {dotted}")
    d[keys[-1]] = value


def arm_config(base: EpisodeConfig, name: str, changes: dict, spec_name: str) -> EpisodeConfig:
    d = base.model_dump(mode="json")
    for k, v in (changes or {}).items():
        if k == "model":
            for c in d["cast"]:
                c["model"] = v
            d["memory"]["summarizer_model"] = v
        elif k == "persona":  # decisions 112: a uniform cast
            for c in d["cast"]:
                c["persona"] = v
        else:
            _set(d, k, v)
    d["episode"] = f"{spec_name}-{name}"
    if d.get("health"):
        d["health"]["roster_file"] = None  # every game starts fresh
    return EpisodeConfig.model_validate(d)


def paid_models(cfgs: list[EpisodeConfig]) -> set[str]:
    return {c.model for cfg in cfgs for c in cfg.cast if not c.model.startswith(FREE_MODELS)}


def _fmt(rows: list[dict], key: str) -> str:
    vals = [r[key] for r in rows if isinstance(r.get(key), (int, float))]
    if not vals:
        return ""
    m = statistics.mean(vals)
    return f"{m:.1f}" if len(vals) == 1 else f"{m:.1f} ± {statistics.stdev(vals):.1f}"


def render_report(spec: dict, name: str, results: dict[str, list[dict]]) -> str:
    arms = list(results)
    ref = arms[0]
    n_seeds = max((len(r) for r in results.values()), default=0)
    out = [f"# Experiment: {name}", "", f"**Question:** {spec['question']}", "",
           f"Baseline `{spec['baseline']}`; seeds {', '.join(map(str, spec['seeds']))}; "
           f"{n_seeds} game(s) per arm. Values are means (± sd across seeds when there is more than one).", ""]
    if n_seeds < 3:
        out += ["> One or two seeds per arm: a screen, not a result. Outcome counts swing by several players "
                "between seeds; repeat on 3-5 seeds before reporting a difference.", ""]
    out += ["| arm | changes |", "|---|---|"]
    for a in arms:
        ch = spec["arms"][a] or {}
        out.append(f"| {a} | {', '.join(f'`{k}: {v}`' for k, v in ch.items()) or 'none (the baseline)'} |")
    out += ["", "| metric | " + " | ".join(arms) + f" | difference from {ref} |",
            "|---|" + "---|" * (len(arms) + 1)]
    for k in REPORT_METRICS:
        cells = [_fmt(results[a], k) for a in arms]
        diffs = []
        for a in arms[1:]:
            va = [r[k] for r in results[a] if isinstance(r.get(k), (int, float))]
            vr = [r[k] for r in results[ref] if isinstance(r.get(k), (int, float))]
            if va and vr:
                diffs.append(f"{a}: {statistics.mean(va) - statistics.mean(vr):+.1f}")
        out.append(f"| {k} | " + " | ".join(cells) + f" | {'; '.join(diffs)} |")
    out += ["", "## Games", "", "| arm | seed | crossed | shot dead | timed out | spoke on red | messages | run |",
            "|---|---|---|---|---|---|---|---|"]
    for a in arms:
        for r in results[a]:
            out.append(f"| {a} | {r['seed']} | {r['crossed']} | {r['eliminated_watcher']} | {r['timed_out']} | "
                       f"{r['speech_on_red']} | {r['messages']} | `{r['run_dir']}` |")
    return "\n".join(out) + "\n"


def run_experiment(spec_path: Path, run_config: str | None = None, allow_paid: bool = False,
                   parallel_games: int = 3, players: str | None = None) -> Path:
    from .cli import _build_agents
    from .game import GameMaster

    spec = load_spec(spec_path)
    name = spec_path.stem
    base_path = Path(spec["baseline"])
    root = project_root_for(base_path) if base_path.is_absolute() else Path.cwd()
    base = load_episode(root / base_path)
    cfgs = {a: arm_config(base, a, ch, name) for a, ch in spec["arms"].items()}
    for a, c in cfgs.items():
        errs = check_config(c, root)
        if errs:
            raise SystemExit(f"arm {a}: config check failed: " + "; ".join(errs))
    paid = paid_models(list(cfgs.values()))
    if paid and not allow_paid and not players:
        raise SystemExit(f"paid models {sorted(paid)}: confirm with the user, then pass --allow-paid")
    rc_path = root / (run_config or spec.get("run_config") or "config/run-batch.yaml")
    run_cfg = load_run(rc_path)
    exp_dir = (root / run_cfg.output_dir / f"exp-{name}-{time.strftime('%Y%m%d-%H%M%S')}").resolve()
    exp_dir.mkdir(parents=True)
    (exp_dir / "experiment.yaml").write_text(spec_path.read_text(encoding="utf-8"), encoding="utf-8")
    jobs = [(a, int(s)) for a in cfgs for s in spec["seeds"]]
    sem = asyncio.Semaphore(max(1, parallel_games))

    async def one(arm: str, seed: int) -> None:
        async with sem:
            cfg = cfgs[arm].model_copy(update={"seed": seed})
            run_dir = exp_dir / f"{arm}-seed-{seed}"
            agents, provider = _build_agents(cfg, run_cfg, players, run_dir)
            res = await GameMaster(cfg, run_cfg, root, run_dir, agents, root / base_path, rc_path,
                                   memory_provider=provider).run()
            print(f"{arm} seed {seed}: crossed {sum(o['status'] == 'crossed' for o in res.outcomes.values())}"
                  f"/{len(res.outcomes)}, ${res.totals['cost_usd']:.4f}", flush=True)

    async def all_jobs() -> None:
        await asyncio.gather(*(one(a, s) for a, s in jobs))

    asyncio.run(all_jobs())
    results = {a: [run_metrics(exp_dir / f"{a}-seed-{s}") for s in spec["seeds"]] for a in cfgs}
    report = render_report(spec, name, results)
    (exp_dir / "report.md").write_text(report, encoding="utf-8")
    (exp_dir / "results.json").write_text(json.dumps({"spec": spec, "results": results}, indent=2,
                                                     ensure_ascii=False) + "\n", encoding="utf-8")
    if players:  # a dry run with scripted players: no logbook line
        return exp_dir
    log = root / "experiments" / "LOG.md"
    cost = sum(r["cost_usd"] or 0 for rs in results.values() for r in rs)
    crossed = ", ".join(f"{a} {_fmt(rs, 'crossed')}" for a, rs in results.items())
    if not log.exists():
        log.write_text("# Experiment log\n\n| date | experiment | question | crossed (mean) | cost | run |\n"
                       "|---|---|---|---|---|---|\n", encoding="utf-8")
    with open(log, "a", encoding="utf-8") as f:
        f.write(f"| {time.strftime('%Y-%m-%d')} | {name} | {spec['question']} | {crossed} | ${cost:.2f} | "
                f"`{exp_dir.relative_to(root)}` |\n")
    return exp_dir


__all__ = ["load_spec", "arm_config", "render_report", "run_experiment", "METRICS"]
