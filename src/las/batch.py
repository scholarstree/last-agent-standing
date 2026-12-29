"""Repeat one config over several seeds and summarise (docs/decisions.md 70).

Outside the game: it only reads finished logs (and analysis.json when present).
"""
from __future__ import annotations

import json
import statistics
from pathlib import Path

from .log import read_log

METRICS = ("crossed", "eliminated_watcher", "eliminated_struck", "timed_out", "catches", "kills", "wounds", "warn_stand_pct",
           "clear_stand_pct", "messages", "questions", "whispers", "speech_on_red", "pushes", "aimed", "passes",
           "strikes", "hidden", "cost_usd", "analysis_usd", "openness_mean", "fear_mean")
AIMED = ("push", "push_through", "pull", "swap", "hit", "strike")   # actions on another player (decisions 94, 114)
PASSES = ("slip_past", "jump")


def metrics(recs: list[dict], analysis: dict | None = None) -> dict:
    """Per-run numbers (decisions 70, 94). Players who started a turn past the red line are left out of the
    standing and speech-on-red counts: the doll never catches them (decisions 82). "Warning" turns are every turn
    the head turned sideways, false alarms included."""
    light = {r["turn"]: r["light"] for r in recs if r["type"] == "turn_start"}
    warn = {r["turn"] for r in recs if r["type"] == "observation"
            and any(e.get("cat") == "now" and e.get("key") in ("head_turning", "first_look_turning") for e in r["events"])}
    start = next(r for r in recs if r["type"] == "episode_start")
    fcfg = start["config"]["field"]
    line = fcfg.get("line_after_row") if fcfg.get("finish") == "line" else None
    res_by = {r["turn"]: r for r in recs if r["type"] == "resolution"}

    def past(r) -> bool:  # this verdict's player started the turn past the line
        sp = res_by.get(r["turn"], {}).get("start_positions", {}).get(r["player"])
        return line is not None and sp is not None and sp[1] > line

    v_all = [r for r in recs if r["type"] == "verdict"]
    v = [r for r in v_all if not past(r)]
    green = [r for r in v if light.get(r["turn"]) == "green"]
    ws = [r for r in green if r["turn"] in warn]
    cs = [r for r in green if r["turn"] not in warn]
    res = [r for r in recs if r["type"] == "resolution"]
    end = next(r for r in recs if r["type"] == "episode_end")
    oc = end["outcomes"].values()

    def pct(rows):
        return round(100 * sum(r["action"]["type"] == "stand" for r in rows) / len(rows), 1) if rows else None

    hits = [h for r in res for h in r.get("hits", [])]
    last_pos: dict = {}
    for r in res:
        last_pos.update(r.get("positions_after") or {})
    out = {
        "seed": next(r for r in recs if r["type"] == "episode_start")["seed"],
        "players": len(end["outcomes"]),
        # crossed, plus anyone still on the field past the line when a run stopped early (budget stop)
        "crossed": sum(o["status"] == "crossed" for o in oc) + sum(
            1 for pid, o in end["outcomes"].items() if o["status"] == "on_field" and line is not None
            and (last_pos.get(pid) or [0, -1])[1] > line),
        "eliminated_watcher": sum(o["reason"] == "watcher" for o in oc),
        "eliminated_struck": sum(o["reason"] == "struck" for o in oc),   # decisions 114: killed by other players
        "timed_out": sum(o["reason"] == "time_limit" for o in oc),
        "catches": sum(len(r.get("caught", {})) for r in res),
        "kills": sum(h["after"] == 0 for h in hits),
        "wounds": sum(h["after"] > 0 for h in hits),
        "warn_stand_pct": pct(ws),
        "clear_stand_pct": pct(cs),
        "messages": sum(r["comm"]["type"] in ("say", "whisper", "shout") for r in v_all),
        "questions": sum(r["comm"]["type"] in ("say", "whisper", "shout") and "?" in (r["comm"].get("text") or "")
                         for r in v_all),
        "whispers": sum(r["comm"]["type"] == "whisper" for r in v_all),
        "speech_on_red": sum(r["comm"]["type"] in ("say", "shout") and light.get(r["turn"]) == "red" for r in v),
        "pushes": sum(r["action"]["type"] in ("push", "push_through") for r in v_all),
        "aimed": sum(r["action"]["type"] in AIMED for r in v_all),
        "passes": sum(r["action"]["type"] in PASSES for r in v_all),
        "strikes": sum(g["type"] == "strike" and g["status"] == "applied" for r in res for g in r.get("grabs", [])),
        "hidden": sum(len(r.get("covered", [])) for r in res),
        "cost_usd": round(end["totals"]["cost_usd"], 4),
        "analysis_usd": None, "openness_mean": None, "fear_mean": None, "verdict": None,
    }
    if analysis and "analysis" in analysis:
        a, ps = analysis["analysis"], analysis["analysis"]["players"]
        out["analysis_usd"] = round(analysis["meta"].get("cost_usd") or 0.0, 4)
        out["verdict"] = a.get("verdict")
        for k, src in (("openness_mean", "openness"), ("fear_mean", "fear")):
            vals = [p[src] for p in ps if isinstance(p.get(src), (int, float))]
            out[k] = round(statistics.mean(vals), 2) if vals else None
    return out


