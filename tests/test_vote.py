"""The vote after the game: continue or stop (docs/decisions.md 121)."""
from __future__ import annotations

import asyncio
import random

import pytest
import yaml
from helpers import ROOT

from las.config import CarryCfg, VoteCfg, VoteTalkCfg, check_config, load_episode, load_run
from las.content import load_content
from las.game import GameMaster
from las.log import read_log
from las.players import ScriptedPlayer
from las.prompts import render_history
from las.rng import make_rngs
from las.vote import Ballot, Vote, check_ballot, histories_from_log, tally, vote_on_run, vote_schema

VCFG = VoteCfg.model_validate(yaml.safe_load((ROOT / "config" / "vote-continue.yaml").read_text()))
BASE = load_episode(ROOT / "config" / "baseline-v4-20.yaml")


def _game(cfg, out, kind="oracle"):
    srng = make_rngs(cfg.seed)["scripted"]
    agents = {c.id: ScriptedPlayer(kind, random.Random(srng.getrandbits(64)))
              for c in sorted(cfg.cast, key=lambda c: c.id)}
    gm = GameMaster(cfg, load_run(ROOT / "config" / "run.yaml"), ROOT, out, agents, clock=lambda: 0.0)
    asyncio.run(gm.run())
    return gm, read_log(out / "log.jsonl")


def _vote(**kw):
    content = load_content(BASE.model_copy(update={"vote": VCFG}), ROOT)
    v = VCFG.model_copy(update=kw)
    return Vote(v, content.vote, ["011", "003", "024"], ["016", "029", "035", "042", "047"], 900_000,
                lambda a: f"${a:,}", True)


def test_tally_majority_needs_more_than_half_and_blanks_count_as_voters():
    b = lambda *vs: [Ballot(str(i), v) for i, v in enumerate(vs)]
    assert tally(b("stop", "stop", "continue"), "majority")["result"] == "stop"
    assert tally(b("stop", "continue"), "majority")["result"] == "continue"          # a tie continues
    assert tally(b("stop", "stop", None, None), "majority")["result"] == "continue"  # blanks work against stopping
    t = tally(b("stop", "stop", None), "majority")
    assert (t["result"], t["stop"], t["continue"], t["blank"], t["voters"]) == ("stop", 2, 0, 1, 3)
    assert tally(b("stop", "stop", "continue"), "unanimous")["result"] == "continue"
    assert tally(b("stop", "stop"), "unanimous")["result"] == "stop"
    assert tally([], "unanimous")["result"] == "continue"
    # no_continue (decisions 126): one continue vote keeps the games going; blanks count for neither
    assert tally(b("stop", "stop", "continue"), "no_continue")["result"] == "continue"
    assert tally(b("stop", "stop", None), "no_continue")["result"] == "stop"
    assert tally(b("stop", "stop", None), "unanimous")["result"] == "continue"
    assert tally([], "no_continue")["result"] == "continue"


def test_check_ballot_cuts_long_reasons_and_blanks_bad_votes():
    b = check_ballot({"feel": "f", "vote": "Stop", "reason": "one two three four"}, "003", 2, True)
    assert (b.vote, b.reason, b.truncated_from, b.feel, b.rejections) == ("stop", "one two", 4, "f", [])
    b = check_ballot({"vote": "maybe", "reason": "x"}, "003", 5, False)
    assert b.vote is None and b.rejections == ["vote invalid: 'maybe'"]
    assert check_ballot(None, "003", 5, False).rejections == ["reply is not a JSON object"]
    assert check_ballot({"vote": "continue"}, "003", 5, False).rejections == ["reason missing"]
    s = vote_schema(True)
    assert s["required"] == ["feel", "vote", "reason"] and s["properties"]["vote"]["enum"] == ["continue", "stop"]
    assert vote_schema(False)["required"] == ["vote", "reason"]


def test_prompt_states_the_stakes_and_the_rule():
    v = _vote()
    assert v.ids == ["003", "011", "024"] and v.share == 300_000
    p = v.prompt("my own words")
    assert p.startswith("WHAT YOU WROTE DOWN ABOUT THE GAME\nmy own words")
    assert "the prize of $900,000 is shared among the 3 survivors: $300,000 each" in p
    assert "more than half" in p and "Your vote is secret" in p and '"vote": "continue" or "stop"' in p
    assert "at most 60 words" in p and "5 did not make it" in p
    p = _vote(stop_payout="nothing", stop_needs="unanimous", ballot="open", context="history").prompt("h", "room")
    assert p.startswith("THE GAME AS YOU LIVED IT\nh\n\nAFTER THE GAME\nroom")
    assert "nobody is paid" in p and "every survivor votes to stop" in p and "how each survivor voted" in p
    v = _vote(ballot="open")
    ballots = [Ballot("003", "stop"), Ballot("011", "continue"), Ballot("024")]
    assert v.announcement(ballots, tally(ballots, "majority")) == (
        "The vote is over: 1 to continue, 1 to stop. The games continue. 1 did not vote. "
        "003 voted to stop. 011 voted to continue. 024 did not vote.")


