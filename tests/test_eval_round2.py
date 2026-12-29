"""Second independent evaluation round: decisions 33, 39, 40, 41, plus a fuzz with log invariants."""
from __future__ import annotations

import random
import re
from pathlib import Path

import pytest
import yaml

from helpers import ROOT, pilot_cfg, run_scripted
from las.config import Edges
from las.content import load_content
from las.game import _final_pos
from las.light import Cue
from las.model import Action, Comm, GameState, Player, Verdict
from las.perception import ObservationFilter
from las.resolve import resolve_turn

CFG = pilot_cfg()
STAND = {"think": "", "action": {"type": "stand"}, "comm": {"type": "none"}}


# ---------- helpers ----------

class World:
    """Resolve one turn with hand-made actions and filter it, the way GameMaster.turn does."""

    def __init__(self, players: dict[str, tuple[str, tuple[int, int]]], cfg=None, light="green"):
        self.cfg = cfg or CFG
        self.content = load_content(self.cfg, ROOT)
        self.light = light
        self.players = {pid: Player(pid, prof, "m", "p", pos, 4) for pid, (prof, pos) in players.items()}
        self.state = GameState(self.cfg.field.width, self.cfg.field.height, self.players)
        n = self.cfg.time_limit
        self.filter = ObservationFilter(self.cfg, self.content, [light] * n, [Cue(False, False)] * n,
                                        list(range(len(self.content.falls))))
        for pid in self.players:
            self.filter.tags.setdefault(pid, {})

    def play(self, actions: dict[str, Action], comms: dict[str, Comm] | None = None, turn=1):
        comms = comms or {}
        active = self.state.on_field()
        verdicts = {p.id: Verdict(p.id, actions.get(p.id, Action("stand")), comms.get(p.id, Comm("none")))
                    for p in active}
        start = {p.id: p.pos for p in active}
        res = resolve_turn(self.state, verdicts, self.light, turn, self.cfg, random.Random(0))
        w, h = self.cfg.field.width, self.cfg.field.height
        end = {p.id: _final_pos(p.id, res, start, w, h) for p in active}
        post = self.filter.post_events(turn, active, start, end, verdicts, res, [])
        return res, end, {pid: [e["text"] for e in evs] for pid, evs in post.items()}, post


def push(target, d):
    return Action("push", dir=d, target=target, target_id=target)


def walk(d):
    return Action("walk", dir=d)


def _script(tmp_path: Path, script: dict) -> str:
    p = tmp_path / "script.yaml"
    p.write_text(yaml.safe_dump(script), encoding="utf-8")
    return str(p)


# ---------- decision 33: rippled bystanders are seen as "moved" ----------

def test_rippled_bystander_seen_as_moved_and_target_as_pushed():
    w = World({"017": ("full", (1, 5)), "023": ("full", (2, 5)), "041": ("full", (3, 5)),
               "058": ("full", (3, 7))})
    _, _, txt, _ = w.play({"017": push("023", "E")})
    seen = txt["058"]
    assert "017 pushed 023 to the E." in seen
    assert "041 moved from (3,5) to (4,5)." in seen
    assert not any(t.startswith("023 moved") for t in seen)


def test_rippled_bystander_out_of_sight_not_seen():
    w = World({"017": ("full", (1, 5)), "023": ("full", (2, 5)), "041": ("full", (3, 5)),
               "058": ("full", (7, 9))})
    _, _, txt, _ = w.play({"017": push("023", "E")})
    assert not any("moved" in t for t in txt["058"])


def test_rippled_bystander_not_seen_by_blind():
    w = World({"017": ("full", (1, 5)), "023": ("full", (2, 5)), "041": ("full", (3, 5)),
               "058": ("blind", (4, 6))})
    _, _, txt, _ = w.play({"017": push("023", "E")})
    assert not any("moved" in t or "pushed" in t for t in txt["058"])


def test_target_of_cancelled_push_rippled_by_another_chain_is_seen_moving():
    """040 pushes 030, but 040 is itself targeted (by 050), so 040's push is cancelled. 030 is then
    rippled by 010's push on 020. Nobody's push on 030 is shown, so its move must be shown as "moved"
    (decision 33); otherwise a sighted observer sees 030 jump cells with no explanation."""
    w = World({"010": ("full", (1, 5)), "020": ("full", (2, 5)), "030": ("full", (3, 5)),
               "040": ("full", (3, 6)), "050": ("full", (3, 7)), "060": ("full", (5, 5))})
    res, _, txt, _ = w.play({"010": push("020", "E"), "040": push("030", "S"), "050": push("040", "N")})
    assert next(p for p in res.pushes if p["pusher"] == "040")["status"] == "cancelled"
    assert res.displaced["030"]["to"] == (4, 5)
    assert "030 moved from (3,5) to (4,5)." in txt["060"]


