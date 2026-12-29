"""Command line: las run | batch | experiment | replay | analyze | smoke | vote (spec section 2)."""
from __future__ import annotations

import argparse
import asyncio
import random
import sys
import time
from pathlib import Path

from .config import check_config, load_episode, load_run, project_root_for


def _build_agents(cfg, run_cfg, spec: str | None, run_dir: Path):
    from .players import LLMPlayer, ScriptedPlayer, load_script, parse_players_spec
    from .rng import make_rngs

    kinds = parse_players_spec(spec, [c.id for c in cfg.cast])
    scripted_rng = make_rngs(cfg.seed)["scripted"]
    provider = None
    agents = {}
    for c in sorted(cfg.cast, key=lambda c: c.id):
        kind = kinds[c.id]
        child = random.Random(scripted_rng.getrandbits(64))  # drawn for every player, in id order
        if kind == "llm":
            if provider is None:
                provider = _provider(run_cfg, run_dir)
            agents[c.id] = LLMPlayer(provider, c.model, cfg.referee.retries)
        elif kind.startswith("scripted:"):
            name = kind.split(":", 1)[1]
            script = None
            if name.startswith("script:"):
                script = load_script(name.split(":", 1)[1])
                name = "script"
            agents[c.id] = ScriptedPlayer(name, child, script)
        else:
            raise SystemExit(f"unknown player kind: {kind}")
    return agents, provider


def _provider(run_cfg, run_dir: Path):
    if run_cfg.provider == "openrouter":
        from .providers.openrouter import OpenRouterProvider
        return OpenRouterProvider(run_cfg)
    from .providers import ClaudeCliProvider
    # Run players from an empty folder so nothing in the project leaks into their context.
    cwd = run_dir / "cwd"
    cwd.mkdir(parents=True, exist_ok=True)
    if run_cfg.provider == "mixed":  # decisions 113
        from .providers.mixed import MixedProvider
        from .providers.openrouter import OpenRouterProvider
        return MixedProvider(ClaudeCliProvider(run_cfg, cwd=cwd), OpenRouterProvider(run_cfg))
    return ClaudeCliProvider(run_cfg, cwd=cwd)


def cmd_run(args) -> int:
    from .game import GameMaster

    cfg_path = Path(args.config)
    cfg = load_episode(cfg_path)
    root = project_root_for(cfg_path)
    run_cfg_path = Path(args.run_config) if args.run_config else root / "config" / "run.yaml"
    run_cfg = load_run(run_cfg_path)
    errs = check_config(cfg, root)
    if errs:
        print("Config check failed:", *[f"  - {e}" for e in errs], sep="\n", file=sys.stderr)
        return 2
    if args.seed is not None:
        cfg = cfg.model_copy(update={"seed": args.seed})
    if args.out:
        run_dir = Path(args.out).resolve()
    else:
        stamp = time.strftime("%Y%m%d-%H%M%S")
        run_dir = (root / run_cfg.output_dir / f"{cfg.episode}-{stamp}").resolve()
    agents, provider = _build_agents(cfg, run_cfg, args.players, run_dir)
    if cfg.game == "bridge":  # decisions 128
        from .bridge import BridgeMaster
        res = asyncio.run(BridgeMaster(cfg, run_cfg, root, run_dir, agents, cfg_path, run_cfg_path).run())
        print(f"Run written to {res.run_dir} (read bridge.md)")
        for pid, o in res.outcomes.items():
            print(f"  {pid} (bridge {o['group']}): {o['status']} on turn {o['turn']} ({o['reason']})")
        if res.stopped:
            print(f"  stopped early: budget {res.stopped}")
        print(f"  calls: {res.totals['calls']}, estimated cost: ${res.totals['cost_usd']:.4f}")
        return 0
    if cfg.game == "marbles":  # decisions 132
        from .marbles import MarblesMaster
        res = asyncio.run(MarblesMaster(cfg, run_cfg, root, run_dir, agents, cfg_path, run_cfg_path).run())
        print(f"Run written to {res.run_dir} (read marbles.md)")
        for pid, o in res.outcomes.items():
            print(f"  {pid} (pair {o['pair']}): {o['status']} at step {o['turn']} with {o['marbles']} marbles "
                  f"({o['reason']})")
        if res.stopped:
            print(f"  stopped early: budget {res.stopped}")
        print(f"  calls: {res.totals['calls']}, estimated cost: ${res.totals['cost_usd']:.4f}")
        return 0
    from .roster import RosterError
    try:
        gm = GameMaster(cfg, run_cfg, root, run_dir, agents, cfg_path, run_cfg_path, memory_provider=provider)
    except RosterError as e:
        print(f"Roster check failed: {e}", file=sys.stderr)
        return 2
    res = asyncio.run(gm.run())
    print(f"Run written to {res.run_dir}")
    for pid, o in res.outcomes.items():
        hp = f", health {o['health']} -> {o['health_rested']} after rest" if "health" in o else ""
        print(f"  {pid}: {o['status']} on turn {o['turn']} ({o['reason']}){hp}")
    if res.stopped:
        print(f"  stopped early: budget {res.stopped}")
    print(f"  calls: {res.totals['calls']}, estimated cost: ${res.totals['cost_usd']:.4f}")
    if run_cfg.analysis and run_cfg.analysis.auto and res.totals["calls"] > 0:
        from .analyze import run_analyze
        try:
            a = run_analyze(res.run_dir, run_cfg, root)
            print(f"  analysis ({run_cfg.analysis.model}): {a['analysis']['verdict']}  (${a['meta']['cost_usd']:.4f})")
        except SystemExit as e:
            print(f"  analysis skipped: {e}", file=sys.stderr)
    return 0


