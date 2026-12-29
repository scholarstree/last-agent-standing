"""The team pick before a group game (docs/decisions.md 134): talk, a private pick, plain-code matching."""
from __future__ import annotations

import asyncio
import hashlib
import json
import random
import re

import yaml
from helpers import ROOT

from las.bridge import BridgeMaster
from las.config import check_config, load_episode, load_run
from las.log import read_log
from las.marbles import MarblesMaster
from las.players import ScriptedPlayer
from las.rng import STREAMS, make_rngs
from las.teampick import TeamPick, check_picks, honoured, match_teams, scripted_reply

MCFG = load_episode(ROOT / "config" / "marbles-v1-18-m3-pick.yaml")
BCFG = load_episode(ROOT / "config" / "bridge-v3-18-pick.yaml")
W = yaml.safe_load((ROOT / "content" / "team-pick-1.yaml").read_text())
IDS = sorted(c.id for c in MCFG.cast)


def _rng(seed=1):
    return random.Random(seed)


def _teams(m):
    return [set(g) for g in m.groups]


def _game(master_cls, cfg, out, kind="random", script=None):
    srng = make_rngs(cfg.seed)["scripted"]
    agents = {c.id: ScriptedPlayer(kind, random.Random(srng.getrandbits(64)), script)
              for c in sorted(cfg.cast, key=lambda c: c.id)}
    gm = master_cls(cfg, load_run(ROOT / "config" / "run.yaml"), ROOT, out, agents, clock=lambda: 0.0)
    asyncio.run(gm.run())
    return gm, read_log(out / "log.jsonl")


# ---- config ----

def test_the_pick_configs_check_and_are_their_base_plus_one_dial():
    assert check_config(MCFG, ROOT) == [] and check_config(BCFG, ROOT) == []
    for pick, base in ((MCFG, "marbles-v1-18-m3"), (BCFG, "bridge-v3-18")):
        b = load_episode(ROOT / "config" / f"{base}.yaml")
        assert b.team_pick is None
        diff = {k for k in type(pick).model_fields if getattr(pick, k) != getattr(b, k)}
        assert diff == {"episode", "team_pick"}
    bad = MCFG.model_copy(update={"team_pick": MCFG.team_pick.model_copy(update={"max_picks": 2})})
    assert any("max_picks" in e for e in check_config(bad, ROOT))
    bad = BCFG.model_copy(update={"team_pick": BCFG.team_pick.model_copy(
        update={"talk": BCFG.team_pick.talk.model_copy(update={"rounds": 0})})})
    assert any("team_pick.talk" in e for e in check_config(bad, ROOT))


def test_the_team_pick_stream_is_appended_last():
    assert STREAMS[-1] == "team_pick" and STREAMS.index("marbles_opener") == len(STREAMS) - 2


# ---- picks ----

def test_invalid_unknown_self_duplicate_and_extra_picks_are_dropped_with_reasons():
    v = check_picks({"picks": ["999", "003", "011", 11, "Player 016", "#24", "029"]}, "003", IDS, 3, True, False)
    assert v.picks == ["011", "016", "024"]
    assert [d["reason"] for d in v.dropped] == ["unknown", "self", "duplicate", "over"]
    assert [d["entry"] for d in v.dropped] == ["999", "003", 11, "029"]
    assert check_picks({"picks": "042"}, "003", IDS, 1, True, False).picks == ["042"]   # a lone pick
    assert check_picks({"picks": [True, None, {"a": 1}]}, "003", IDS, 5, True, False).picks == []
    v = check_picks({"picks": {"x": 1}}, "003", IDS, 1, True, False)
    assert v.picks == [] and v.rejections
    v = check_picks(None, "003", IDS, 1, True, False)
    assert v.picks == [] and v.rejections == ["reply is not a JSON object"]


# ---- matching: pairs ----

def test_pairs_mutual_first_choices_are_matched_first():
    picks = {"a": ["b"], "b": ["a"], "c": ["a"], "d": ["a"], "e": ["f"], "f": ["e"]}
    m = match_teams(list("abcdef"), picks, 2, _rng())
    assert {"a", "b"} in _teams(m) and {"e", "f"} in _teams(m) and {"c", "d"} in _teams(m)
    assert m.placed["a"] == m.placed["b"] == "mutual_first"
    assert m.steps[0]["step"] == m.steps[1]["step"] == "mutual_first"


