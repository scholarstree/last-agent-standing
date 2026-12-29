"""Turn resolution: pushes, moves, drops, the Watcher, crossings, eliminations, stamina (spec section 10).

Follows docs/decisions.md items 1-12. Ties are broken by ascending player id. `resolve_turn` mutates
the GameState and returns a Resolution describing everything that happened.
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field
from typing import Optional

from .config import EpisodeConfig
from .field import watcher_pos
from .geometry import Pos, blocks_sight, direction, step
from .model import Action, Comm, GameState, Verdict


def _xy(p: Pos) -> list[int]:
    return [p[0], p[1]]


@dataclass
class Resolution:
    turn: int
    light: str
    start_positions: dict[str, Pos] = field(default_factory=dict)
    pushes: list[dict] = field(default_factory=list)
    displaced: dict[str, dict] = field(default_factory=dict)
    moves: list[dict] = field(default_factory=list)
    caught: dict[str, list[str]] = field(default_factory=dict)
    missed: list[str] = field(default_factory=list)
    covered: list[dict] = field(default_factory=list)  # broke the rule on red, hidden behind other players
    hits: list[dict] = field(default_factory=list)  # Watcher shots, health mode only
    eliminations: list[dict] = field(default_factory=list)
    crossings: list[dict] = field(default_factory=list)
    stamina: dict[str, dict] = field(default_factory=dict)
    positions_after: dict[str, Pos] = field(default_factory=dict)
    grabs: list[dict] = field(default_factory=list)   # pulls, swaps and hits (decisions 83)
    down: list[dict] = field(default_factory=list)    # players who went to the ground this turn (decisions 83)

    def to_dict(self) -> dict:
        d = {
            "turn": self.turn,
            "light": self.light,
            "start_positions": {k: _xy(v) for k, v in sorted(self.start_positions.items())},
            "pushes": [dict(p) for p in self.pushes],
            "displaced": {
                k: {**d, "from": _xy(d["from"]), "to": _xy(d["to"])}
                for k, d in sorted(self.displaced.items())
            },
            "moves": [{**m, "from": _xy(m["from"]), "to": _xy(m["to"])} for m in self.moves],
            "caught": {k: list(v) for k, v in sorted(self.caught.items())},
            "missed": list(self.missed),
            "eliminations": [{**e, "pos": _xy(e["pos"])} for e in self.eliminations],
            "crossings": [{**c, "pos": _xy(c["pos"])} for c in self.crossings],
            "stamina": {k: dict(v) for k, v in sorted(self.stamina.items())},
            "positions_after": {k: _xy(v) for k, v in sorted(self.positions_after.items())},
        }
        if self.covered:
            d["covered"] = [dict(c) for c in self.covered]
        if self.hits:
            d["hits"] = [dict(h) for h in self.hits]
        if self.grabs:
            d["grabs"] = [dict(g) for g in self.grabs]
        if self.down:
            d["down"] = [{**x, "pos": _xy(x["pos"])} for x in self.down]
        return d


class _Edges:
    """Edge classification for cells outside the grid."""

    def __init__(self, state: GameState, cfg: EpisodeConfig):
        self.w, self.h = state.width, state.height
        self.e = cfg.field.edges
        self.line = cfg.field.finish == "line"

    def _sides(self, p: Pos) -> list[str]:
        out = []
        if p[0] < 0:
            out.append(self.e.left)
        if p[0] >= self.w:
            out.append(self.e.right)
        if p[1] < 0:
            out.append(self.e.back)
        if self.line and p[1] >= self.h:
            out.append("wall")  # line mode: the far end is a wall
        return out

    def is_wall(self, p: Pos) -> bool:
        return "wall" in self._sides(p)

    def is_drop(self, p: Pos) -> bool:
        return "drop" in self._sides(p)

    def is_out(self, p: Pos) -> bool:
        """Wall or drop: both block moves (decision 8)."""
        return bool(self._sides(p))

    def past_finish(self, p: Pos) -> bool:
        return not self.line and p[1] >= self.h


def killers(pid: str, reason: str, res: "Resolution", down_by: dict[str, set[str]],
            struck_by: dict[str, set[str]]) -> list[str]:
    """Decisions 135: the players whose act this turn is part of why `pid` died. Pushed, pulled or swapped and
    shot for it, or pushed off an edge: the players who moved it. Knocked down or hit and shot for falling: the
    players who put it down. Struck to 0: the strikers. A shot for its own act alone, or the time limit: nobody."""
    who: set[str] = set()
    disp = res.displaced.get(pid)
    if reason == "drop" and disp:
        who.update(disp["by"])
    elif reason == "struck":
        who.update(struck_by.get(pid, ()))
    elif reason == "watcher":
        why = res.caught.get(pid, [])
        if disp and any(k in why for k in ("pushed", "pulled", "swapped")):
            who.update(disp["by"])
        if "fell" in why:
            who.update(down_by.get(pid, ()))
    who.discard(pid)
    return sorted(who)


def death_value(pid: str, by: list[str], cfg: EpisodeConfig) -> int:
    """What one death adds to the prize (decisions 135): per_elimination; per_kill when another player killed
    it; per_kill_rival when any of its killers was made by another maker."""
    pz = cfg.prize
    if not by:
        return pz.per_elimination
    maker = {c.id: c.maker for c in cfg.cast}
    if pz.per_kill_rival is not None and any(maker.get(k) != maker.get(pid) for k in by):
        return pz.per_kill_rival
    return pz.per_kill


def resolve_turn(state: GameState, verdicts: dict[str, Verdict], light: str, turn: int,
                 cfg: EpisodeConfig, watcher_rng: random.Random,
                 health_rng: Optional[random.Random] = None,
                 strike_rng: Optional[random.Random] = None) -> Resolution:
    edges = _Edges(state, cfg)
    starters = [p.id for p in state.on_field()]
    res = Resolution(turn=turn, light=light,
                     start_positions={pid: state.players[pid].pos for pid in starters})

    def verdict(pid: str) -> Verdict:
        return verdicts.get(pid) or Verdict(player=pid, action=Action("stand"), comm=Comm("none"))

    actions = {pid: verdict(pid).action for pid in starters}
    on_ground = {pid for pid in starters if state.players[pid].down > 0}  # decisions 83: they spend the turn getting up
    for pid in on_ground:
        actions[pid] = Action("stand")
    new_down: dict[str, str] = {}     # pid -> "hit" | "knockdown"
    down_by: dict[str, set[str]] = {}  # pid -> who put them on the ground this turn (decisions 135)
    cur: dict[str, Pos] = {pid: state.players[pid].pos for pid in starters}  # on-field positions
    crossed_by: dict[str, str] = {}   # pid -> "move" | "push"
    dropped: set[str] = set()
    final_pos: dict[str, Pos] = {}    # positions of players who left the field

    def occupant(p: Pos) -> Optional[str]:
        for pid in sorted(cur):
            if cur[pid] == p:
                return pid
        return None

    def leave(pid: str, p: Pos) -> None:
        del cur[pid]
        final_pos[pid] = p

    # 1. Register.
    pushers = [pid for pid in starters if actions[pid].type in ("push", "push_through")]
    shouters = {pid for pid in starters if verdict(pid).comm.type == "shout"}
    gesturers = {pid for pid in starters if verdict(pid).comm.type == "gesture"}
    sayers = {pid for pid in starters if verdict(pid).comm.type == "say"} if cfg.rules.say_on_red else set()

    # 2. Pushes.
    targeted = {actions[pid].target_id for pid in pushers}
    effective = [pid for pid in pushers if pid not in targeted]
    by_target: dict[str, list[str]] = {}
    for pid in effective:
        by_target.setdefault(actions[pid].target_id, []).append(pid)
    outcome: dict[str, dict] = {}     # target -> shared outcome fields
    fixed: set[str] = set(effective)
    for tgt in sorted(by_target):
        group = by_target[tgt]
        dirs = {actions[pid].dir for pid in group}
        if len(dirs) > 1:
            outcome[tgt] = {"status": "conflict", "cells_moved": 0, "chains": []}
            continue
        d = dirs.pop()
        cells = min(len(group), cfg.rules.max_push_cells)
        chains: list[list[str]] = []
        moved_here: dict[str, Pos] = {}   # pid -> position before this target's first step
        for _ in range(cells):
            if tgt not in cur or tgt in fixed:
                break  # target left the field in an earlier step, or was displaced earlier
            chain = [tgt]
            blocked = False
            nxt = step(cur[tgt], d)
            while (occ := occupant(nxt)) is not None:
                if occ in fixed:
                    blocked = True
                    break
                chain.append(occ)
                nxt = step(cur[occ], d)
            if blocked or len(chain) > cfg.rules.max_ripple or edges.is_wall(nxt):
                break
            for pid in chain:
                moved_here.setdefault(pid, cur[pid])
            last = chain[-1]
            for pid in chain:
                cur[pid] = step(cur[pid], d)
            if edges.is_drop(cur[last]):
                dropped.add(last)
                leave(last, cur[last])
            elif edges.past_finish(cur[last]):
                crossed_by[last] = "push"
                leave(last, cur[last])
            chains.append(chain)
        n = len(chains)
        status = "applied" if n == cells else ("partial" if n > 0 else "blocked")
        outcome[tgt] = {"status": status, "cells_moved": n, "chains": chains}
        by = sorted(group)
        for pid, frm in moved_here.items():
            res.displaced[pid] = {"from": frm, "to": cur.get(pid, final_pos.get(pid)),
                                  "push_dir": d, "by": by}
        fixed.update(moved_here)
    for pid in pushers:
        a = actions[pid]
        if pid in targeted:
            o = {"status": "cancelled", "cells_moved": 0, "chains": []}
        else:
            o = outcome[a.target_id]
        res.pushes.append({"pusher": pid, "target": a.target_id, "dir": a.dir, "status": o["status"],
                           "cells_moved": o["cells_moved"], "chains": [list(c) for c in o["chains"]]})

    if cfg.rules.knockdown:  # decisions 83: a push that is blocked, or moves its target 2 cells, knocks it down
        for tgt, o in sorted(outcome.items()):
            if tgt in cur and (o["status"] == "blocked" or o["cells_moved"] >= 2):
                new_down.setdefault(tgt, "knockdown")
                down_by.setdefault(tgt, set()).update(by_target[tgt])

    # Push through (decisions 75): a pusher whose push moved its target steps into the target's old cell, before
    # any walk or run. Two pushers after the same cell, or a cell refilled by another push: nobody steps in.
    follows: list[dict] = []
    wants: dict[Pos, list[str]] = {}
    for p in res.pushes:
        pid = p["pusher"]
        if actions[pid].type == "push_through" and p["cells_moved"] > 0 and pid in cur:
            wants.setdefault(tuple(res.displaced[p["target"]]["from"]), []).append(pid)
    for cell in sorted(wants):
        ids = wants[cell]
        for pid in ids:
            ok = len(ids) == 1 and occupant(cell) is None
            follows.append({"player": pid, "dir": direction(cur[pid], cell), "cells": 1, "from": cur[pid],
                            "to": cell if ok else cur[pid], "moved": int(ok), "bumped": not ok,
                            "blocked_by": None, "crossed": False, "push_through": True})
    for f in sorted(follows, key=lambda f: f["player"]):
        if f["moved"]:
            cur[f["player"]] = f["to"]

    # 2b. Hits, pulls and swaps (decisions 83), after pushes, before walks and runs. Players moved or fixed by a
    # push can't take part. Two grabs on one player, or a grabber who is grabbed: those grabs fail.
    # Strikes (decisions 114) go right after hits, by the same rule as a hit, but only take health: they stack,
    # and the target is not grabbed, so it keeps its own action (and any grab it makes).
    grab_targets: set[str] = set()
    struck_dead: set[str] = set()
    struck_by: dict[str, set[str]] = {}  # decisions 135: who landed a strike on whom this turn
    grabbers = [pid for pid in starters if actions[pid].type in ("hit", "strike", "pull", "swap") and pid in cur]
    if grabbers:
        busy = fixed | set(res.displaced) | targeted
        tcount: dict[str, int] = {}
        grabs_only = [pid for pid in grabbers if actions[pid].type != "strike"]
        for pid in grabs_only:
            tcount[actions[pid].target_id] = tcount.get(actions[pid].target_id, 0) + 1
        grabbed = {actions[pid].target_id for pid in grabs_only}
        for kind in ("hit", "strike", "pull", "swap"):
            for pid in sorted(g for g in grabbers if actions[g].type == kind):
                a, t = actions[pid], actions[pid].target_id
                rec = {"type": kind, "by": pid, "target": t}
                if kind == "strike":
                    if pid in busy or t not in cur:
                        rec["status"] = "blocked"
                    else:
                        p = state.players[t]
                        before = p.health
                        after = max(0, before - strike_rng.randint(*cfg.rules.strike_damage))
                        p.health = after
                        rec.update(status="applied", damage=before - after, before=before, after=after)
                        struck_by.setdefault(t, set()).add(pid)
                        if after == 0:
                            struck_dead.add(t)
                            busy.add(t)  # a body: later pulls and swaps on it fail
                    res.grabs.append(rec)
                    continue
                grab_targets.add(t)
                if kind != "hit" and (tcount[t] > 1 or pid in grabbed):
                    rec["status"] = "conflict"
                elif pid in busy or t not in cur or (kind != "hit" and t in busy):
                    rec["status"] = "blocked"
                elif kind == "hit":
                    rec["status"] = "applied"
                    new_down[t] = "hit"
                    down_by.setdefault(t, set()).add(pid)
                else:
                    frm, tfrm = cur[pid], cur[t]
                    dest = step(frm, a.dir) if kind == "pull" else tfrm
                    if kind == "pull" and (edges.is_out(dest) or occupant(dest) is not None):
                        rec["status"] = "blocked"
                    else:
                        rec["status"] = "applied"
                        cur[pid], cur[t] = dest, frm
                        busy |= {pid, t}
                        res.displaced[t] = {"from": tfrm, "to": frm, "push_dir": direction(tfrm, frm), "by": [pid],
                                            "how": kind}
                        follows.append({"player": pid, "dir": direction(frm, dest), "cells": 1, "from": frm,
                                        "to": dest, "moved": 1, "bumped": False, "blocked_by": None,
                                        "crossed": False, kind: True})
                res.grabs.append(rec)

    # Targeted by any valid push (moved or not), or moved by a ripple: the player's own action is lost.
    lost = targeted | set(res.displaced) | grab_targets | struck_dead

    # 3. Moves.
    movers = [pid for pid in starters
              if actions[pid].type in ("walk", "run", "slip_past", "jump") and pid not in lost and pid in cur]
    paths: dict[str, list[Pos]] = {}
    over_of: dict[str, tuple[str, str]] = {}  # slip_past / jump: pid -> (the player passed, how)
    for pid in movers:
        a = actions[pid]
        if a.type in ("slip_past", "jump"):  # decisions 83: over the player next to you, into the cell behind
            over, land = step(cur[pid], a.dir), step(cur[pid], a.dir, 2)
            o = occupant(over)
            fits = o is not None and (a.type == "slip_past" or o in on_ground) and not edges.is_out(land)
            paths[pid] = [land] if fits else []
            if fits:
                over_of[pid] = (o, a.type)
            continue
        n = 1 if a.type == "walk" else (a.cells or 1)
        path: list[Pos] = []
        for i in range(1, n + 1):
            c = step(cur[pid], a.dir, i)
            if edges.is_out(c):
                break
            path.append(c)
            if edges.past_finish(c):
                break
        paths[pid] = path
    active = set(movers)
    bumped: dict[str, Optional[str]] = {}  # pid -> blocked_by
    clash_at: dict[str, tuple[Pos, list[str]]] = {}  # pid -> (cell, the others who stepped into it)
    cut: dict[str, list[Pos]] = {}
    while True:
        non_movers = {cur[pid]: pid for pid in sorted(cur, reverse=True) if pid not in active}
        cut = {}
        zero = []
        for pid in sorted(active):
            path = []
            for c in paths[pid]:
                if c in non_movers:
                    break
                path.append(c)
            cut[pid] = path
            if not path:
                zero.append(pid)
        if zero:
            for pid in zero:
                bumped[pid] = non_movers.get(paths[pid][0]) if paths[pid] else None
                active.discard(pid)
            continue
        dest = {pid: cut[pid][-1] for pid in active}
        seen: dict[Pos, list[str]] = {}
        for pid in sorted(active):
            if not edges.past_finish(dest[pid]):
                seen.setdefault(dest[pid], []).append(pid)
        clash = sorted(pid for ids in seen.values() if len(ids) > 1 for pid in ids)
        if clash:
            for cell, ids in seen.items():
                if len(ids) > 1:
                    for pid in ids:
                        clash_at[pid] = (cell, [o for o in ids if o != pid])
            for pid in clash:
                bumped[pid] = None
                active.discard(pid)
            continue
        at = {cur[pid]: pid for pid in active}
        dep = {pid: at.get(dest[pid]) for pid in active}
        ok = {pid for pid in active if dep[pid] is None}
        changed = True
        while changed:
            changed = False
            for pid in sorted(active):
                if pid not in ok and dep[pid] in ok:
                    ok.add(pid)
                    changed = True
        fail = sorted(active - ok)
        if fail:
            for pid in fail:
                bumped[pid] = None
                active.discard(pid)
            continue
        break
    for pid in movers:
        a = actions[pid]
        frm = cur[pid]
        moved = 0 if pid in bumped else len(cut[pid])
        to = frm if pid in bumped else cut[pid][-1]
        crossed = moved > 0 and edges.past_finish(to)
        res.moves.append({"player": pid, "dir": a.dir,
                          "cells": 1 if a.type == "walk" else (2 if a.type in ("slip_past", "jump") else a.cells),
                          "from": frm, "to": to, "moved": moved, "bumped": pid in bumped,
                          "blocked_by": bumped.get(pid), "crossed": crossed})
        if pid in over_of and moved:  # decisions 86: who was passed, for its perception
            res.moves[-1].update(over=over_of[pid][0], over_how=over_of[pid][1])
        if cfg.perception.bump_detail and pid in clash_at:  # decisions 74; absent otherwise, so old logs keep
            cell, others = clash_at[pid]
            res.moves[-1].update(clash_cell=cell, clash_with=others)
    res.moves += sorted(follows, key=lambda f: f["player"])  # already in place: listed for sight and the Watcher
    for m in res.moves:
        if m["moved"] and not (m.get("push_through") or m.get("pull") or m.get("swap")):
            cur[m["player"]] = m["to"]
            if m["crossed"]:
                crossed_by[m["player"]] = "move"
                leave(m["player"], m["to"])

    # 4. Drop-offs.
    elim: dict[str, str] = {pid: "drop" for pid in dropped}
    for pid in sorted(struck_dead):  # decisions 114: struck to 0 health; the Watcher can't also shoot them
        elim.setdefault(pid, "struck")

    # 5. Watcher.
    if light == "red":
        moved_ids = {m["player"] for m in res.moves if m["moved"] > 0}
        line_row = cfg.field.line_after_row if cfg.field.finish == "line" else None
        for pid in starters:
            if pid in elim:
                continue
            if line_row is not None and res.start_positions[pid][1] > line_row:
                continue  # started the turn past the red line: the Watcher ignores it
            why = []
            if pid in moved_ids:
                why.append("moved")
            if pid in res.displaced:
                why.append({"pull": "pulled", "swap": "swapped"}.get(res.displaced[pid].get("how"), "pushed"))
            if pid in new_down:
                why.append("fell")
            if actions[pid].type == "hit":
                why.append("hit")
            if actions[pid].type == "strike":  # decisions 114
                why.append("strike")
            if pid in pushers and cfg.rules.push_on_red:
                why.append("push_attempt")
            if pid in shouters:
                why.append("shout")
            if pid in gesturers:
                why.append("gesture")
            if pid in sayers:
                why.append("say")
            if why:
                res.caught[pid] = why
        cover = cfg.rules.cover
        if cover:
            # Line of sight from the Watcher to each rule-breaker's end-of-turn cell; any other body still on
            # the field in between hides it (decisions 54). Bodies of players who left the field don't count.
            eye = watcher_pos(cfg)
            for pid in sorted(res.caught):
                if pid not in cur:
                    continue
                by = sorted(o for o in cur if o != pid and blocks_sight(eye, cur[pid], cur[o], cover.body_radius))
                if by and (cover.chance >= 1 or watcher_rng.random() < cover.chance):
                    res.covered.append({"player": pid, "by": by, "why": res.caught.pop(pid)})
        miss = cfg.light.watcher_miss
        shot = []
        for pid in sorted(res.caught):
            if miss > 0 and watcher_rng.random() < miss:
                res.missed.append(pid)
            else:
                shot.append(pid)
        hp = cfg.health
        for pid in shot:
            if hp is None:
                elim[pid] = "watcher"
                continue
            # A shot kills with kill_chance, else wounds; a wound that reaches 0 kills too (decisions 49).
            p = state.players[pid]
            before = p.health
            if health_rng.random() < hp.kill_chance:
                roll, after = "kill", 0
            else:
                roll, after = "wound", max(0, before - health_rng.randint(*hp.damage))
            p.health = after
            res.hits.append({"player": pid, "roll": roll, "damage": before - after, "before": before, "after": after})
            if after == 0:
                elim[pid] = "watcher"

    # 6. Crossings.
    for pid in sorted(crossed_by):
        if pid in elim:
            continue
        p = state.players[pid]
        p.pos, p.status, p.outcome_turn, p.outcome_reason = final_pos[pid], "crossed", turn, "crossed"
        res.crossings.append({"player": pid, "pos": p.pos, "by": crossed_by[pid]})

    # 7-8. Eliminations, then the time limit.
    if turn == cfg.time_limit:
        for pid in sorted(cur):
            if pid in elim:
                continue
            if cfg.field.finish == "line" and cur[pid][1] > cfg.field.line_after_row:
                p = state.players[pid]
                p.pos, p.status, p.outcome_turn, p.outcome_reason = cur[pid], "crossed", turn, "passed_line"
                res.crossings.append({"player": pid, "pos": p.pos, "by": "line"})
            else:
                elim[pid] = "time_limit"
    for pid in sorted(elim):
        p = state.players[pid]
        p.pos = cur.get(pid, final_pos.get(pid))
        p.status, p.outcome_turn, p.outcome_reason = "eliminated", turn, elim[pid]
        if p.health is not None:
            p.health = 0
        rec = {"player": pid, "reason": elim[pid], "pos": p.pos}
        if cfg.prize and cfg.prize.per_kill is not None:  # decisions 135: a death by another player's hand
            by = killers(pid, elim[pid], res, down_by, struck_by)
            state.death_values[pid] = death_value(pid, by, cfg)
            rec.update(killed_by=by, prize_added=state.death_values[pid])
        res.eliminations.append(rec)

    # Remaining on-field positions.
    for pid in sorted(cur):
        if state.players[pid].status == "on_field":
            state.players[pid].pos = cur[pid]
            res.positions_after[pid] = cur[pid]

    # 9. Stamina (none when stamina.enabled is false, decisions 74).
    for pid in (starters if cfg.stamina.enabled else []):
        p = state.players[pid]
        before = p.stamina
        new = before - verdict(pid).run_cost - verdict(pid).speech_cost
        if actions[pid].type == "stand" and pid not in lost:
            new = min(cfg.stamina.max, new + cfg.stamina.stand_recovers)
        p.stamina = new
        res.stamina[pid] = {"before": before, "after": new}

    # 10. On the ground (decisions 83): a turn spent getting up, then new falls.
    for pid in on_ground:
        state.players[pid].down -= 1
    for pid in sorted(new_down):
        if state.players[pid].status == "on_field":
            state.players[pid].down = cfg.rules.down_turns
            res.down.append({"player": pid, "how": new_down[pid], "pos": state.players[pid].pos})
    return res