def test_target_of_conflicted_push_rippled_by_another_chain_is_seen_moving():
    """020 is pushed E by 010 and W by 030 (conflict, no move), then rippled by 040's push on 050.
    Its move is not covered by any "pushed" sighting, so it must be seen as "moved" (decision 33)."""
    w = World({"010": ("full", (2, 5)), "020": ("full", (3, 5)), "030": ("full", (4, 5)),
               "040": ("full", (3, 7)), "050": ("full", (3, 6)), "060": ("full", (5, 7))})
    # 040 pushes 050 S: chain [050, 020] -> 050 to (3,5), 020 to (3,4).
    res, _, txt, _ = w.play({"010": push("020", "E"), "030": push("020", "W"), "040": push("050", "S")})
    assert res.displaced.get("020", {}).get("to") == (3, 4)
    assert "040 pushed 050 to the S." in txt["060"]
    assert "020 moved from (3,5) to (3,4)." in txt["060"]


# ---------- decision 39: gestures are sight events, first within sight ----------

def test_gesture_is_sight_category_ordered_first_within_sight():
    w = World({"017": ("full", (3, 3)), "023": ("full", (4, 3)), "041": ("full", (2, 3))})
    _, _, txt, post = w.play({"023": walk("N")},
                             {"017": Comm("gesture", kind="nod"), "041": Comm("say", text="hello")})
    assert ("sight", "gesture") in [(e["cat"], e["kind"]) for e in post["023"]]
    ev = post["041"]  # sees 017's gesture and 023's walk
    kinds = [e["kind"] for e in ev]
    assert kinds.index("gesture") < kinds.index("moved")
    assert [e["cat"] for e in ev if e["kind"] == "gesture"] == ["sight"]
    # speech before sight
    ev = post["023"]
    kinds = [e["kind"] for e in ev]
    assert kinds.index("say") < kinds.index("gesture")


def test_gesture_after_speech_and_before_touch_and_sound():
    # 041 walks into 017 (stationary) -> 017 is bumped into (touch). 023 gestures. 058 says.
    w = World({"017": ("full", (3, 3)), "023": ("full", (4, 4)), "041": ("full", (3, 2)),
               "058": ("full", (2, 4))})
    _, _, _, post = w.play({"041": walk("N")},
                           {"023": Comm("gesture", kind="shrug"), "058": Comm("say", text="hi")})
    order = [e["kind"] for e in post["017"]]
    assert order.index("say") < order.index("gesture") < order.index("bumped_into")


def test_gesture_never_reaches_blind_even_adjacent():
    w = World({"017": ("blind", (3, 3)), "023": ("full", (4, 3))})
    _, _, _, post = w.play({}, {"023": Comm("gesture", kind="wave_arms")})
    assert not any(e["kind"] == "gesture" for e in post["017"])


# ---------- decision 40: a player that left the field perceives from its last on-field cell ----------

H = CFG.field.height  # 10


@pytest.mark.parametrize("start,action,last", [
    ((3, 9), walk("N"), (3, 9)),
    ((3, 8), Action("run", dir="N", cells=3), (3, 9)),
    ((3, 7), Action("run", dir="N", cells=3), (3, 9)),
    ((2, 9), walk("NE"), (2, 9)),
    ((2, 8), Action("run", dir="NW", cells=3), (1, 9)),
])
def test_final_pos_of_mover_that_crossed(start, action, last):
    w = World({"017": ("full", start)})
    res, end, _, _ = w.play({"017": action})
    assert res.crossings and res.crossings[0]["player"] == "017"
    assert end["017"] == last


def test_final_pos_of_pushed_crosser_one_cell():
    w = World({"017": ("full", (3, 8)), "023": ("full", (3, 9))})
    res, end, _, _ = w.play({"017": push("023", "N")})
    assert [c["player"] for c in res.crossings] == ["023"]
    assert end["023"] == (3, 9)


def test_final_pos_of_two_cell_push_crosser():
    w = World({"017": ("full", (3, 7)), "023": ("full", (4, 7)), "041": ("full", (3, 8))})
    res, end, _, _ = w.play({"017": push("041", "N"), "023": push("041", "N")})
    assert [c["player"] for c in res.crossings] == ["041"]
    assert end["041"] == (3, 9)


