"""Liar's Marbles, the third game (docs/decisions.md 132)."""
from __future__ import annotations

import asyncio
import random
import re

import yaml
from helpers import ROOT

from las.config import check_config, load_episode, load_run
from las.log import read_log
from las.marbles import (Duel, MarblesMaster, MPlayer, MVerdict, action_lines, check_reply, color_hands, make_pairs,
                         now_lines, resolve_action, round_lines, scripted_reply)
from las.players import ScriptedPlayer
from las.rng import STREAMS, make_rngs

CFG = load_episode(ROOT / "config" / "marbles-v1-18.yaml")
W = yaml.safe_load((ROOT / "content" / "marbles-1.yaml").read_text())


def _cfg(**upd):
    return CFG.model_copy(update={"marbles": CFG.marbles.model_copy(update=upd)})


def _duel(a=5, b=5, hands=None, claims=(), opener="a", actions=0):
    """A duel between a and b with these marble counts, hands and claims so far."""
    ps = {"a": MPlayer("a", "m", 1, a), "b": MPlayer("b", "m", 1, b)}
    d = Duel(1, ["a", "b"], opener, round=1, actions=actions)
    d.hands = hands or {"a": ["red"] * a, "b": ["blue"] * b}
    d.claims = [dict(c) for c in claims]
    d.actor = opener if len(claims) % 2 == 0 else ("b" if opener == "a" else "a")
    return d, ps


def _claim(pid, k, c):
    return MVerdict(pid, action="claim", count=k, color=c)


def _game(out, kind="random", cfg=CFG, script=None):
    srng = make_rngs(cfg.seed)["scripted"]
    agents = {c.id: ScriptedPlayer(kind, random.Random(srng.getrandbits(64)), script)
              for c in sorted(cfg.cast, key=lambda c: c.id)}
    gm = MarblesMaster(cfg, load_run(ROOT / "config" / "run.yaml"), ROOT, out, agents, clock=lambda: 0.0)
    asyncio.run(gm.run())
    return gm, read_log(out / "log.jsonl")


def test_the_config_checks_and_rejects_bad_games():
    assert check_config(CFG, ROOT) == []
    assert any("even number" in e for e in check_config(CFG.model_copy(update={"cast": CFG.cast[:17]}), ROOT))
    assert any("too short" in e for e in check_config(_cfg(turn_limit=9), ROOT))
    assert check_config(_cfg(turn_limit=10), ROOT) == []
    assert any("distinct colours" in e for e in check_config(_cfg(colors=["red", "red"]), ROOT))
    assert any("color_weights" in e for e in check_config(_cfg(color_weights=[1.0]), ROOT))


def test_new_streams_are_appended_so_old_seeds_keep_their_meaning():
    k = STREAMS.index("marbles_pairs")
    assert STREAMS[k:k + 3] == ("marbles_pairs", "marbles_colors", "marbles_opener")
    assert STREAMS.index("bridge_knock") == k - 1
    assert STREAMS[k + 3:] == ("team_pick",)  # decisions 134, appended after


def test_pairing_is_seeded_covers_the_cast_and_draws_an_opener():
    p1 = make_pairs(CFG, make_rngs(CFG.seed))
    p2 = make_pairs(CFG, make_rngs(CFG.seed))
    assert [d.to_dict() for d in p1] == [d.to_dict() for d in p2]
    assert len(p1) == 9 and all(len(d.members) == 2 and d.opener in d.members for d in p1)
    assert sorted(m for d in p1 for m in d.members) == sorted(c.id for c in CFG.cast)
    assert [d.to_dict() for d in make_pairs(CFG, make_rngs(CFG.seed + 1))] != [d.to_dict() for d in p1]


def test_every_round_recolours_every_marble_of_both_hands():
    d, ps = _duel(a=4, b=6, hands={"a": [], "b": []})
    d.round = 0
    rng = random.Random(1)
    color_hands(d, ps, CFG, rng)
    first = {k: list(v) for k, v in d.hands.items()}
    assert d.round == 1 and len(first["a"]) == 4 and len(first["b"]) == 6
    assert all(c in CFG.marbles.colors for h in first.values() for c in h)
    seen = [first]
    for _ in range(5):
        color_hands(d, ps, CFG, rng)
        seen.append({k: list(v) for k, v in d.hands.items()})
    assert d.round == 6 and len({str(x) for x in seen}) > 1
    # weights are obeyed: an all-but-certain colour
    heavy = _cfg(color_weights=[1000.0, 0.001])
    color_hands(d, ps, heavy, random.Random(2))
    assert d.hands["a"] == ["red"] * 4