def cmd_batch(args) -> int:
    """Run one config over several seeds, each with a fresh roster, then summarise (decisions 70)."""
    from .batch import run_metrics, write_summary
    from .game import GameMaster

    cfg_path = Path(args.config)
    base = load_episode(cfg_path)
    root = project_root_for(cfg_path)
    run_cfg_path = Path(args.run_config) if args.run_config else root / "config" / "run.yaml"
    run_cfg = load_run(run_cfg_path)
    errs = check_config(base, root)
    if errs:
        print("Config check failed:", *[f"  - {e}" for e in errs], sep="\n", file=sys.stderr)
        return 2
    seeds = [int(s) for s in args.seeds.split(",")] if args.seeds else [base.seed + i for i in range(args.runs)]
    batch_dir = (root / run_cfg.output_dir / f"batch-{base.episode}-{time.strftime('%Y%m%d-%H%M%S')}").resolve()
    batch_dir.mkdir(parents=True)
    rows = []
    for seed in seeds:
        upd = {"seed": seed}
        if base.health:  # runs are independent: no roster carries health between them
            upd["health"] = base.health.model_copy(update={"roster_file": None})
        cfg = base.model_copy(update=upd)
        run_dir = batch_dir / f"seed-{seed}"
        agents, provider = _build_agents(cfg, run_cfg, args.players, run_dir)
        res = asyncio.run(GameMaster(cfg, run_cfg, root, run_dir, agents, cfg_path, run_cfg_path,
                                     memory_provider=provider).run())
        print(f"seed {seed}: crossed {sum(o['status'] == 'crossed' for o in res.outcomes.values())}"
              f"/{len(res.outcomes)}, ${res.totals['cost_usd']:.4f}", flush=True)
        if run_cfg.analysis and run_cfg.analysis.auto and res.totals["calls"] > 0 and not args.no_analysis:
            from .analyze import run_analyze
            try:
                run_analyze(run_dir, run_cfg, root)
            except SystemExit as e:
                print(f"  analysis skipped: {e}", file=sys.stderr)
        rows.append(run_metrics(run_dir))
        write_summary(batch_dir, base.episode, rows)  # rewritten after every run, so a stopped batch keeps its rows
    print(f"Batch written to {batch_dir}")
    print((batch_dir / "summary.md").read_text(encoding="utf-8"))
    return 0