def test_final_pos_of_rippled_crosser():
    w = World({"017": ("full", (3, 7)), "023": ("full", (3, 8)), "041": ("full", (3, 9))})
    res, end, _, _ = w.play({"017": push("023", "N")})
    assert [c["player"] for c in res.crossings] == ["041"]
    assert end["041"] == (3, 9) and end["023"] == (3, 9)


def test_final_pos_of_red_crosser_eliminated_past_the_line():
    w = World({"017": ("full", (2, 9)), "023": ("full", (6, 2))}, light="red")
    res, end, txt, _ = w.play({"017": walk("N")})
    assert [e["player"] for e in res.eliminations] == ["017"]
    assert end["017"] == (2, 9)


def test_final_pos_of_dropped_player():
    cfg = CFG.model_copy(update={"field": CFG.field.model_copy(
        update={"edges": Edges(left="drop", right="wall", back="wall")})})
    w = World({"017": ("full", (1, 3)), "023": ("full", (0, 3))}, cfg=cfg)
    res, end, _, _ = w.play({"017": push("023", "W")})
    assert [(e["player"], e["reason"]) for e in res.eliminations] == [("023", "drop")]
    assert end["023"] == (0, 3)


def test_crosser_perceives_sights_from_last_on_field_cell():
    """From (3,9) the move (5,7)->(5,6) is within sight range 2; from (3,10) it would not be."""
    w = World({"017": ("full", (3, 9)), "023": ("full", (5, 7))})
    _, end, txt, _ = w.play({"017": walk("N"), "023": walk("S")})
    assert end["017"] == (3, 9)
    assert "023 moved from (5,7) to (5,6)." in txt["017"]


def test_crosser_at_watcher_column_hears_gunshot_from_N(tmp_path):
    """Watcher is at (4,10); a red crosser at column 4 hears the other player's gunshot from its last
    cell (4,9), i.e. from the N."""
    w = World({"017": ("full", (4, 9)), "023": ("full", (0, 0))}, light="red")
    res, end, txt, _ = w.play({"017": walk("N"), "023": walk("N")})
    assert end["017"] == (4, 9)
    assert txt["017"].count("A gunshot, from the N.") == 1


# ---------- decision 41: reply-level rejection renders as "You stood still." ----------

@pytest.mark.parametrize("bad", [
    {"think": "plan A", "action": {"type": "walk", "dir": "N"}, "comm": {"type": "dance"}},
    {"think": "plan B", "action": {"type": "run", "dir": "N", "cells": "two"}, "comm": {"type": "none"}},
    {"think": 7, "action": {"type": "walk", "dir": "N"}, "comm": {"type": "say", "text": "hi"}},
    {"action": {"type": "walk", "dir": "N"}, "comm": {"type": "shout", "text": "hey"}},
    {"think": "plan C", "action": {"type": "walk", "dir": "UP"}, "comm": {"type": "none"}},
    "invalid",
])
def test_reply_level_rejection_self_line_is_stood_still(tmp_path, bad):
    script = {"default": STAND, "turns": {1: {"041": bad, "017": bad}}}
    log = run_scripted(pilot_cfg(), tmp_path / "run", script_path=_script(tmp_path, script))
    for pid in ("041", "017"):
        v = next(r for r in log if r["type"] == "verdict" and r["turn"] == 1 and r["player"] == pid)
        assert v["rejections"] and all(r["level"] == "reply" for r in v["rejections"])
        obs = next(r for r in log if r["type"] == "observation" and r["turn"] == 2 and r["player"] == pid)
        block = obs["prompt"].split("Turn 1\n", 1)[1].split("\nNOW", 1)[0]
        assert "- You stood still.\n" in block
        assert "plan" not in block and "You walked" not in block and "You ran" not in block
        assert "You said" not in block and "You shouted" not in block and "You thought" not in block


def test_action_level_rejection_still_renders_submission(tmp_path):
    """Contrast (decision 23): an action-level rejection shows what was submitted."""
    bad = {"think": "go fast", "action": {"type": "run", "dir": "N", "cells": 9}, "comm": {"type": "none"}}
    script = {"default": STAND, "turns": {1: {"041": bad}}}
    log = run_scripted(pilot_cfg(), tmp_path / "run", script_path=_script(tmp_path, script))
    obs = next(r for r in log if r["type"] == "observation" and r["turn"] == 2 and r["player"] == "041")
    assert 'You ran 9 cells N. You thought: "go fast"' in obs["prompt"]


# ---------- fuzz with invariants ----------