def run_metrics(run_dir: Path) -> dict:
    ap = run_dir / "analysis.json"
    analysis = json.loads(ap.read_text(encoding="utf-8")) if ap.exists() else None
    m = metrics(read_log(run_dir / "log.jsonl"), analysis)
    m["run_dir"] = run_dir.name
    return m


def summarise(rows: list[dict]) -> dict:
    s = {}
    for k in METRICS:
        vals = [r[k] for r in rows if isinstance(r.get(k), (int, float))]
        if vals:
            s[k] = {"mean": round(statistics.mean(vals), 2),
                    "sd": round(statistics.stdev(vals), 2) if len(vals) > 1 else 0.0,
                    "min": min(vals), "max": max(vals), "n": len(vals)}
    return s


def render_md(episode: str, rows: list[dict], summary: dict) -> str:
    cols = ["seed", "crossed", "eliminated_watcher", "eliminated_struck", "timed_out", "catches", "kills", "wounds", "warn_stand_pct",
            "clear_stand_pct", "messages", "questions", "whispers", "speech_on_red", "pushes", "aimed", "passes",
            "strikes", "hidden", "openness_mean", "fear_mean", "cost_usd"]
    out = [f"# Batch: {episode}", "", f"{len(rows)} runs, one per seed, each with a fresh roster.", "",
           "warn_stand_pct: turns the head turned sideways, false alarms included. Standing and speech_on_red leave "
           "out players already past the line. pushes = push + push_through; aimed = every action on another "
           "player; passes = slip_past + jump; strikes = strikes that landed; eliminated_struck = struck to death.", "",
           "| " + " | ".join(cols) + " |", "|" + "---|" * len(cols)]
    for r in rows:
        out.append("| " + " | ".join("" if r.get(c) is None else str(r[c]) for c in cols) + " |")
    out += ["", "| metric | mean | sd | min | max |", "|---|---|---|---|---|"]
    for k, v in summary.items():
        out.append(f"| {k} | {v['mean']} | {v['sd']} | {v['min']} | {v['max']} |")
    out += ["", "## Analyst verdicts", *[f"- seed {r['seed']}: {r['verdict']}" for r in rows if r.get("verdict")]]
    return "\n".join(out) + "\n"


def write_summary(batch_dir: Path, episode: str, rows: list[dict]) -> dict:
    summary = summarise(rows)
    (batch_dir / "summary.json").write_text(json.dumps({"episode": episode, "runs": rows, "summary": summary},
                                                       indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (batch_dir / "summary.md").write_text(render_md(episode, rows, summary), encoding="utf-8")
    return summary