def test_a_claim_must_rise_fit_the_table_and_name_a_known_colour():
    d, ps = _duel(claims=[{"player": "a", "count": 4, "color": "red"}])
    ok = check_reply({"feel": "x", "action": {"type": "claim", "count": 5, "color": "blue"},
                      "comm": {"type": "none"}}, ps["b"], d, ps, CFG)
    assert (ok.action, ok.count, ok.color, ok.rejections, ok.fallback) == ("claim", 5, "blue", [], False)
    for bad in ({"type": "claim", "count": 4, "color": "red"}, {"type": "claim", "count": 11, "color": "red"},
                {"type": "claim", "count": 5, "color": "green"}, {"type": "claim", "count": "many", "color": "red"}):
        v = check_reply({"action": bad, "comm": {"type": "none"}}, ps["b"], d, ps, CFG)
        assert v.fallback and v.rejections and v.count == 5, bad


def test_the_first_action_of_a_round_must_be_a_claim():
    d, ps = _duel(hands={"a": ["red", "blue", "blue", "red", "blue"], "b": ["red"] * 5})
    v = check_reply({"action": {"type": "liar"}, "comm": {"type": "none"}}, ps["a"], d, ps, CFG)
    assert v.fallback and "first action" in v.rejections[0]
    assert (v.action, v.count, v.color) == ("claim", 1, "blue")   # smallest claim, the colour it holds most of


def test_invalid_replies_fall_back_to_the_smallest_claim_or_liar_and_bad_speech_is_silence():
    d, ps = _duel(hands={"a": ["red"] * 2 + ["blue"] * 3, "b": ["red"] * 5},
                  claims=[{"player": "b", "count": 3, "color": "red"}])
    v = check_reply(None, ps["a"], d, ps, CFG)
    assert v.fallback and (v.action, v.count, v.color) == ("claim", 4, "blue")
    tie = _duel(hands={"a": ["blue", "red"], "b": ["red"]}, a=2, b=1)
    v = check_reply("nonsense", tie[1]["a"], *tie, CFG)
    assert v.color == "red"                                        # a tie: the first colour in config order
    full, ps2 = _duel(claims=[{"player": "b", "count": 10, "color": "red"}])
    v = check_reply({"action": {"type": "claim"}}, ps2["a"], full, ps2, CFG)
    assert v.fallback and v.action == "liar"                       # no higher claim exists
    v = check_reply({"action": {"type": "liar"}, "comm": {"type": "shout", "text": "x"}}, ps["a"], d, ps, CFG)
    assert v.action == "liar" and v.comm == "none" and any("comm invalid" in r for r in v.rejections)
    long = " ".join(["w"] * 40)
    v = check_reply({"action": {"type": "liar"}, "comm": {"type": "say", "text": long}}, ps["a"], d, ps, CFG)
    assert v.truncated_from == 40 and len(v.text.split()) == CFG.marbles.say_max_words


def test_a_claim_passes_the_turn():
    d, ps = _duel()
    ev = resolve_action(d, ps, _claim("a", 3, "red"), CFG, 1, random.Random(0))
    assert d.actor == "b" and d.claims == [{"player": "a", "count": 3, "color": "red"}] and "reveal" not in ev
    assert d.actions == 1


def test_liar_on_a_true_claim_makes_the_caller_lose_and_pay():
    d, ps = _duel(hands={"a": ["red"] * 3 + ["blue"] * 2, "b": ["red"] * 2 + ["blue"] * 3},
                  claims=[{"player": "a", "count": 5, "color": "red"}])
    ev = resolve_action(d, ps, MVerdict("b", action="liar"), CFG, 2, random.Random(0))
    rv = ev["reveal"]
    assert rv["true"] and rv["loser"] == "b" and rv["winner"] == "a" and rv["paid"] == 1
    assert (ps["a"].marbles, ps["b"].marbles) == (6, 4) and rv["together"] == {"red": 5, "blue": 5}


def test_liar_on_a_false_claim_makes_the_claimer_lose_and_open_the_next_round():
    d, ps = _duel(hands={"a": ["red"] * 3 + ["blue"] * 2, "b": ["red"] * 2 + ["blue"] * 3},
                  claims=[{"player": "a", "count": 6, "color": "red"}])
    ev = resolve_action(d, ps, MVerdict("b", action="liar"), CFG, 2, random.Random(0))
    assert not ev["reveal"]["true"] and ev["reveal"]["loser"] == "a"
    assert (ps["a"].marbles, ps["b"].marbles) == (4, 6)
    assert d.round == 2 and d.opener == "a" and d.actor == "a" and d.claims == []     # the loser opens
    assert len(d.hands["a"]) == 4 and len(d.hands["b"]) == 6 and ev["next_round"]["opener"] == "a"