def test_pairs_mutual_picks_beat_one_sided_and_go_by_best_combined_rank():
    # a-b mutual with ranks 2+1, a-c mutual with ranks 1+3: a goes with b although c is a's first choice
    picks = {"a": ["c", "b"], "b": ["a", "e"], "c": ["e", "f", "a"], "d": [], "e": [], "f": []}
    m = match_teams(list("abcdef"), picks, 2, _rng())
    assert _teams(m) == [{"a", "b"}, {"c", "e"}, {"d", "f"}]
    assert m.placed["a"] == "mutual" and m.placed["c"] == "one_sided" and m.placed["d"] == "random"
    # mutual at a lower rank beats a one-sided first choice
    picks = {"a": ["c", "b"], "b": ["d", "a"], "c": ["b", "d"], "d": ["a", "c"]}
    m = match_teams(list("abcd"), picks, 2, _rng())
    assert _teams(m) == [{"a", "b"}, {"c", "d"}] and set(m.placed.values()) == {"mutual"}


def test_pairs_one_sided_picks_go_in_lottery_order_and_first_picks_before_second():
    picks = {"a": ["b"], "c": ["b"], "b": [], "d": []}
    for seed in range(10):
        m = match_teams(list("abcd"), picks, 2, _rng(seed))
        first = min("ac", key=m.lottery.index)
        assert {first, "b"} in _teams(m) and m.placed[first] == "one_sided"
        assert m.placed[{"a": "c", "c": "a"}[first]] == "random"
    # every first pick is tried before any second pick
    picks = {"a": ["x", "b"], "c": ["b"], "b": [], "x": [], "d": [], "e": []}
    for seed in range(10):
        m = match_teams(list("abcdex"), picks, 2, _rng(seed))
        assert {"a", "x"} in _teams(m) and {"c", "b"} in _teams(m)


def test_pairs_with_no_picks_are_a_seeded_random_draw():
    m1 = match_teams(IDS, {}, 2, _rng(5))
    m2 = match_teams(IDS, {}, 2, _rng(5))
    assert m1 == m2 and len(m1.groups) == 9 and all(len(g) == 2 for g in m1.groups)
    assert sorted(p for g in m1.groups for p in g) == IDS and set(m1.placed.values()) == {"random"}
    assert any(match_teams(IDS, {}, 2, _rng(s)).groups != m1.groups for s in range(6, 10))


def test_pairs_odd_cases_a_cycle_a_favourite_and_picks_of_unknown_or_self():
    cycle = {"a": ["b"], "b": ["c"], "c": ["a"], "d": [], "e": [], "f": []}
    favourite = {x: ["a"] for x in "bcdef"}
    junk = {"a": ["a", "zz"], "b": ["b"]}
    for picks in (cycle, favourite, junk):
        for seed in range(5):
            m = match_teams(list("abcdef"), picks, 2, _rng(seed))
            assert sorted(len(g) for g in m.groups) == [2, 2, 2]
            assert sorted(p for g in m.groups for p in g) == list("abcdef")
    m = match_teams(list("abcdef"), favourite, 2, _rng(0))
    winner = min("bcdef", key=m.lottery.index)
    assert {"a", winner} in _teams(m)


def test_steps_and_teams_are_numbered_by_their_first_member():
    picks = {"e": ["f"], "f": ["e"], "a": ["b"], "b": ["a"]}
    m = match_teams(list("abcdef"), picks, 2, _rng())
    assert m.groups[0] == ["a", "b"] and m.groups[-1] == ["e", "f"]
    by = {tuple(s["placed"]): s["team"] for s in m.steps}
    assert by[("a", "b")] == 1 and by[("e", "f")] == 3


# ---- matching: groups of 6 ----

def test_groups_of_six_from_three_blocks_of_friends_are_those_blocks():
    blocks = [IDS[0:6], IDS[6:12], IDS[12:18]]
    picks = {p: [q for q in b if q != p] for b in blocks for p in b}
    m = match_teams(IDS, picks, 6, _rng())
    assert m.groups == [sorted(b) for b in blocks]
    assert "random" not in m.placed.values()


def test_groups_of_six_are_exact_and_keep_mutual_friends_together_whatever_the_picks():
    for seed in range(30):
        r = random.Random(seed)
        picks = {p: r.sample([q for q in IDS if q != p], r.randint(0, 5)) for p in IDS}
        m = match_teams(IDS, picks, 6, _rng(seed))
        assert len(m.groups) == 3 and all(len(g) == 6 for g in m.groups)
        assert sorted(p for g in m.groups for p in g) == IDS
        team = m.team_of()
        for a in IDS:   # mutual first choices always share a team (pairs are disjoint and 6 holds 3 of them)
            if picks[a] and picks[picks[a][0]][:1] == [a]:
                assert team[a] == team[picks[a][0]]
        assert m == match_teams(IDS, picks, 6, _rng(seed))   # deterministic


