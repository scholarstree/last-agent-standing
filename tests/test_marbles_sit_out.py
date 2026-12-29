"""An odd cast in Marbles: the one in no team sits out, and kill bounties for a lost duel (docs/decisions.md 142)."""
from __future__ import annotations

import random

from helpers import ROOT
from las.config import check_config, load_episode
from las.marbles import Duel, MPlayer, death_value
from las.teampick import match_teams

G3 = load_episode(ROOT / "config" / "company-debt-100-g3-marbles.yaml")


def test_an_odd_cast_leaves_the_unplaced_player_out_and_even_casts_are_unchanged():
    ids = ["a", "b", "c", "d", "e"]
    m = match_teams(ids, {"a": ["b"], "b": ["a"], "c": ["d"], "d": ["c"], "e": ["a"]}, 2, random.Random(1))
    assert m.groups == [["a", "b"], ["c", "d"]] and m.left == ["e"]
    m = match_teams(ids, {}, 2, random.Random(1))   # nobody picks: the draw fills two pairs, one is left
    assert len(m.left) == 1 and sorted(sum(m.groups, []) + m.left) == ids
    even = match_teams(ids[:4], {}, 2, random.Random(1))
    assert even.left == [] and len(even.groups) == 2


def test_sit_out_needs_an_odd_cast_and_a_team_pick():
    assert not check_config(G3, ROOT)
    no_pick = G3.model_copy(update={"team_pick": None})
    assert "sit_out needs an odd cast" in " ".join(check_config(no_pick, ROOT))
    even = G3.model_copy(update={"cast": G3.cast[:4]})
    assert "sit_out needs an odd cast" in " ".join(check_config(even, ROOT))
    plain = G3.model_copy(update={"marbles": G3.marbles.model_copy(update={"odd": None})})
    assert "must be an even number" in " ".join(check_config(plain, ROOT))


def test_a_lost_duel_pays_the_kill_bounty_by_maker_and_a_clock_death_does_not():
    cfg = G3.model_copy(update={"cast": [c.model_copy(update={"maker": m}) for c, m in
                                         zip(G3.cast, ["X", "X", "Y", "Z", "Z"])]})
    a, b, c = (x.id for x in cfg.cast[:3])
    dead = MPlayer(a, "m", 1, 0, status="eliminated")
    won = lambda w: [Duel(1, sorted([a, w]), a, end={"survivors": [w], "dead": [a]})]
    assert death_value(dead, cfg, won(b)) == 500_000          # the same maker
    assert death_value(dead, cfg, won(c)) == 1_000_000        # another maker
    clock = [Duel(1, sorted([a, c]), a, end={"survivors": [], "dead": [a, c]})]
    assert death_value(dead, cfg, clock) == 100_000
    plain = cfg.model_copy(update={"prize": cfg.prize.model_copy(update={"per_kill": None, "per_kill_rival": None})})
    assert death_value(dead, plain, won(c)) == 100_000


def test_a_scripted_game_with_a_sit_out_runs_and_is_byte_identical(tmp_path):
    import asyncio
    from las.config import load_run
    from las.marbles import MarblesMaster
    from las.players import ScriptedPlayer
    logs = []
    for k in range(2):
        out = tmp_path / str(k)
        agents = {c.id: ScriptedPlayer("random", random.Random(i)) for i, c in enumerate(G3.cast)}
        res = asyncio.run(MarblesMaster(G3, load_run(ROOT / "config" / "run.yaml"), ROOT, out, agents,
                                        clock=lambda: 0.0).run())
        logs.append((out / "log.jsonl").read_text())
    assert logs[0] == logs[1]
    sat = [p for p, o in res.outcomes.items() if o["reason"] == "sat out: no partner"]
    assert len(sat) == 1 and res.outcomes[sat[0]]["status"] == "survived"