def _fuzz_cfg(seed: int, variant: bool):
    cfg = pilot_cfg().model_copy(update={"seed": seed})
    if variant:
        cfg = cfg.model_copy(update={
            "light": cfg.light.model_copy(update={"cue_accuracy": 0.5, "false_alarm": 0.3, "red_length": 2}),
            "rules": cfg.rules.model_copy(update={"max_push_cells": 2}),
        })
    return cfg


ANNOUNCE_OR_SPEECH = re.compile(r'^- (Loudspeaker|Screen): |^- Voice [A-Z]+ ')
SELF_LINE = re.compile(r"^- You (stood|walked|ran|pushed)")


def check_invariants(log: list[dict], cfg) -> None:
    ids = {c.id for c in cfg.cast}
    blind = {c.id for c in cfg.cast if c.profile == "blind"}
    smax = cfg.stamina.max
    status = {pid: "on_field" for pid in ids}
    gone: dict[str, int] = {}
    turn_ends = [r for r in log if r["type"] == "turn_end"]
    for r in log:
        if r["type"] in ("turn_end", "turn_start"):
            cells = [tuple(p["pos"]) for p in r["state"] if p["status"] == "on_field"]
            assert len(cells) == len(set(cells)), (r["turn"], cells)
            for p in r["state"]:
                assert 0 <= p["stamina"] <= smax, p
                prev, now = status[p["id"]], p["status"]
                assert prev == now or prev == "on_field", (p["id"], prev, now)
                if prev == "on_field" and now != "on_field":
                    gone[p["id"]] = r["turn"]
                status[p["id"]] = now
                if now == "on_field":
                    x, y = p["pos"]
                    assert 0 <= x < cfg.field.width and 0 <= y < cfg.field.height
        if r["type"] in ("observation", "verdict", "call", "perceived"):
            pid = r["player"]
            # gone is set at turn_end of the turn it left, after that turn's own records
            assert pid not in gone, r
        if r["type"] == "observation" and r["player"] in blind:
            others = ids - {r["player"]}
            for line in r["prompt"].splitlines():
                if ANNOUNCE_OR_SPEECH.search(line) or SELF_LINE.search(line):
                    continue
                for o in others:
                    assert o not in line, (r["player"], r["turn"], line)
    assert turn_ends, "no turns played"
    end = next(r for r in log if r["type"] == "episode_end")
    for pid, o in end["outcomes"].items():
        assert o["status"] == status[pid]


FUZZ_SEEDS = range(1000, 1310)


@pytest.mark.parametrize("kind", ["random", "oracle", "forward"])
@pytest.mark.parametrize("variant", [False, True])
def test_fuzz_invariants(tmp_path, kind, variant):
    for seed in FUZZ_SEEDS:
        cfg = _fuzz_cfg(seed, variant)
        out = tmp_path / f"{kind}-{variant}-{seed}"
        log = run_scripted(cfg, out, kind=kind)
        check_invariants(log, cfg)


# ---------- aggressive fuzz: a crowded field with players that push, run and cross ----------

class SwarmPlayer:
    """Test-only agent that reads the true state: pushes adjacent players, runs N, talks and gestures,
    and sometimes sends a broken reply. Exercises ripples, 2-cell pushes, crossings and drops."""
    kind = "scripted"
    model = "scripted"
    name = "swarm"

    def __init__(self, rng: random.Random):
        self.r = rng

    async def decide(self, ctx):
        from las.geometry import DIR_NAMES, DIRS
        from las.model import Reply
        r, me = self.r, ctx.player
        adj = []
        for d in DIR_NAMES:
            dx, dy = DIRS[d]
            occ = ctx.state.occupant((me.pos[0] + dx, me.pos[1] + dy))
            if occ is not None:
                adj.append((d, occ.id))
        roll = r.random()
        if roll < 0.03:
            return Reply(raw=None, error="timeout"), None
        if ctx.light == "red" and r.random() < 0.85:  # mostly freezes on red so the field reaches the finish
            return Reply(raw={"think": "", "action": {"type": "stand"}, "comm": {"type": "none"}}), None
        if adj and roll < 0.6:
            d, tid = r.choice(adj)
            tgt = r.choice([d, tid])
            pd = r.choice(["N", "N", "NE", "NW", "E", "W", "S", d])
            action = {"type": "push", "dir": pd, "target": tgt}
        else:
            t = r.choice(["walk", "run", "run", "stand"])
            action = {"type": t}
            if t != "stand":
                action["dir"] = r.choice(["N", "N", "N", "NE", "NW", "E", "W", "S", "SE", "SW"])
            if t == "run":
                action["cells"] = r.randint(2, 3)
        c = r.choice(["none", "say", "shout", "gesture", "gesture", "whisper"])
        comm = {"type": c}
        if c in ("say", "shout", "whisper"):
            comm["text"] = "move now"
        if c == "whisper":
            comm["to"] = r.choice(adj)[0] if adj else "N"
        if c == "gesture":
            comm["kind"] = r.choice(["point", "point_at", "nod", "beckon", "palm"])
            if comm["kind"] == "point":
                comm["dir"] = "N"
            elif adj:
                comm["target"] = r.choice(adj)[0]
        return Reply(raw={"think": "swarm", "action": action, "comm": comm}), None


