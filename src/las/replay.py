"""Text replay from log.jsonl alone: the true grid and each player's perceived text, per turn."""
from __future__ import annotations

from pathlib import Path
from typing import Optional

from .log import read_log


def grid(width: int, height: int, positions: dict[str, list[int]], watcher: list[int]) -> str:
    """Row height-1 at the top (N), row 0 at the bottom. Players shown by the last two digits of their id."""
    cells = {tuple(p): pid[-2:] for pid, p in positions.items()}
    lines = [" " * 4 + " ".join(f"{x:>2}" for x in range(width))]
    finish = ["  " for _ in range(width)]
    if 0 <= watcher[0] < width:
        finish[watcher[0]] = " W"
    lines.append(" " * 4 + " ".join(finish))
    for y in range(height - 1, -1, -1):
        lines.append(f"{y:>3} " + " ".join(cells.get((x, y), " .") for x in range(width)))
    return "\n".join(lines)


def replay(run_dir: Path, turn: Optional[int] = None, player: Optional[str] = None) -> str:
    recs = read_log(run_dir / "log.jsonl")
    start = next(r for r in recs if r["type"] == "episode_start")
    f = start["config"]["field"]
    w, h, watcher = f["width"], f["height"], start["watcher"]
    out: list[str] = [f"EPISODE {start['episode']}  seed {start['seed']}",
                      "light: " + " ".join(f"{i + 1}:{'G' if c == 'green' else 'R'}"
                                           for i, c in enumerate(start["light_schedule"])), ""]
    by_turn: dict[int, list[dict]] = {}
    for r in recs:
        by_turn.setdefault(r["turn"], []).append(r)
    for t in sorted(k for k in by_turn if k > 0):
        if turn is not None and t != turn:
            continue
        rs = by_turn[t]
        ts = next((r for r in rs if r["type"] == "turn_start"), None)
        if ts is None:
            continue
        out.append(f"===== TURN {t}  light={ts['light'].upper()}")
        pos = {p["id"]: p["pos"] for p in ts["state"] if p["status"] == "on_field"}
        out.append(grid(w, h, pos, watcher))
        for r in rs:
            if r["type"] == "verdict" and (player is None or r["player"] == player):
                rej = "; ".join(f"{x['level']}: {x['reason']}" for x in r["rejections"])
                out.append(f"  {r['player']} action={r['action']} comm={r['comm']}" + (f"  REJECTED[{rej}]" if rej else ""))
                if r.get("feel"):
                    out.append(f"      feel: {r['feel']}")
                if r.get("think"):
                    out.append(f"      think: {r['think']}")
        res = next((r for r in rs if r["type"] == "resolution"), None)
        if res:
            if res["caught"]:
                out.append(f"  caught: {res['caught']}")
            for c in res.get("covered", []):
                out.append(f"  HIDDEN {c['player']} behind {', '.join(c['by'])} ({', '.join(c['why'])})")
            for hit in res.get("hits", []):
                out.append(f"  SHOT {hit['player']} ({hit['roll']}): health {hit['before']} -> {hit['after']}")
            for g in res.get("grabs", []):  # decisions 114
                if g["type"] == "strike" and g["status"] == "applied":
                    out.append(f"  STRUCK {g['target']} by {g['by']}: health {g['before']} -> {g['after']}")
            for e in res["eliminations"]:
                out.append(f"  ELIMINATED {e['player']} ({e['reason']}) at {e['pos']}")
            for c in res["crossings"]:
                out.append(f"  CROSSED {c['player']} by {c['by']}")
        for r in rs:
            if r["type"] == "observation" and (player is None or r["player"] == player):
                out.append(f"  --- {r['player']} saw before acting:")
                out += [f"      {e['text']}" for e in r["events"]]
            if r["type"] == "perceived" and (player is None or r["player"] == player):
                out.append(f"  --- {r['player']} perceived as the turn resolved:")
                out += [f"      {e['text']}" for e in r["events"]]
        te = next((r for r in rs if r["type"] == "turn_end"), None)
        if te:
            out.append("  after: " + ", ".join(f"{p['id']}={p['status']}@{p['pos']}"
                                               + (f" hp{p['health']}" if "health" in p else "") for p in te["state"]))
        out.append("")
    lobby = [r for r in recs if r["type"] == "lobby_verdict" and (player is None or r["player"] == player)]
    if lobby and turn is None:
        out.append("===== LOBBY")
        for r in lobby:
            c = r["comm"]
            what = (f'says "{c["text"]}"' if c["type"] == "say" else
                    f'whispers to {c["to"]}: "{c["text"]}"' if c["type"] == "whisper" else "silent")
            out.append(f"  round {r['round']} {r['player']} {what}" + (f"  REJECTED{r['rejections']}" if r["rejections"] else ""))
            if r.get("feel"):
                out.append(f"      feel: {r['feel']}")
            if r.get("think"):
                out.append(f"      think: {r['think']}")
        out.append("")
    end = next((r for r in recs if r["type"] == "episode_end"), None)
    if end and turn is None:
        out.append("===== END")
        for pid, o in end["outcomes"].items():
            hp = f", health {o['health']} -> {o['health_rested']} rested" if "health" in o else ""
            out.append(f"  {pid}: {o['status']} turn {o['turn']} ({o['reason']}){hp}")
        out.append(f"  totals: {end['totals']}")
    return "\n".join(out) + "\n"