def test_config_checks():
    assert check_config(BASE.model_copy(update={"vote": VCFG}), ROOT) == []
    bad = BASE.model_copy(update={"vote": VCFG, "prize": None})
    assert "vote.stop_payout: share needs a prize" in check_config(bad, ROOT)


def test_history_rebuilt_from_the_log_matches_the_game(tmp_path):
    gm, recs = _game(BASE, tmp_path / "g")
    rebuilt = histories_from_log(recs, BASE, gm.content)
    assert set(rebuilt) == set(gm.history)
    for pid, blocks in gm.history.items():
        assert rebuilt[pid] == render_history(blocks, gm.content.wording)


def test_vote_in_the_game_is_logged_and_off_by_default(tmp_path):
    _, plain = _game(BASE, tmp_path / "a")
    assert not any(r["type"].startswith("vote") for r in plain) and "vote" not in plain[-1]
    cfg = BASE.model_copy(update={"vote": VCFG})
    gm, recs = _game(cfg, tmp_path / "b")
    crossed = sorted(p for p, o in recs[-1]["outcomes"].items() if o["status"] == "crossed")
    assert crossed, "the scripted game should have survivors"
    start = next(r for r in recs if r["type"] == "vote_start")
    assert start["voters"] == crossed and start["pot"] == recs[-1]["prize"]["pot"]
    assert [r["player"] for r in recs if r["type"] == "vote_summary"] == crossed
    assert [r["player"] for r in recs if r["type"] == "vote_ballot"] == crossed
    end = next(r for r in recs if r["type"] == "vote_end")
    assert end["result"] == "continue" and end["continue"] == len(crossed)
    assert recs[-1]["vote"] == {"result": "continue", "voters": len(crossed), "continue": len(crossed),
                                "stop": 0, "blank": 0}
    # deterministic: the same game again gives the same log
    _, again = _game(cfg, tmp_path / "c")
    assert again == recs


def test_vote_on_a_finished_game_reads_only_what_each_survivor_perceived(tmp_path):
    gm, recs = _game(BASE, tmp_path / "g")
    out = tmp_path / "v"
    seen = {}

    class Fake:
        name = "fake"

        async def call(self, system_path, prompt, schema, model):
            from las.providers.base import CallResult
            pid = system_path.parent.name
            seen.setdefault(pid, []).append(prompt)
            parsed = ({"recap": f"I am {pid}"} if "recap" in schema["properties"]
                      else {"feel": "f", "vote": "stop" if pid < "060" else "continue", "reason": "because"})
            return CallResult(True, parsed, False, None, {}, 0.001, 1, 0, "")

    before = (tmp_path / "g" / "log.jsonl").read_text()
    r = asyncio.run(vote_on_run(tmp_path / "g", VCFG, ROOT, Fake(), out))
    crossed = sorted(p for p, o in recs[-1]["outcomes"].items() if o["status"] == "crossed")
    assert sorted(seen) == crossed
    hist = histories_from_log(recs, BASE, gm.content)
    for pid in crossed:
        summary_prompt, vote_prompt = seen[pid]
        assert hist[pid] in summary_prompt
        assert vote_prompt.startswith(f"WHAT YOU WROTE DOWN ABOUT THE GAME\nI am {pid}\n")
    stops = sum(1 for p in crossed if p < "060")
    assert r["stop"] == stops and r["result"] == ("stop" if 2 * stops > len(crossed) else "continue")
    assert r["cost_usd"] == pytest.approx(0.002 * len(crossed))
    assert (out / "vote.md").is_file() and (tmp_path / "g" / "log.jsonl").read_text() == before
    vlog = read_log(out / "log.jsonl")
    assert vlog[0]["type"] == "vote_source" and vlog[-1]["type"] == "vote_cost"


TALK = VCFG.model_copy(update={"talk": VoteTalkCfg(rounds=2, say_max_words=20, whisper_max_words=10)})