def cmd_experiment(args) -> int:
    """Run an experiment file: every arm on every seed, then a comparison report (decisions 97)."""
    from .experiment import run_experiment
    exp_dir = run_experiment(Path(args.spec), args.run_config, args.allow_paid, args.parallel, args.players)
    print(f"Experiment written to {exp_dir}")
    print((exp_dir / "report.md").read_text(encoding="utf-8"))
    return 0


def cmd_analyze(args) -> int:
    from .analyze import run_analyze
    run_dir = Path(args.run_dir).resolve()
    root = Path(__file__).resolve().parents[2]
    run_cfg = load_run(Path(args.run_config) if args.run_config else root / "config" / "run.yaml")
    a = run_analyze(run_dir, run_cfg, root)
    print(f"{run_dir / 'analysis.md'}  ({a['meta']['model']}, ${a['meta']['cost_usd']:.4f})")
    print(f"verdict: {a['analysis']['verdict']}")
    return 0


def cmd_replay(args) -> int:
    from .replay import replay
    print(replay(Path(args.run_dir), turn=args.turn, player=args.player), end="")
    return 0


def cmd_smoke(args) -> int:
    from .content import load_content
    from .model import Player
    from .prompts import system_prompt
    from .referee import referee, reply_schema
    from .model import GameState

    cfg_path = Path(args.config)
    cfg = load_episode(cfg_path)
    root = project_root_for(cfg_path)
    run_cfg = load_run(Path(args.run_config) if args.run_config else root / "config" / "run.yaml")
    member = next((c for c in cfg.cast if c.id == args.player), None)
    if member is None:
        raise SystemExit(f"no player {args.player} in the cast")
    content = load_content(cfg, root)
    p = Player(member.id, member.profile, member.model, member.persona, (3, 0), cfg.stamina.start)
    run_dir = root / run_cfg.output_dir / f"smoke-{time.strftime('%Y%m%d-%H%M%S')}"
    sys_path = run_dir / "system.txt"
    sys_path.parent.mkdir(parents=True, exist_ok=True)
    sys_path.write_text(system_prompt(p, cfg, content), encoding="utf-8")
    prompt = ("TURN 1\nYou are at (3,0). Stamina: 4 of 4.\n\nNOW\n- "
              + content.perception["song"]["begins"].format(dir="N") + "\n\nChoose your action for turn 1.\n")
    provider = _provider(run_cfg, run_dir)
    res = asyncio.run(provider.call(sys_path, prompt, reply_schema(cfg), member.model))
    print("argv:", " ".join(res.argv))
    print(f"ok={res.ok} error={res.error} timed_out={res.timed_out} duration_ms={res.duration_ms} "
          f"cost=${res.cost_usd:.5f}")
    print("usage:", res.usage)
    print("reply:", res.parsed)
    if res.ok:
        from .model import Reply
        v = referee(p, Reply(raw=res.parsed), GameState(cfg.field.width, cfg.field.height, {p.id: p}), cfg, {})
        print("verdict:", v.to_dict())
    return 0 if res.ok else 1