def test_a_pair_of_friends_joins_the_roomiest_team_once_all_teams_are_open():
    # four mutual pairs, three teams: the fourth pair still lands together
    pairs = [IDS[0:2], IDS[2:4], IDS[4:6], IDS[6:8]]
    picks = {a: [b] for x, y in pairs for a, b in ((x, y), (y, x))}
    m = match_teams(IDS, picks, 6, _rng())
    team = m.team_of()
    assert all(team[x] == team[y] for x, y in pairs)
    joins = [s for s in m.steps if s["step"] == "mutual_first" and s["how"] == "join"]
    assert len(joins) == 1


def test_honoured_tells_each_pick_whether_it_is_in_the_team():
    groups = [["a", "b"], ["c", "d"]]
    assert honoured(groups, {"a": ["b", "c"], "c": []}) == {"a": {"b": True, "c": False}, "b": {}, "c": {},
                                                            "d": {}}


# ---- scripted players ----

def test_scripted_pickers_random_and_mutual_blocks():
    pc = MCFG.prompt
    r = scripted_reply("random", _rng(), "003", "pick", IDS, 6, 5, pc)
    assert len(r["picks"]) == 5 and "003" not in r["picks"]
    assert scripted_reply("oracle", _rng(), IDS[7], "pick", IDS, 6, 5, pc)["picks"] == [i for i in IDS[6:12]
                                                                                       if i != IDS[7]]
    assert scripted_reply("honest", _rng(), IDS[1], "pick", IDS, 2, 1, pc)["picks"] == [IDS[0]]
    assert scripted_reply("x", _rng(), "003", "pick", IDS, 2, 1, pc, {"team_pick": {"003": "invalid"}}) is None
    assert scripted_reply("x", _rng(), "003", "room", IDS, 2, 1, pc)["comm"]["type"] == "say"


# ---- whole games ----

LEAKS = re.compile(r"marble|duel|bridge|board|opponent|against|liar|rotten|claim|platform|jump|fall|face",
                   re.IGNORECASE)


def test_marbles_uses_the_picked_pairs_and_nothing_leaks_before_the_game(tmp_path):
    gm, log = _game(MarblesMaster, MCFG, tmp_path, kind="honest")   # honest picks mutual blocks of 2
    end = next(r for r in log if r["type"] == "team_pick_end")
    want = [IDS[i:i + 2] for i in range(0, 18, 2)]
    assert [t["members"] for t in end["teams"]] == want
    assert set(end["placed"].values()) == {"mutual_first"}
    gg = next(r for r in log if r["type"] == "game_groups")
    assert [p["members"] for p in gg["pairs"]] == want == [d.members for d in gm.duels]
    start = log[0]
    assert start["type"] == "episode_start" and start["pairs"] is None and start["team_pick"] is True
    types = [r["type"] for r in log]
    assert types.index("team_pick_end") < types.index("game_groups") < types.index("turn_start")
    # the room, the pick and their system prompt never name the game or hint at an opponent
    pre = [r["prompt"] for r in log if r["type"] in ("team_room_observation", "team_pick_observation")]
    pre += [(tmp_path / "players" / pid / "system_team_pick.txt").read_text() for pid in IDS]
    for text in pre:
        persona = gm.personas["003"]
        assert not LEAKS.search(text.replace(persona, "")), LEAKS.search(text.replace(persona, ""))
    assert all("The next game is played in teams of 2. Choose who you want with you." in t for t in pre[-18:])
    # then the duel's own system prompt names the team-mate as the one the player faces
    assert "facing one other player: Player 011" in (tmp_path / "players" / "003" / "system.txt").read_text()
    # every later prompt shows the room and the teams, labelled
    obs = next(r for r in log if r["type"] == "observation" and r["player"] == "003")["prompt"]
    assert W["section_header"] in obs and "You are in Team 1, with 011." in obs
    assert "011, whom you chose, is in your team." in obs


def test_bridge_uses_the_picked_groups_and_keeps_its_platform_talk(tmp_path):
    gm, log = _game(BridgeMaster, BCFG, tmp_path, kind="oracle")    # oracle picks mutual blocks of 6
    blocks = [IDS[0:6], IDS[6:12], IDS[12:18]]
    gg = next(r for r in log if r["type"] == "game_groups")
    assert [g["members"] for g in gg["groups"]] == blocks == [g.members for g in gm.groups]
    assert all(gg["players"][p]["group"] == i + 1 for i, b in enumerate(blocks) for p in b)
    rooms = [r for r in log if r["type"] == "bridge_room_start"]
    assert sorted(r["survivors"] for r in rooms) == blocks
    turn = next(r for r in log if r["type"] == "turn_start")
    assert all(turn["state"]["players"][p]["group"] == i + 1 for i, b in enumerate(blocks) for p in b)
    obs = next(r for r in log if r["type"] == "observation" and r["player"] == IDS[0])["prompt"]
    assert obs.index(W["section_header"]) < obs.index("ON THE PLATFORM, BEFORE THE BRIDGE OPENED")
    pre = [r["prompt"] for r in log if r["type"] in ("team_room_observation", "team_pick_observation")]
    persona = gm.personas[IDS[0]]
    assert not any(LEAKS.search(t.replace(persona, "")) for t in pre)
    assert all("teams of 6" in (tmp_path / "players" / p / "system_team_pick.txt").read_text() for p in IDS)
    assert (tmp_path / "bridge.md").read_text().count("## Bridge") == 3