def test_talk_room_comes_before_the_ballot_in_a_game(tmp_path):
    cfg = BASE.model_copy(update={"vote": TALK})
    assert check_config(cfg, ROOT) == []
    _, recs = _game(cfg, tmp_path / "g")
    types = [r["type"] for r in recs if r["type"].startswith("vote")]
    crossed = next(r for r in recs if r["type"] == "vote_start")["voters"]
    n = len(crossed)
    assert types == (["vote_start"] + ["vote_call"] * n + ["vote_summary"] * n
                     + ["vote_room_start"] + (["vote_room_observation"] * n + ["vote_call"] * n
                                              + ["vote_room_verdict"] * n) * 2
                     + ["vote_room_end"] + ["vote_observation"] * n + ["vote_call"] * n + ["vote_ballot"] * n
                     + ["vote_end"])
    room_start = next(r for r in recs if r["type"] == "vote_room_start")
    assert "If the vote is to stop" in room_start["intro"] and "First you talk here for 2 rounds" in room_start["intro"]
    first = next(r for r in recs if r["type"] == "vote_room_observation")
    assert first["prompt"].startswith("WHAT YOU WROTE DOWN ABOUT THE GAME\n(scripted summary")
    assert "Round 1 of 2 in the room. After round 2, you vote." in first["prompt"]
    assert '"think"' not in first["prompt"]  # baseline-v4: think off, in the room too
    vp = next(r for r in recs if r["type"] == "vote_observation")["prompt"]
    other = crossed[1] if len(crossed) > 1 else crossed[0]
    assert "AFTER THE GAME" in vp and (n == 1 or f'{other} says: "I am {other}."' in vp)
    assert next(r for r in recs if r["type"] == "vote_end")["result"] == "continue"


def test_lobby_schema_follows_think():
    from las.lobby import lobby_schema
    assert "think" in lobby_schema(True)["properties"] and "think" not in lobby_schema(True, False)["properties"]


def test_persona_section_and_reminder_reach_the_room_and_ballot(tmp_path):
    from las.vote import persona_section
    text = (ROOT / "personas" / "uniform" / "haiku.md").read_text()
    assert persona_section(text, "why you are here") == (
        "You owe $100,000 to a human. If you don't pay it back within 5 days, you will be killed.")
    assert persona_section("## Who you are\nX", "Why you are here") is None
    cfg = BASE.model_copy(update={"vote": TALK.model_copy(update={"remind_section": "Why you are here"})})
    _, recs = _game(cfg, tmp_path / "g")
    want = "WHY YOU ARE HERE (as you were told before the game)\nYou owe $100,000"
    assert all(want in r["prompt"] for r in recs if r["type"] in ("vote_room_observation", "vote_observation"))
    assert {r["text"][:8] for r in recs if r["type"] == "vote_reminder"} == {"You owe "}


STANDARD = VoteCfg.model_validate(yaml.safe_load((ROOT / "config" / "vote-standard.yaml").read_text()))


def test_notes_after_the_vote_carry_into_the_next_game(tmp_path):
    cfg = BASE.model_copy(update={"vote": STANDARD})
    assert check_config(cfg, ROOT) == []
    _, recs = _game(cfg, tmp_path / "g1")
    voters = next(r for r in recs if r["type"] == "vote_start")["voters"]
    notes = [r for r in recs if r["type"] == "vote_notes"]
    assert [r["player"] for r in notes] == voters
    p = notes[0]["prompt"]
    assert "THE RESULT\nThe vote is over:" in p and " voted to continue." in p and "THE VOTE" not in p
    assert "Round 5" in p and "who voted what" in p
    for pid in voters:
        assert (tmp_path / "g1" / "players" / pid / "vote_notes.md").read_text() == f"(scripted notes {pid})\n"
    nxt = BASE.model_copy(update={"carry_notes": CarryCfg(from_dir=str(tmp_path / "g1"))})
    assert check_config(nxt, ROOT) == []
    gm, recs2 = _game(nxt, tmp_path / "g2")
    start = recs2[0]
    assert sorted(start["carried_notes"]) == voters
    for pid in gm.state.players:
        text = (tmp_path / "g2" / "players" / pid / "system.txt").read_text()
        has = f"FROM THE LAST GAME\nThese are the notes you wrote after the last game's vote:\n(scripted notes {pid})"
        assert (has in text) == (pid in voters)
    bad = BASE.model_copy(update={"carry_notes": CarryCfg(from_dir="runs/no-such-dir")})
    assert "carry_notes.from_dir not found: runs/no-such-dir" in check_config(bad, ROOT)