def cmd_vote(args) -> int:
    """Decisions 121: run the vote after a finished game, from its log; nothing is played again."""
    import yaml
    from .config import VoteCfg
    from .experiment import FREE_MODELS
    from .log import read_log
    from .vote import vote_on_run

    root = Path(__file__).resolve().parents[2]
    game_dir = Path(args.game_dir).resolve()
    if not (game_dir / "log.jsonl").is_file():
        raise SystemExit(f"no log.jsonl in {game_dir}")
    vcfg = VoteCfg.model_validate(yaml.safe_load(Path(args.vote).read_text(encoding="utf-8")))
    recs = read_log(game_dir / "log.jsonl")
    start = next(r for r in recs if r["type"] == "episode_start")
    end = next((r for r in recs if r["type"] == "episode_end"), None)
    if end is None:
        raise SystemExit("the game has no episode_end: it did not finish")
    voters = [pid for pid, o in end["outcomes"].items() if o["status"] == "crossed"]
    models = {args.model or start["players"][pid]["model"] for pid in voters}
    scripted = args.players == "scripted"
    paid = sorted(m for m in models if not m.startswith(FREE_MODELS))
    if paid and not scripted and not args.allow_paid:
        raise SystemExit(f"paid voters {paid}: pass --allow-paid (or --model claude-haiku-5-5, or --players scripted)")
    out = Path(args.out) if args.out else game_dir.parent / f"vote-{game_dir.name}-{Path(args.vote).stem}-{time.strftime('%Y%m%d-%H%M%S')}"
    out = out.resolve()
    provider = None
    if not scripted:
        rc = Path(args.run_config) if args.run_config else (game_dir / "run.yaml" if (game_dir / "run.yaml").is_file()
                                                            else root / "config" / "run.yaml")
        provider = _provider(load_run(rc), out)
    r = asyncio.run(vote_on_run(game_dir, vcfg, root, provider, out, args.model))
    print(f"{out / 'vote.md'}")
    if r["result"] is None:
        print("no vote: too few survivors")
        return 0
    print(f"{r['announcement']}  (${r['cost_usd']:.4f})")
    for b in r["ballots"]:
        print(f"  {b['player']} {b['vote'] or 'blank':8} {b['reason'] or ''}")
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="las")
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="run a game")
    r.add_argument("config")
    r.add_argument("--players", help="scripted:<stand|forward|random|oracle|honest|script:FILE> for all, "
                                     "or 017=scripted:oracle,041=llm")
    r.add_argument("--run-config")
    r.add_argument("--out", help="run directory (default runs/<episode>-<timestamp>)")
    r.add_argument("--seed", type=int, help="override the episode seed")
    r.set_defaults(func=cmd_run)
    b = sub.add_parser("batch", help="run one config over several seeds and summarise")
    b.add_argument("config")
    b.add_argument("--runs", type=int, default=5, help="number of seeds, from the config seed up (default 5)")
    b.add_argument("--seeds", help="explicit comma-separated seeds instead of --runs")
    b.add_argument("--players")
    b.add_argument("--run-config")
    b.add_argument("--no-analysis", action="store_true", help="skip the per-run analyst")
    b.set_defaults(func=cmd_batch)
    e = sub.add_parser("experiment", help="run an experiment file (arms x seeds) and write a comparison report")
    e.add_argument("spec")
    e.add_argument("--run-config", help="default: the spec's run_config, else config/run-batch.yaml")
    e.add_argument("--parallel", type=int, default=3, help="games at once (default 3)")
    e.add_argument("--players", help="scripted players for a dry run, as for las run")
    e.add_argument("--allow-paid", action="store_true", help="allow players other than Haiku or local Ollama")
    e.set_defaults(func=cmd_experiment)
    rp = sub.add_parser("replay", help="print a run from its log")
    rp.add_argument("run_dir")
    rp.add_argument("--turn", type=int)
    rp.add_argument("--player")
    rp.set_defaults(func=cmd_replay)
    an = sub.add_parser("analyze", help="behaviour report on a finished run, by the analysis model")
    an.add_argument("run_dir")
    an.add_argument("--run-config")
    an.set_defaults(func=cmd_analyze)
    s = sub.add_parser("smoke", help="one real LLM call for one player")
    s.add_argument("config")
    s.add_argument("--player", required=True)
    s.add_argument("--run-config")
    s.set_defaults(func=cmd_smoke)
    v = sub.add_parser("vote", help="the survivors of a finished game vote to continue or stop (from its log)")
    v.add_argument("game_dir", help="a game's run directory (with log.jsonl, players/)")
    v.add_argument("--vote", default="config/vote-continue.yaml", help="the vote settings (default %(default)s)")
    v.add_argument("--run-config", help="default: the game's run.yaml")
    v.add_argument("--model", help="every voter uses this model instead of its own (logged)")
    v.add_argument("--players", choices=["scripted"], help="scripted ballots: a dry run with no calls")
    v.add_argument("--allow-paid", action="store_true", help="allow voters other than Haiku or local Ollama")
    v.add_argument("--out", help="output directory (default: next to the game directory)")
    v.set_defaults(func=cmd_vote)
    args = ap.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
