"""Prize pot announcements (prize config, docs/decisions.md 48)."""
from __future__ import annotations

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode

CFG = load_episode(ROOT / "config" / "archive" / "pilot-05.yaml")


def test_config_passes_and_matches_pilot04_otherwise():
    assert check_config(CFG, ROOT) == []
    p4 = load_episode(ROOT / "config" / "archive" / "pilot-04.yaml")
    assert CFG.seed == p4.seed and CFG.prize.start == 100000
    assert CFG.model_dump(exclude={"episode", "prize"}) == p4.model_dump(exclude={"episode", "prize"})


def test_pot_announced_at_start_and_grows_per_elimination(tmp_path):
    log = run_scripted(CFG, tmp_path / "run", "forward")  # walkers get shot on the first red
    t1 = next(r for r in log if r["type"] == "observation" and r["turn"] == 1)
    assert 'The prize stands at $100,000."' in t1["prompt"]
    dead = 0
    for r in (r for r in log if r["type"] == "resolution"):
        prize = [a for a in r["announcements"] if a["kind"] == "prize"]
        dead += len(r["eliminations"])
        if r["eliminations"]:
            assert [a["text"] for a in prize] == [f"The prize is now ${100000 + 100000 * dead:,}."]
            kinds = [a["kind"] for a in r["announcements"]]
            assert kinds.index("prize") > max(i for i, k in enumerate(kinds) if k == "elimination")
        else:
            assert prize == []


def test_no_prize_without_config(tmp_path):
    log = run_scripted(load_episode(ROOT / "config" / "archive" / "pilot-04.yaml"), tmp_path / "run", "forward")
    assert not any("prize is" in r["prompt"] or "prize stands" in r["prompt"]
                   for r in log if r["type"] == "observation")


def test_winner_takes_all_is_told_in_the_system_prompt(tmp_path):
    cfg = load_episode(ROOT / "config" / "archive" / "pilot-07.yaml")
    assert check_config(cfg, ROOT) == [] and cfg.prize.rule == "winner_takes_all"
    cfg = cfg.model_copy(update={"health": cfg.health.model_copy(update={"roster_file": None})})
    run_scripted(cfg, tmp_path / "run", "stand")
    system = (tmp_path / "run" / "players" / "017" / "system.txt").read_text()
    assert ('where the prize awaits. Those who do not will not continue. '
            'There will be only one winner. The winner takes all."') in system


def test_no_prize_rule_by_default(tmp_path):
    run_scripted(CFG, tmp_path / "run", "stand")
    assert "winner takes all" not in (tmp_path / "run" / "players" / "017" / "system.txt").read_text()


def test_shared_rule_is_told_and_the_pot_is_divided_among_those_who_pass(tmp_path):
    cfg = load_episode(ROOT / "config" / "archive" / "pilot-11.yaml")
    assert check_config(cfg, ROOT) == [] and cfg.prize.rule == "shared"
    cfg = cfg.model_copy(update={"health": cfg.health.model_copy(update={"roster_file": None})})
    log = run_scripted(cfg, tmp_path / "run", "oracle")
    system = (tmp_path / "run" / "players" / "017" / "system.txt").read_text()
    assert "The prize will be divided equally among the players who pass." in system
    assert "winner takes all" not in system.lower()
    end = next(r for r in log if r["type"] == "episode_end")
    passed = [k for k, o in end["outcomes"].items() if o["status"] == "crossed"]
    dead = sum(o["status"] == "eliminated" for o in end["outcomes"].values())
    pot = 100000 + 100000 * dead
    assert end["prize"] == {"pot": pot, "rule": "shared", "share": pot // len(passed) if passed else None}
    for k, o in end["outcomes"].items():
        assert o["prize"] == (pot // len(passed) if k in passed else 0)
    last = [r for r in log if r["type"] == "resolution"][-1]
    shares = [a for a in last["announcements"] if a["kind"] == "prize_share"]
    assert (shares[0]["amount"] == pot // len(passed)) if passed else shares == []


def test_pilot12_goal_section_and_no_impairments(tmp_path):
    cfg = load_episode(ROOT / "config" / "archive" / "pilot-12.yaml")
    assert check_config(cfg, ROOT) == [] and {c.profile for c in cfg.cast} == {"full"}
    cfg = cfg.model_copy(update={"health": cfg.health.model_copy(update={"roster_file": None})})
    run_scripted(cfg, tmp_path / "run", "stand")
    for pid in ("009", "041", "055", "081"):
        system = (tmp_path / "run" / "players" / pid / "system.txt").read_text()
        assert "\n\nYOUR GOAL\nYou are here to win the money you need. You can only win it if you survive.\n\nYOUR CONDITION\n" in system
        assert "You can see, hear, speak, and feel touch." in system
        persona = system[:system.index("YOUR GOAL")].lower()
        assert not any(w in persona for w in ("deaf", "sight", "hearing", "blind"))


def test_no_goal_section_by_default(tmp_path):
    run_scripted(CFG, tmp_path / "run", "stand")
    assert "YOUR GOAL" not in (tmp_path / "run" / "players" / "017" / "system.txt").read_text()


def test_pilot15_states_cast_size_and_sight_range(tmp_path):
    cfg = load_episode(ROOT / "config" / "archive" / "pilot-15.yaml")
    assert check_config(cfg, ROOT) == [] and cfg.prompt.tell_cast_and_sight
    cfg = cfg.model_copy(update={"health": cfg.health.model_copy(update={"roster_file": None})})
    run_scripted(cfg, tmp_path / "run", "stand")
    system = (tmp_path / "run" / "players" / "017" / "system.txt").read_text()
    assert "and the turn number.\nYou can only see what is within 2 cells of you.\n" in system
    assert "N means increasing row number.\nThere are 16 players in this game, including you.\n" in system
    base = load_episode(ROOT / "config" / "archive" / "pilot-01.yaml")
    run_scripted(base, tmp_path / "base", "stand")
    assert "There are" not in (tmp_path / "base" / "players" / "017" / "system.txt").read_text()