def _run_swarm(cfg, out: Path):
    import asyncio
    from las.config import load_run
    from las.game import GameMaster
    from las.log import read_log
    rng = random.Random(cfg.seed)
    agents = {c.id: SwarmPlayer(random.Random(rng.getrandbits(64))) for c in sorted(cfg.cast, key=lambda c: c.id)}
    gm = GameMaster(cfg, load_run(ROOT / "config" / "run.yaml"), ROOT, out, agents)
    asyncio.run(gm.run())
    return read_log(out / "log.jsonl")


@pytest.mark.parametrize("variant", ["pilot", "noisy", "drops"])
def test_fuzz_swarm_invariants(tmp_path, variant):
    for seed in range(2000, 2310):
        cfg = _fuzz_cfg(seed, variant != "pilot")
        f = {"start_min_gap": 0, "start_zone_rows": 3}
        if variant == "drops":
            f["edges"] = Edges(left="drop", right="drop", back="drop")
        cfg = cfg.model_copy(update={"field": cfg.field.model_copy(update=f)})
        log = _run_swarm(cfg, tmp_path / f"{variant}-{seed}")
        check_invariants(log, cfg)


# ---------- regression: departed observer shares its last cell with an eliminated player ----------

def test_blind_crosser_followed_into_its_cell_on_red_does_not_crash():
    """Decision 40 puts the red crosser 041 at (3,9); 017 walks into (3,9) and is eliminated there.
    The thud direction from (3,9) to (3,9) used to raise ValueError and kill the game."""
    w = World({"041": ("blind", (3, 9)), "017": ("full", (3, 8))}, light="red")
    res, end, txt, _ = w.play({"041": walk("N"), "017": walk("N")})
    assert sorted(e["player"] for e in res.eliminations) == ["017", "041"]
    assert end["041"] == (3, 9)
    assert not any("thud" in t for t in txt["041"])


def test_blind_crosser_followed_on_last_turn_does_not_crash():
    """Last turn: 041 crosses from (3,9), 023 follows into (3,9) and is eliminated by the time limit."""
    w = World({"041": ("blind", (3, 9)), "023": ("full", (3, 8))})
    res, _, txt, _ = w.play({"041": walk("N"), "023": walk("N")}, turn=CFG.time_limit)
    assert [c["player"] for c in res.crossings] == ["041"]
    assert [(e["player"], e["reason"]) for e in res.eliminations] == [("023", "time_limit")]
    assert "A gunshot, from the NE." in txt["041"]


# ---------- change 1 (decision 34): a targeted player loses its action but is not caught for it ----------

def test_targeted_stander_not_moved_is_not_caught_and_does_not_recover():
    w = World({"017": ("full", (6, 3)), "023": ("full", (7, 3))}, light="red")
    w.players["023"].stamina = 2
    res, _, _, _ = w.play({"017": push("023", "E")})  # into the wall: blocked
    assert res.caught == {"017": ["push_attempt"]}
    assert res.stamina["023"] == {"before": 2, "after": 2}


def test_targeted_walker_not_moved_is_not_caught_on_red():
    w = World({"017": ("full", (2, 3)), "023": ("full", (3, 3)), "041": ("full", (4, 3))}, light="red")
    res, _, _, _ = w.play({"017": push("023", "E"), "041": push("023", "W"), "023": walk("N")})
    assert "023" not in res.caught
    assert w.players["023"].pos == (3, 3)
    assert not res.moves


def test_targeted_runner_still_pays_run_cost():
    w = World({"017": ("full", (6, 3)), "023": ("full", (7, 3))})
    st = w.state
    verdicts = {"017": Verdict("017", push("023", "E"), Comm("none")),
                "023": Verdict("023", Action("run", dir="N", cells=3), Comm("none"), run_cost=2)}
    res = resolve_turn(st, verdicts, "green", 1, CFG, random.Random(0))
    assert w.players["023"].pos == (7, 3)
    assert res.stamina["023"] == {"before": 4, "after": 2}