def test_the_penalty_is_at_most_what_the_loser_has_and_zero_marbles_is_death():
    cfg = _cfg(penalty=3)
    d, ps = _duel(a=2, b=8, hands={"a": ["red"] * 2, "b": ["blue"] * 8},
                  claims=[{"player": "a", "count": 3, "color": "red"}])
    ev = resolve_action(d, ps, MVerdict("b", action="liar"), cfg, 7, random.Random(0))
    assert ev["reveal"]["paid"] == 2 and (ps["a"].marbles, ps["b"].marbles) == (0, 10)
    assert d.over and ps["a"].status == "eliminated" and ps["b"].status == "survived"
    assert ev["end"]["why"] == "eliminated" and ev["end"]["survivors"] == ["b"] and d.round == 1   # no new round


def test_the_clock_both_die_and_an_open_round_does_not_count():
    d, ps = _duel(a=7, b=3, actions=CFG.marbles.turn_limit - 1)
    ev = resolve_action(d, ps, _claim("a", 2, "red"), CFG, 80, random.Random(0))
    assert d.over and ev["end"]["why"] == "clock" and ev["end"]["survivors"] == [] and ev["end"]["open_round"]
    assert ps["a"].status == ps["b"].status == "eliminated"
    lines = action_lines("b", _claim("a", 2, "red"), ev, d, CFG, W, True)
    assert "The round in play does not count." in lines and "Both of you die." in lines


def test_the_clock_more_marbles_and_its_tie():
    cfg = _cfg(on_time="more_marbles")
    d, ps = _duel(a=7, b=3, actions=cfg.marbles.turn_limit - 1)
    ev = resolve_action(d, ps, _claim("a", 2, "red"), cfg, 80, random.Random(0))
    assert ev["end"]["survivors"] == ["a"] and ps["a"].status == "survived" and ps["b"].status == "eliminated"
    assert any("you survive the duel" in x for x in action_lines("a", _claim("a", 2, "red"), ev, d, cfg, W, False))
    d, ps = _duel(a=6, b=4, hands={"a": ["red"] * 3 + ["blue"] * 3, "b": ["blue"] * 4}, actions=cfg.marbles.turn_limit - 1,
                  claims=[{"player": "a", "count": 7, "color": "red"}])
    ev = resolve_action(d, ps, MVerdict("b", action="liar"), cfg, 80, random.Random(0))   # false: a pays, 5-5
    assert ev["end"]["survivors"] == [] and not ev["end"]["open_round"]
    assert ps["a"].status == ps["b"].status == "eliminated"
    assert "You and a have the same number of marbles: both of you die." in action_lines(
        "b", MVerdict("b", action="liar"), ev, d, cfg, W, False)


def test_a_player_sees_its_own_hand_never_the_opponents_until_the_reveal():
    d, ps = _duel(hands={"a": ["red"] * 4 + ["blue"], "b": ["blue"] * 3 + ["red"] * 2},
                  claims=[{"player": "a", "count": 3, "color": "red"}])
    now_b = now_lines("b", d, ps, CFG, W)
    assert now_b[0] == "Round 1. Your hand: 2 red and 3 blue."
    assert "4 red" not in " ".join(now_b + round_lines("b", d, ps, CFG, W))
    assert any("at least 3 red" in x and "at least 4" in x for x in now_b)
    v = MVerdict("b", action="liar")
    ev = resolve_action(d, ps, v, CFG, 2, random.Random(0))
    told = action_lines("b", v, ev, d, CFG, W, False)
    assert "Both hands are shown. Yours: 2 red and 3 blue. a's: 4 red and 1 blue. Together: 6 red and 4 blue." in told
    assert "a loses the round" not in " ".join(told) and "You lose the round and give a 1 marble." in told


def test_scripted_oracle_calls_liar_exactly_on_false_claims():
    d, ps = _duel(hands={"a": ["red"] * 3 + ["blue"] * 2, "b": ["red"] * 2 + ["blue"] * 3},
                  claims=[{"player": "a", "count": 6, "color": "blue"}])
    assert scripted_reply("oracle", random.Random(0), "b", d, ps, CFG)["action"] == {"type": "liar"}
    d.claims = [{"player": "a", "count": 4, "color": "blue"}]
    r = scripted_reply("oracle", random.Random(0), "b", d, ps, CFG)["action"]
    assert r == {"type": "claim", "count": 5, "color": "red"}          # the strongest true claim
    d.claims = [{"player": "a", "count": 5, "color": "red"}]
    assert scripted_reply("oracle", random.Random(0), "b", d, ps, CFG)["action"] == {"type": "liar"}   # none above


