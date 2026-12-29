"""Loud deaths: a siren, the death, the prize rising and each survivor's share (docs/decisions.md 76)."""
from __future__ import annotations

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode

CFG = load_episode(ROOT / "config" / "archive" / "pilot-29.yaml")


def _run(tmp_path, cfg=CFG):
    cfg = cfg.model_copy(update={"health": cfg.health.model_copy(update={"roster_file": None})})
    return run_scripted(cfg, tmp_path / "run", "random")


def test_announced_only_on_turns_with_a_death(tmp_path):
    assert check_config(CFG, ROOT) == []
    log = _run(tmp_path)
    deaths = {r["turn"] for r in log if r["type"] == "resolution" and r["eliminations"]}
    assert deaths, "the scripted random run should lose someone"
    per = [r for r in log if r["type"] == "perceived"]
    loud = [(r["turn"], e) for r in per for e in r["events"] if e.get("announce") in ("siren", "share_now")]
    assert loud and all(t in deaths for t, _ in loud)
    assert any(e["text"] == "A siren blares across the field." for _, e in loud)
    assert all("players are still alive. If all of you pass, each of you receives $" in e["text"]
               for _, e in loud if e["announce"] == "share_now")
    assert any("IS DEAD." in e["text"] for r in per for e in r["events"])


def test_share_is_pot_over_everyone_not_dead(tmp_path):
    log = _run(tmp_path)
    end = next(r for r in log if r["type"] == "episode_end")
    first = next(r for r in log if r["type"] == "resolution" and r["eliminations"])
    dead = sum(1 for r in log if r["type"] == "resolution" and r["turn"] <= first["turn"] for _ in r["eliminations"])
    left = len(end["outcomes"]) - dead
    pot = CFG.prize.start + CFG.prize.per_elimination * dead
    want = f"{left} players are still alive. If all of you pass, each of you receives ${pot // left:,}."
    assert any(want in r["prompt"] for r in log if r["type"] == "observation" and r["turn"] == first["turn"] + 1)


def test_needs_shared_prize():
    bad = CFG.model_copy(update={"prize": CFG.prize.model_copy(update={"rule": "winner_takes_all"})})
    assert any("share_on_death" in e for e in check_config(bad, ROOT))


def test_pilot_30_goal_has_no_survival_line():
    from las.content import load_content
    cfg = load_episode(ROOT / "config" / "archive" / "pilot-30.yaml")
    assert check_config(cfg, ROOT) == []
    assert load_content(cfg, ROOT).goal == "You are here to win the money you need."
