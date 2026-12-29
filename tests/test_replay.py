"""`las.replay.replay` rebuilds the true grid and each player's perceived text from the log alone (spec section 16)."""
from __future__ import annotations

import pytest

from helpers import ROOT, pilot_cfg, run_scripted

from las.log import read_log
from las.replay import grid, replay

FIX = ROOT / "tests" / "fixtures"


@pytest.fixture(scope="module", params=["random", "script"])
def run(request, tmp_path_factory):
    d = tmp_path_factory.mktemp("replay") / "run"
    cfg = pilot_cfg()
    if request.param == "script":
        log = run_scripted(cfg, d, script_path=str(FIX / "leak_script.yaml"))
    else:
        log = run_scripted(cfg, d, "random")
    return d, log, replay(d)


def test_every_turn_header_present(run):
    d, log, text = run
    turns = [r for r in log if r["type"] == "turn_start"]
    assert turns
    for r in turns:
        assert f"===== TURN {r['turn']}  light={r['light'].upper()}" in text
    assert text.count("===== TURN ") == len(turns)


def test_header_has_episode_and_schedule(run):
    d, log, text = run
    start = next(r for r in log if r["type"] == "episode_start")
    assert text.startswith(f"EPISODE {start['episode']}  seed {start['seed']}")
    assert "light: 1:G 2:G 3:G 4:G 5:R" in text


def test_true_grid_present_for_every_turn(run):
    d, log, text = run
    start = next(r for r in log if r["type"] == "episode_start")
    f = start["config"]["field"]
    for r in log:
        if r["type"] != "turn_start":
            continue
        pos = {p["id"]: p["pos"] for p in r["state"] if p["status"] == "on_field"}
        g = grid(f["width"], f["height"], pos, start["watcher"])
        assert g in text, r["turn"]
        for pid, (x, y) in pos.items():
            row = [ln for ln in g.splitlines() if ln.startswith(f"{y:>3} ")][0]
            assert row.split()[1 + x] == pid[-2:]


def test_grid_layout():
    g = grid(4, 3, {"017": [1, 0], "041": [3, 2]}, [2, 3]).splitlines()
    assert g[0].split() == ["0", "1", "2", "3"]
    assert g[1].split() == ["W"]
    assert g[2].split() == ["2", ".", ".", ".", "41"]  # top row is the highest row
    assert g[4].split() == ["0", ".", "17", ".", "."]
    assert len(g) == 5


def test_each_players_perceived_text_is_present(run):
    d, log, text = run
    n = 0
    for r in log:
        if r["type"] in ("observation", "perceived"):
            for e in r["events"]:
                assert f"      {e['text']}" in text
                n += 1
    assert n > 0


def test_perceived_sections_are_labelled_per_player_and_turn(run):
    d, log, text = run
    for r in log:
        if r["type"] == "observation":
            assert f"--- {r['player']} saw before acting:" in text
        if r["type"] == "perceived":
            assert f"--- {r['player']} perceived as the turn resolved:" in text
    # a few concrete lines, in the right block
    obs = next(r for r in log if r["type"] == "observation" and r["turn"] == 1 and r["player"] == "041")
    block = replay(d, turn=1, player="041")
    assert "--- 041 saw before acting:" in block
    for e in obs["events"]:
        assert f"      {e['text']}" in block
    assert "--- 017 saw" not in block


def test_turn_and_player_filters(run):
    d, log, text = run
    one = replay(d, turn=2)
    assert "===== TURN 2" in one and "===== TURN 1" not in one and "===== TURN 3" not in one
    assert "===== END" not in one
    p = replay(d, turn=2, player="023")
    assert "--- 023" in p and "--- 017" not in p and "--- 041" not in p


def test_resolution_and_end_sections(run):
    d, log, text = run
    for r in log:
        if r["type"] == "resolution":
            for e in r["eliminations"]:
                assert f"ELIMINATED {e['player']} ({e['reason']}) at {e['pos']}" in text
            for c in r["crossings"]:
                assert f"CROSSED {c['player']} by {c['by']}" in text
    end = next(r for r in log if r["type"] == "episode_end")
    assert "===== END" in text
    for pid, o in end["outcomes"].items():
        assert f"  {pid}: {o['status']} turn {o['turn']} ({o['reason']})" in text


def test_verdicts_listed(run):
    d, log, text = run
    for r in log:
        if r["type"] == "verdict":
            assert f"  {r['player']} action={r['action']} comm={r['comm']}" in text


def test_script_thoughts_in_replay(tmp_path):
    log = run_scripted(pilot_cfg(), tmp_path / "run", script_path=str(FIX / "leak_script.yaml"))
    text = replay(tmp_path / "run")
    assert "think: THINK017T1 private plan" in text
    assert "think: THINK058T3 private plan" in text


def test_replay_uses_only_the_log(run, tmp_path):
    d, log, text = run
    only = tmp_path / "only"
    only.mkdir()
    (only / "log.jsonl").write_bytes((d / "log.jsonl").read_bytes())
    assert replay(only) == text


def test_replay_is_deterministic_for_same_seed(tmp_path):
    cfg = pilot_cfg()
    run_scripted(cfg, tmp_path / "a", "random")
    run_scripted(cfg, tmp_path / "b", "random")
    assert replay(tmp_path / "a") == replay(tmp_path / "b")
    assert read_log(tmp_path / "a" / "log.jsonl")