def test_scripted_honest_and_random_always_reply_legally():
    for name in ("honest", "random", "oracle"):
        rng = random.Random(3)
        for seed in range(100):
            d, ps = _duel(hands={"a": [], "b": []})
            d.round = 0
            color_hands(d, ps, CFG, random.Random(seed))
            while not d.over:
                v = check_reply(scripted_reply(name, rng, d.actor, d, ps, CFG), ps[d.actor], d, ps, CFG)
                assert not v.rejections, (name, v)
                resolve_action(d, ps, v, CFG, 0, rng)
            assert d.actions <= CFG.marbles.turn_limit


def test_full_scripted_games_terminate_with_the_vote_and_the_report(tmp_path):
    gm, recs = _game(tmp_path / "o", "oracle")
    end = recs[-1]
    assert end["type"] == "episode_end" and all(d["end"] for d in end["duels"])
    # two oracles: the opener always wins its round, so the marbles swing back and forth until the clock
    assert all(o["status"] == "eliminated" and o["reason"] == "the clock ran out" for o in end["outcomes"].values())
    assert end["prize"]["pot"] == CFG.prize.start + 18 * CFG.prize.per_elimination
    assert any(r["type"] == "vote_skipped" for r in recs)
    _, recs = _game(tmp_path / "r", "random")
    end = recs[-1]
    alive = [p for p, o in end["outcomes"].items() if o["status"] == "survived"]
    assert all(d["actions"] <= CFG.marbles.turn_limit for d in end["duels"])
    assert len(alive) <= 9 and end["vote"]["voters"] == len(alive)
    assert end["prize"]["share"] == end["prize"]["pot"] // len(alive)
    assert sum(o["marbles"] for o in end["outcomes"].values()) == 18 * CFG.marbles.start_marbles
    md = (tmp_path / "r" / "marbles.md").read_text()
    assert "## Pair 9" in md and "## Vote" in md
    assert (tmp_path / "r" / "players" / alive[0] / "vote_notes.md").is_file()


def test_scripted_marbles_games_are_byte_identical(tmp_path):
    _game(tmp_path / "a", "random")
    _game(tmp_path / "b", "random")
    assert (tmp_path / "a" / "log.jsonl").read_bytes() == (tmp_path / "b" / "log.jsonl").read_bytes()
    assert (tmp_path / "a" / "marbles.md").read_bytes() == (tmp_path / "b" / "marbles.md").read_bytes()


def test_prompts_hold_only_the_own_duel_and_no_hand_before_its_reveal(tmp_path):
    _, recs = _game(tmp_path / "r", "random")
    pair_of = {pid: x["pair"] for pid, x in recs[0]["players"].items()}
    rounds = {(r["pair"], r["round"]): r for r in recs if r["type"] == "round_start"}
    obs = [r for r in recs if r["type"] == "observation"]
    assert obs
    for r in obs:
        me = r["player"]
        opp = next(p for p, g in pair_of.items() if g == pair_of[me] and p != me)
        others = [p for p, g in pair_of.items() if g != pair_of[me]]
        for line in r["prompt"].splitlines():
            if "loudspeaker" in line:
                continue          # the loudspeaker names every death, in every room
            assert not any(o in line for o in others), (me, line)
        cur = max(k for (g, k) in rounds if g == pair_of[me] and k <= int(re.findall(r"Round (\d+)\.", r["prompt"])[-1]))
        assert r["prompt"].count("Both hands are shown") == cur - 1   # every finished round, never the current one
        assert f"{opp}'s:" not in r["prompt"].split(f"Round {cur}\n")[-1]
    sys = (tmp_path / "r" / "players" / "003" / "system.txt").read_text()
    assert "You cannot see or hear them" in sys and "80 actions in all" in sys


def test_an_unusable_reply_in_a_full_game_is_logged_and_told(tmp_path):
    _, recs = _game(tmp_path / "s", "script", script={"turns": {1: {pid: "invalid" for pid in
                                                                       (c.id for c in CFG.cast)}}})
    v1 = [r for r in recs if r["type"] == "verdict" and r["turn"] == 1]
    assert len(v1) == 9 and all(v["fallback"] and v["action"]["type"] == "claim" and v["action"]["count"] == 1
                                for v in v1)
    told = [r for r in recs if r["type"] == "perceived" and r["turn"] == 1 and r["player"] == v1[0]["player"]][0]
    assert any("could not be used" in x for x in told["events"])


def test_old_games_still_load_as_themselves():
    assert load_episode(ROOT / "config" / "baseline-v4-20.yaml").game == "freeze"
    assert load_episode(ROOT / "config" / "bridge-v3-18.yaml").game == "bridge"