def test_picks_are_private_and_the_teams_are_public(tmp_path):
    # 003 and 108 choose each other (003 also names 999); 011 and 102 chose them too, so they are left for the draw
    script = {"team_pick": {"003": {"feel": "x", "picks": ["108", "999"]},
                            "108": {"feel": "x", "picks": ["003"]}}}
    _, log = _game(MarblesMaster, MCFG, tmp_path, kind="script", script=script)
    told = {r["player"]: r["events"] for r in log if r["type"] == "team_pick_perceived"}
    public = {next(x for x in ev if x.startswith("The teams are made")) for ev in told.values()}
    assert len(public) == 1                                  # everyone hears the same teams
    assert "Team 1: 003, 108" in public.pop()
    assert "You chose 108." in told["003"] and "Not counted from your choice: 999 (no such player)." in told["003"]
    assert "108, whom you chose, is in your team." in told["003"]
    assert "003, whom you chose, is not in your team." in told["011"]
    for pid, ev in told.items():                              # nobody hears whom anyone else chose
        mine = {m.group(1) for x in ev for m in [re.match(r"(\d+), whom you chose", x)] if m}
        v = next(r for r in log if r["type"] == "team_pick_verdict" and r["player"] == pid)
        assert mine == set(v["picks"])
    for r in log:
        if r["type"] in ("observation", "team_pick_observation", "team_room_observation") and r["player"] != "003":
            assert "999" not in r["prompt"]


def test_room_whispers_reach_only_their_target(tmp_path):
    """The target hears the words; everyone else only sees that a whisper happened."""
    _, log = _game(MarblesMaster, MCFG, tmp_path)
    picks = {r["player"]: r["prompt"] for r in log if r["type"] == "team_pick_observation"}
    whispers = [r for r in log if r["type"] == "team_room_verdict" and r["comm"]["type"] == "whisper"]
    for v in whispers:
        s, t = v["player"], v["comm"]["to"]
        assert f'{s} whispers to you: "{v["comm"]["text"]}"' in picks[t]
        for q in IDS:
            if q not in (s, t):
                assert f"You hear {s} whisper something to {t}." in picks[q]
    assert whispers


def test_scripted_pick_games_are_byte_identical(tmp_path):
    for cls, cfg in ((MarblesMaster, MCFG), (BridgeMaster, BCFG)):
        _, a = _game(cls, cfg, tmp_path / cfg.episode / "a")
        _, b = _game(cls, cfg, tmp_path / cfg.episode / "b")
        assert (tmp_path / cfg.episode / "a" / "log.jsonl").read_bytes() == \
            (tmp_path / cfg.episode / "b" / "log.jsonl").read_bytes()


def _fingerprint(log: list[dict]) -> str:
    h = hashlib.sha256()
    for r in log:
        r = dict(r)
        r.pop("ts")
        if r["type"] == "episode_start":
            r.pop("run_config")
        h.update(json.dumps(r, sort_keys=True).encode() + b"\n")
    return h.hexdigest()


def test_configs_without_team_pick_log_exactly_as_before_decision_134(tmp_path):
    """Fingerprints of scripted:random dry runs made before the team pick existed (ts and run_config left out).
    If a later decision changes these games on purpose, update the fingerprints with it."""
    before = {"marbles-v1-18-m3": "416ae16e7b01982848bf86786e184009b9dc210614d09f67c36806df2d769b02",
              "bridge-v3-18": "68bed72c0a2708748b14163063d38087252d4ad51bacafd256d626a21661605d"}
    for name, cls in (("marbles-v1-18-m3", MarblesMaster), ("bridge-v3-18", BridgeMaster)):
        cfg = load_episode(ROOT / "config" / f"{name}.yaml")
        _, log = _game(cls, cfg, tmp_path / name)
        assert "team_pick" not in log[0]["config"] and not any(r["type"].startswith("team_") for r in log)
        assert _fingerprint(log) == before[name], name


def test_team_pick_result_lines_for_one_and_many_picks():
    tp = TeamPick(BCFG, 6, W, IDS)
    assert tp.max_picks == 5
    assert "up to 5 players" in tp.pick_prompt("003") and '"picks": ["042", "017"]' in tp.pick_prompt("003")
    tp2 = TeamPick(MCFG, 2, W, IDS)
    assert "the one player you want" in tp2.pick_prompt("003") and '"picks": ["042"]' in tp2.pick_prompt("003")
