"""Observation filter: senses, labels, voice tags, speech reach, light timing table (spec sections 7, 12, 13)."""
from __future__ import annotations

import re
from types import SimpleNamespace

import pytest

from helpers import ROOT, pilot_cfg, run_scripted

from las.config import Phase
from las.content import load_content
from las.light import Cue, build_schedule, draw_cues, light_keys, unwarned_red
from las.model import Action, Comm, Player, Verdict
from las.perception import ObservationFilter
from las.rng import make_rngs

FIX = ROOT / "tests" / "fixtures"
SIGHT_CATS_KINDS = {"watcher", "player", "moved", "pushed", "fall", "gesture"}  # sight-only information
HEARING_KINDS = {"say", "shout", "whisper", "whisper_other", "song", "gunshot", "thud"}


# ---------- helpers ----------

def make_cfg(profiles=None, seed=None, green=None, red_length=None, cue_accuracy=None, false_alarm=None, **field):
    cfg = pilot_cfg(**field)
    if profiles:
        cast = [c.model_copy(update={"profile": profiles.get(c.id, c.profile)}) for c in cfg.cast]
        cfg = cfg.model_copy(update={"cast": cast})
    if seed is not None:
        cfg = cfg.model_copy(update={"seed": seed})
    upd = {}
    if green is not None:
        upd["phases"] = [Phase(until_turn=cfg.time_limit, green=(green, green))]
    if red_length is not None:
        upd["red_length"] = red_length
    if cue_accuracy is not None:
        upd["cue_accuracy"] = cue_accuracy
    if false_alarm is not None:
        upd["false_alarm"] = false_alarm
    if upd:
        cfg = cfg.model_copy(update={"light": cfg.light.model_copy(update=upd)})
    return cfg


def by(log, type_):
    return [r for r in log if r["type"] == type_]


def all_events(log):
    """(record type, record) for every observation and perceived record."""
    for r in log:
        if r["type"] in ("observation", "perceived"):
            yield r


class Rig:
    """Calls ObservationFilter.post_events directly with hand-made verdicts."""

    def __init__(self, profiles, positions, cfg=None):
        self.cfg = cfg or pilot_cfg()
        self.content = load_content(self.cfg, ROOT)
        sched = ["green"] * 15
        cues = [Cue(False, False)] * 15
        self.filter = ObservationFilter(self.cfg, self.content, sched, cues, list(range(len(self.content.falls))))
        self.players = {pid: Player(pid, prof, "m", "p", positions[pid], 4) for pid, prof in profiles.items()}
        self.pos = dict(positions)
        for pid in self.players:
            self.filter.tags.setdefault(pid, {})

    def turn(self, comms: dict[str, Comm], turn=1):
        verdicts = {pid: Verdict(pid, Action("stand"), comms.get(pid, Comm("none"))) for pid in self.players}
        res = SimpleNamespace(eliminations=[], moves=[], pushes=[], displaced={}, crossings=[])
        obs = sorted(self.players.values(), key=lambda p: p.id)
        return self.filter.post_events(turn, obs, self.pos, self.pos, verdicts, res, [])

    def texts(self, out, pid):
        return [e["text"] for e in out[pid]]


# ---------- blind / deaf never get the other sense ----------

SEEDS = [1, 2, 3, 4417, 99]


@pytest.mark.parametrize("seed", SEEDS)
def test_blind_players_never_get_sight_events(tmp_path, seed):
    cfg = make_cfg(seed=seed)
    log = run_scripted(cfg, tmp_path / "run", "random")
    blind = {c.id for c in cfg.cast if c.profile == "blind"}
    assert blind
    seen = 0
    for r in all_events(log):
        if r["player"] not in blind:
            continue
        for e in r["events"]:
            seen += 1
            assert e["cat"] != "sight", e
            assert e["kind"] not in {"watcher", "player", "moved", "pushed", "fall", "gesture"} or e["cat"] == "touch", e
            assert "watcher" not in e["text"].lower() and "lamp" not in e["text"].lower(), e
        for line in r.get("prompt", "").splitlines():
            assert "lamp" not in line.lower() and "watcher" not in line.lower(), line
    assert seen


@pytest.mark.parametrize("seed", SEEDS)
def test_blind_players_never_get_stop_watcher_line(tmp_path, seed):
    cfg = make_cfg(seed=seed, cue_accuracy=0.0)
    log = run_scripted(cfg, tmp_path / "run", "random")
    blind = {c.id for c in cfg.cast if c.profile == "blind"}
    for r in by(log, "perceived"):
        if r["player"] in blind:
            assert all(e["kind"] != "watcher" for e in r["events"])


@pytest.mark.parametrize("seed", SEEDS)
def test_deaf_players_never_get_speech_or_sound(tmp_path, seed):
    cfg = make_cfg(profiles={"017": "deaf", "023": "deaf", "041": "full", "058": "blind"}, seed=seed)
    log = run_scripted(cfg, tmp_path / "run", "random")
    deaf = {"017", "023"}
    seen = 0
    for r in all_events(log):
        if r["player"] not in deaf:
            continue
        for e in r["events"]:
            seen += 1
            assert e["kind"] not in HEARING_KINDS, e
            assert e["cat"] != "sound", e
            low = e["text"].lower()
            assert "song" not in low and "gunshot" not in low and "thud" not in low and "loudspeaker" not in low, e
    assert seen
    # Someone did talk, so the deaf players' silence is not just because nobody spoke.
    assert any(e["kind"] in ("say", "shout") for r in by(log, "perceived") if r["player"] not in deaf
               for e in r["events"])


def test_deaf_player_still_sees_gestures_and_blind_still_hears_speech():
    rig = Rig({"010": "full", "020": "deaf", "030": "blind"}, {"010": (4, 4), "020": (4, 5), "030": (5, 4)})
    out = rig.turn({"010": Comm("gesture", kind="wave_arms")})
    assert rig.texts(out, "020") == ["010 waves both arms overhead."]
    assert out["030"] == []
    out = rig.turn({"010": Comm("say", text="hi")})
    assert out["020"] == []
    assert [e["kind"] for e in out["030"]] == ["say"]


# ---------- voice tags ----------

@pytest.mark.parametrize("seed", SEEDS)
def test_voice_tags_stable_and_ordered_end_to_end(tmp_path, seed):
    cfg = make_cfg(seed=seed)
    log = run_scripted(cfg, tmp_path / "run", "random")
    for c in cfg.cast:
        tags: dict[str, str] = {}
        for r in by(log, "perceived"):
            if r["player"] != c.id:
                continue
            for e in r["events"]:
                if e["kind"] in ("say", "shout", "whisper", "whisper_other") and e["label"].startswith("Voice "):
                    assert tags.setdefault(e["speaker"], e["label"]) == e["label"]
        letters = [t.split()[1] for t in tags.values()]
        assert letters == list("ABCDEFGHIJ")[:len(letters)]  # assigned A, B, ... in first-heard order
        assert len(set(tags.values())) == len(tags)


def test_voice_tags_assigned_in_order_of_first_hearing_and_reused():
    rig = Rig({"010": "blind", "020": "blind", "030": "blind", "040": "blind"},
              {"010": (0, 0), "020": (1, 0), "030": (0, 1), "040": (1, 1)})
    out = rig.turn({"030": Comm("say", text="a")}, turn=1)
    assert rig.texts(out, "010")[0].startswith("Voice A (")
    out = rig.turn({"020": Comm("say", text="b")}, turn=2)
    assert rig.texts(out, "010")[0].startswith("Voice B (")
    out = rig.turn({"030": Comm("say", text="c"), "020": Comm("say", text="d")}, turn=3)
    t = rig.texts(out, "010")  # speakers in ascending id: 020 then 030
    assert t[0].startswith("Voice B (") and t[1].startswith("Voice A (")
    out = rig.turn({"040": Comm("shout", text="e")}, turn=4)
    assert rig.texts(out, "010")[0].startswith("Voice C ")


def test_voice_tags_differ_per_observer():
    rig = Rig({"010": "blind", "020": "blind", "030": "blind", "040": "blind"},
              {"010": (0, 0), "020": (1, 0), "030": (0, 1), "040": (1, 1)})
    rig.turn({"030": Comm("say", text="a")}, turn=1)           # 010 and 020 hear 030 first
    out = rig.turn({"040": Comm("say", text="b")}, turn=2)      # then 040
    out2 = rig.turn({"040": Comm("say", text="b")}, turn=3)
    rig2 = Rig({"010": "blind", "020": "blind", "030": "blind", "040": "blind"},
               {"010": (0, 0), "020": (1, 0), "030": (0, 1), "040": (1, 1)})
    rig2.turn({"040": Comm("say", text="x")}, turn=1)
    rig2.turn({"030": Comm("say", text="y")}, turn=2)
    assert rig.filter.tags["010"] == {"030": "Voice A", "040": "Voice B"}
    assert rig2.filter.tags["010"] == {"040": "Voice A", "030": "Voice B"}
    assert rig.filter.tags["010"]["030"] != rig2.filter.tags["010"]["030"]
    assert out and out2


def test_each_observer_has_own_tag_table():
    rig = Rig({"010": "blind", "020": "blind", "030": "blind"}, {"010": (0, 0), "020": (1, 0), "030": (0, 1)})
    rig.turn({"030": Comm("say", text="a")}, turn=1)
    # 030 speaks, so 030 itself has no tag for itself; 010 and 020 each have their own table.
    assert rig.filter.tags["010"] == {"030": "Voice A"}
    assert rig.filter.tags["020"] == {"030": "Voice A"}
    assert rig.filter.tags["030"] == {}
    rig.turn({"020": Comm("say", text="b")}, turn=2)
    assert rig.filter.tags["010"] == {"030": "Voice A", "020": "Voice B"}
    assert rig.filter.tags["030"] == {"020": "Voice A"}  # 030 first heard 020 now


def test_sighted_observer_uses_number_in_range_and_voice_tag_out_of_range():
    rig = Rig({"010": "full", "020": "full"}, {"010": (0, 0), "020": (2, 0)})
    assert rig.texts(rig.turn({"020": Comm("say", text="hi")}), "010")[0].startswith('020 (')
    rig = Rig({"010": "full", "020": "full"}, {"010": (0, 0), "020": (3, 0)})  # sight_range is 2, say_range 3
    assert rig.texts(rig.turn({"020": Comm("say", text="hi")}), "010")[0].startswith('Voice A (')


# ---------- say, shout, whisper ----------

def test_say_range():
    cfg = pilot_cfg()
    r = cfg.perception.say_range
    for d in range(1, r + 3):
        rig = Rig({"010": "blind", "020": "blind"}, {"010": (0, 0), "020": (d, 0)}, cfg)
        out = rig.turn({"020": Comm("say", text="hello")})
        if d <= r:
            assert len(out["010"]) == 1 and '"hello"' in out["010"][0]["text"] and "E" in out["010"][0]["text"]
        else:
            assert out["010"] == []


def test_say_includes_band_and_direction():
    rig = Rig({"010": "blind", "020": "blind"}, {"010": (4, 4), "020": (4, 6)})
    assert rig.texts(rig.turn({"020": Comm("say", text="yo")}), "010") == ['Voice A (near, N): "yo"']


def test_speaker_does_not_perceive_own_speech():
    rig = Rig({"010": "full", "020": "full"}, {"010": (0, 0), "020": (1, 0)})
    out = rig.turn({"020": Comm("say", text="hello"), "010": Comm("shout", text="loud")})
    assert all(e["speaker"] != "020" for e in out["020"])
    assert all(e["speaker"] != "010" for e in out["010"])


def test_shout_precision():
    cfg = pilot_cfg()
    P = cfg.perception
    assert P.shout_exact_within < P.shout_range < cfg.field.height - 1
    for d in range(1, cfg.field.height):
        rig = Rig({"010": "blind", "020": "blind"}, {"010": (0, 0), "020": (0, d)}, cfg)
        out = rig.texts(rig.turn({"020": Comm("shout", text="over here")}), "010")
        if d <= P.shout_exact_within:
            assert out == [f'Voice A shouts from (0,{d}): "over here"'], d
        elif d <= P.shout_range:
            assert out == ['Voice A shouts, from the N: "over here"'], d
            assert "(" not in out[0]
        else:
            assert out == [], d


def test_shout_far_gives_direction_only_for_diagonal():
    rig = Rig({"010": "blind", "020": "blind"}, {"010": (0, 0), "020": (5, 5)})
    out = rig.texts(rig.turn({"020": Comm("shout", text="hey")}), "010")
    assert out == ['Voice A shouts, from the NE: "hey"']


def test_whisper_privacy():
    pos = {"010": (4, 4), "020": (4, 5), "030": (3, 4), "040": (4, 6), "050": (0, 0)}
    rig = Rig({k: "full" for k in pos}, pos)
    # 020 is the target, 030 is adjacent to 010, 040 is two cells away, 050 far away
    out = rig.turn({"010": Comm("whisper", text="the secret word", to="020", to_id="020")})
    assert rig.texts(out, "020") == ['010 whispers to you: "the secret word"']
    assert rig.texts(out, "030") == ["010 whispers something to someone."]
    assert out["040"] == []
    assert out["050"] == []
    for pid in ("030", "040", "050"):
        assert all("secret" not in t for t in rig.texts(out, pid))


def test_whisper_overhead_uses_voice_tag_for_blind_listener_and_hides_words():
    pos = {"010": (4, 4), "020": (4, 5), "030": (3, 4)}
    rig = Rig({"010": "blind", "020": "blind", "030": "blind"}, pos)
    out = rig.turn({"010": Comm("whisper", text="the secret word", to="020", to_id="020")})
    assert rig.texts(out, "020") == ['Voice A whispers to you: "the secret word"']
    assert rig.texts(out, "030") == ["Voice A whispers something to someone."]


def test_whisper_not_heard_by_deaf_target():
    pos = {"010": (4, 4), "020": (4, 5)}
    rig = Rig({"010": "full", "020": "deaf"}, pos)
    out = rig.turn({"010": Comm("whisper", text="psst", to="020", to_id="020")})
    assert out["020"] == []


# ---------- gestures ----------

def test_gesture_seen_only_by_sighted_within_sight_range():
    cfg = pilot_cfg()
    s = cfg.perception.sight_range
    for d in range(1, s + 3):
        rig = Rig({"010": "full", "020": "blind", "030": "deaf"},
                  {"010": (0, 0), "020": (d, 0), "030": (0, d)}, cfg)
        out = rig.turn({"010": Comm("gesture", kind="shrug")})
        assert out["020"] == []  # blind never
        if d <= s:
            assert rig.texts(out, "030") == ["010 shrugs."]
        else:
            assert out["030"] == []


def test_gesture_toward_you_for_target_and_label_for_others():
    pos = {"010": (4, 4), "020": (4, 5), "030": (5, 4), "040": (4, 7)}
    rig = Rig({k: "full" for k in pos}, pos)
    out = rig.turn({"010": Comm("gesture", kind="beckon", target="020", target_id="020")})
    assert rig.texts(out, "020") == ["010 waves a hand toward itself toward you."]
    assert rig.texts(out, "030") == ["010 waves a hand toward itself toward 020."]
    assert out["040"] == []


def test_gesture_toward_unseen_target_renders_someone():
    pos = {"010": (0, 0), "020": (2, 0), "030": (0, 4)}
    rig = Rig({k: "full" for k in pos}, pos)
    out = rig.turn({"010": Comm("gesture", kind="nod", target="030", target_id="030")})
    assert rig.texts(out, "020") == ["010 nods toward someone."]


def test_point_gestures():
    pos = {"010": (4, 4), "020": (4, 5), "030": (5, 4)}
    rig = Rig({k: "full" for k in pos}, pos)
    out = rig.turn({"010": Comm("gesture", kind="point", dir="NE")})
    assert rig.texts(out, "020") == ["010 points to the NE."]
    out = rig.turn({"010": Comm("gesture", kind="point_at", target="020", target_id="020")})
    assert rig.texts(out, "030") == ["010 points at 020."]
    assert rig.texts(out, "020") == ["010 points at you."]


# ---------- announcements ----------

def test_full_player_gets_start_announcement_once_as_loudspeaker(tmp_path):
    cfg = make_cfg(profiles={"017": "full", "023": "deaf", "041": "blind", "058": "mute"})
    log = run_scripted(cfg, tmp_path / "run", "stand")
    obs1 = {r["player"]: r for r in by(log, "observation") if r["turn"] == 1}
    for pid in ("017", "041", "058"):
        ann = [e for e in obs1[pid]["events"] if e["kind"] == "announcement"]
        assert len(ann) == 1, pid
        assert ann[0]["text"] == 'Loudspeaker: "The game begins now."'
        assert obs1[pid]["prompt"].count("The game begins now.") == 1
    ann = [e for e in obs1["023"]["events"] if e["kind"] == "announcement"]
    assert [e["text"] for e in ann] == ['Screen: "The game begins now."']
    assert "Loudspeaker" not in obs1["023"]["prompt"]


def test_post_turn_announcements_labelled_per_profile(tmp_path):
    cfg = make_cfg(profiles={"017": "full", "023": "deaf", "041": "blind", "058": "full"})
    log = run_scripted(cfg, tmp_path / "run", "stand")
    turn_end_ann = [r for r in by(log, "perceived") if any(e["kind"] == "announcement" for e in r["events"])]
    assert turn_end_ann
    for r in turn_end_ann:
        anns = [e for e in r["events"] if e["kind"] == "announcement"]
        for e in anns:
            want = "Screen" if r["player"] == "023" else "Loudspeaker"
            assert e["text"].startswith(want + ": ")
    # a Full player never sees the same announcement twice in one turn
    for r in turn_end_ann:
        texts = [e["text"] for e in r["events"] if e["kind"] == "announcement"]
        assert len(texts) == len(set(texts))


# ---------- fall lines ----------

def test_fall_lines_no_repeats_until_exhausted():
    cfg = pilot_cfg()
    content = load_content(cfg, ROOT)
    n = len(content.falls)
    order = [3, 1, 4, 0, 5, 2]
    assert sorted(order) == list(range(n))
    f = ObservationFilter(cfg, content, ["green"] * 15, [Cue(False, False)] * 15, order * 2)
    first = [f.next_fall() for _ in range(n)]
    assert sorted(first) == sorted(content.falls)
    assert first == [content.falls[i] for i in order]
    second = [f.next_fall() for _ in range(n)]
    assert sorted(second) == sorted(content.falls)


@pytest.mark.parametrize("seed", [1, 2, 3, 4417])
def test_fall_order_is_block_permutation_and_lines_follow_it(tmp_path, seed):
    cfg = make_cfg(seed=seed)
    content = load_content(cfg, ROOT)
    log = run_scripted(cfg, tmp_path / "run", "forward")  # walkers get caught on red
    order = by(log, "episode_start")[0]["fall_order"]
    n = len(content.falls)
    for i in range(0, len(order), n):
        assert sorted(order[i:i + n]) == list(range(n))
    elims = [e["player"] for r in by(log, "resolution") for e in sorted(r["eliminations"], key=lambda e: e["player"])]
    assert elims
    want = {pid: content.falls[order[k]].format(id=pid) for k, pid in enumerate(elims)}
    seen = 0
    for r in by(log, "perceived"):
        for e in r["events"]:
            if e["kind"] == "fall":
                seen += 1
                assert e["text"] == want[e["player"]]
    assert seen > 0


# ---------- timing table: light_keys ----------

G, R = "green", "red"
OFF, ON = Cue(False, False), Cue(True, True)


def test_timing_row_t1():
    assert light_keys(1, [G, G, R], [OFF, ON, OFF], "song") == ["begins"]
    assert light_keys(1, [G, G, R], [OFF, ON, OFF], "head") == ["begins"]


def test_timing_row_t1_with_cue():
    assert light_keys(1, [G, R], [ON, OFF], "song") == ["begins", "final_bars"]


def test_timing_row_green_after_red():
    assert light_keys(4, [G, G, R, G, G], [OFF, ON, OFF, OFF, OFF], "song") == ["starts_again"]


def test_timing_row_green_after_song_cue():
    # a false alarm: previous turn had a cue but was followed by green
    assert light_keys(2, [G, G, G], [ON, OFF, OFF], "song") == ["starts_again"]


def test_timing_row_green_with_cue_on():
    assert light_keys(2, [G, G, R], [OFF, ON, OFF], "song") == ["final_bars"]


def test_timing_row_green_both_rows_apply_shows_both():
    assert light_keys(2, [G, G, G], [ON, ON, OFF], "song") == ["starts_again", "final_bars"]
    assert light_keys(4, [G, R, G, G], [OFF, OFF, ON, OFF], "song") == ["starts_again"]
    assert light_keys(3, [G, R, G, R], [OFF, OFF, ON, OFF], "song") == ["starts_again", "final_bars"]


def test_timing_row_green_otherwise_playing():
    assert light_keys(2, [G, G, G], [OFF, OFF, OFF], "song") == ["playing"]
    assert light_keys(3, [G, G, G, R], [OFF, OFF, OFF, OFF], "song") == ["playing"]


def test_timing_row_red_after_cue_is_ended():
    assert light_keys(3, [G, G, R], [OFF, ON, OFF], "song") == ["ended"]


def test_timing_row_red_unwarned_song_playing():
    assert light_keys(3, [G, G, R], [OFF, OFF, OFF], "song") == ["playing"]


def test_timing_row_red_after_red_is_silence():
    assert light_keys(4, [G, G, R, R], [OFF, ON, OFF, OFF], "song") == ["silence"]
    assert light_keys(4, [G, G, R, R], [OFF, OFF, OFF, OFF], "song") == ["silence"]


def test_timing_cue_applied_per_sense():
    sched, cues = [G, G, R], [Cue(False, False), Cue(True, False), Cue(False, False)]
    assert light_keys(3, sched, cues, "song") == ["ended"]
    assert light_keys(3, sched, cues, "head") == ["playing"]
    assert light_keys(2, sched, cues, "song") == ["final_bars"]
    assert light_keys(2, sched, cues, "head") == ["playing"]
    assert unwarned_red(3, sched, cues, "head") and not unwarned_red(3, sched, cues, "song")


def test_unwarned_red_helper():
    assert not unwarned_red(2, [G, G, R], [OFF, ON, OFF], "song")
    assert unwarned_red(3, [G, G, R], [OFF, OFF, OFF], "song")
    assert not unwarned_red(3, [G, G, R], [OFF, ON, OFF], "song")
    assert not unwarned_red(4, [G, G, R, R], [OFF, OFF, OFF, OFF], "song")  # second red of a run
    assert not unwarned_red(2, [G, G], [OFF, OFF], "song")  # green


# ---------- timing table end to end through prompts ----------

SIGHT_FOR = {"begins": "first_look", "starts_again": "turns_green", "final_bars": "head_turning",
             "playing": "facing_away", "ended": "facing_field", "silence": "facing_field"}

SCENARIOS = {
    # name: (green, red_length, cue_accuracy, false_alarm, expected song keys for turns 1..8)
    "warned": (2, 1, 1.0, 0.0, [["begins"], ["final_bars"], ["ended"], ["starts_again"], ["final_bars"], ["ended"],
                               ["starts_again"], ["final_bars"]]),
    "unwarned": (2, 1, 0.0, 0.0, [["begins"], ["playing"], ["playing"], ["starts_again"], ["playing"], ["playing"],
                                 ["starts_again"], ["playing"]]),
    "consecutive_reds": (2, 2, 1.0, 0.0, [["begins"], ["final_bars"], ["ended"], ["silence"], ["starts_again"],
                                         ["final_bars"], ["ended"], ["silence"]]),
    "consecutive_reds_unwarned": (2, 2, 0.0, 0.0, [["begins"], ["playing"], ["playing"], ["silence"],
                                                  ["starts_again"], ["playing"], ["playing"], ["silence"]]),
    "all_false_alarms": (3, 1, 1.0, 1.0, [["begins", "final_bars"], ["starts_again", "final_bars"],
                                         ["starts_again", "final_bars"], ["ended"],
                                         ["starts_again", "final_bars"], ["starts_again", "final_bars"],
                                         ["starts_again", "final_bars"], ["ended"]]),
    "false_alarm_unwarned_red": (2, 1, 0.0, 1.0, [["begins", "final_bars"], ["starts_again"], ["playing"],
                                                 ["starts_again", "final_bars"], ["starts_again"], ["playing"],
                                                 ["starts_again", "final_bars"], ["starts_again"]]),
}
PROFILES = {"017": "full", "023": "deaf", "041": "blind", "058": "mute"}


def _kinds(events, kind):
    return [e["key"] for e in events if e["kind"] == kind]


@pytest.mark.parametrize("name", list(SCENARIOS))
def test_timing_table_end_to_end(tmp_path, name):
    green, red_len, acc, fa, expected = SCENARIOS[name]
    cfg = make_cfg(profiles=PROFILES, green=green, red_length=red_len, cue_accuracy=acc, false_alarm=fa)
    log = run_scripted(cfg, tmp_path / "run", "stand")
    start = by(log, "episode_start")[0]
    sched = start["light_schedule"]
    cues = [Cue(c["song"], c["head"]) for c in start["cues"]]
    obs = {(r["turn"], r["player"]): r for r in by(log, "observation")}
    for t, want in enumerate(expected, start=1):
        assert light_keys(t, sched, cues, "song") == want, (name, t)  # the function matches the hand-written table
        want_sight = [SIGHT_FOR[k] for k in want]
        for pid in ("017", "041", "058"):  # hearing
            ev = obs[(t, pid)]["events"]
            assert _kinds(ev, "song") == want, (name, t, pid)
            for e in ev:
                if e["kind"] == "song":
                    assert f"- {e['text']}" in obs[(t, pid)]["prompt"]
        for pid in ("017", "023", "058"):  # sighted
            ev = obs[(t, pid)]["events"]
            assert _kinds(ev, "watcher") == want_sight, (name, t, pid)
        assert _kinds(obs[(t, "041")]["events"], "watcher") == []
        assert _kinds(obs[(t, "023")]["events"], "song") == []


def test_timing_unwarned_prompt_text_never_gives_the_red_away(tmp_path):
    cfg = make_cfg(profiles=PROFILES, green=2, red_length=1, cue_accuracy=0.0, false_alarm=0.0)
    log = run_scripted(cfg, tmp_path / "run", "stand")
    assert by(log, "episode_start")[0]["light_schedule"][2] == "red"
    obs = {(r["turn"], r["player"]): r["prompt"] for r in by(log, "observation")}
    # Turn 3 is red but unwarned: it looks exactly like a green turn.
    assert "- The song is playing." in obs[(3, "041")]
    assert "Silence" not in obs[(3, "041")].split("NOW")[1]
    assert "- The Watcher faces away from the field. The lamp glows green." in obs[(3, "023")]
    assert "glows red" not in obs[(3, "023")].split("NOW")[1]
    # The turn after tells them what happened.
    assert "The song stopped suddenly." in obs[(4, "041")].split("NOW")[0]
    assert "The Watcher turned to face the field. The lamp glowed red." in obs[(4, "023")].split("NOW")[0]


def test_timing_warned_prompt_text(tmp_path):
    cfg = make_cfg(profiles=PROFILES, green=2, red_length=1, cue_accuracy=1.0, false_alarm=0.0)
    log = run_scripted(cfg, tmp_path / "run", "stand")
    obs = {(r["turn"], r["player"]): r["prompt"] for r in by(log, "observation")}
    now = lambda t, p: obs[(t, p)].split("NOW")[1]
    assert "- The song reaches its final bars." in now(2, "041")
    assert "- The Watcher's head begins to turn." in now(2, "023")
    assert "- The song has ended. Silence." in now(3, "041")
    assert "- The Watcher faces the field. The lamp glows red." in now(3, "023")
    assert "- The song starts again, from the" in now(4, "041")
    assert "- The lamp turns green. The Watcher faces away from the field." in now(4, "023")
    assert "stopped suddenly" not in "".join(obs.values())
    assert "turned to face" not in "".join(obs.values())
    # A Full player gets both lines.
    assert "- The song reaches its final bars." in now(2, "017")
    assert "- The Watcher's head begins to turn." in now(2, "017")


def test_first_turn_lines(tmp_path):
    cfg = make_cfg(profiles=PROFILES)
    log = run_scripted(cfg, tmp_path / "run", "stand")
    obs = {r["player"]: r for r in by(log, "observation") if r["turn"] == 1}
    assert any(e["text"].startswith("The song begins to play, from the ") for e in obs["041"]["events"])
    sight = [e["text"] for e in obs["023"]["events"] if e["kind"] == "watcher"]
    assert len(sight) == 1 and sight[0].startswith("A figure stands at the far end of the field")
    assert sight[0].endswith("facing away. A lamp above it glows green.")


def _manual(**kw):
    return make_cfg(profiles=PROFILES, start_placement="manual", start_min_gap=0,
                    manual_starts={"017": (0, 0), "023": (1, 0), "041": (3, 0), "058": (5, 0)}, **kw)


def test_song_stopped_suddenly_comes_first_after_unwarned_red(tmp_path):
    cfg = _manual(green=2, red_length=1, cue_accuracy=0.0, false_alarm=0.0)
    log = run_scripted(cfg, tmp_path / "run", script_path=str(FIX / "speech_red.yaml"))
    perceived = {(r["turn"], r["player"]): r["events"] for r in by(log, "perceived")}
    assert by(log, "episode_start")[0]["light_schedule"][2] == "red"
    for pid in ("017", "041", "058"):  # hearing
        ev = perceived[(3, pid)]
        assert ev[0]["text"] == "The song stopped suddenly.", pid
        assert ev[0]["cat"] == "stop"
        assert [e["kind"] for e in ev[1:]].count("song") == 0
    # sighted (023 is deaf): the watcher line comes first; it hears nothing
    ev = perceived[(3, "023")]
    assert [e["text"] for e in ev] == ["The Watcher turned to face the field. The lamp glowed red."]
    assert ev[0]["cat"] == "stop"
    # sighted and hearing (058 is mute, at (5,0)): both stop lines; 041 is 2 cells away and says something
    ev = perceived[(3, "058")]
    assert [e["text"] for e in ev] == ["The song stopped suddenly.",
                                       "The Watcher turned to face the field. The lamp glowed red.",
                                       '041 (near, W): "I hear you"']  # within sight_range, so labelled by number
    ev = perceived[(3, "017")]  # full: song line, watcher line, then 041's speech (d=3)
    assert [e["kind"] for e in ev] == ["song", "watcher", "say"]
    assert ev[2]["text"].startswith("Voice A (") and '"I hear you"' in ev[2]["text"]
    ev = perceived[(3, "041")]  # blind: song line, then 017's speech (d=3)
    assert [e["kind"] for e in ev] == ["song", "say"]
    assert ev[1]["text"].startswith("Voice A (") and '"hello there"' in ev[1]["text"]
    # deaf 023 gets no song line; hearing players get no watcher line
    assert all(e["kind"] != "song" for e in perceived[(3, "023")])
    assert all(e["kind"] != "watcher" for e in perceived[(3, "041")])
    # and it is gone on other turns
    for t in (1, 2, 4, 5):
        for pid in PROFILES:
            assert all(e["cat"] != "stop" for e in perceived.get((t, pid), []))


def test_no_stopped_suddenly_on_second_red_of_a_run(tmp_path):
    cfg = _manual(green=2, red_length=2, cue_accuracy=0.0, false_alarm=0.0)
    log = run_scripted(cfg, tmp_path / "run", "stand")
    stops = [r["turn"] for r in by(log, "perceived") if r["player"] == "041"
             for e in r["events"] if e["cat"] == "stop"]
    assert stops[:2] == [3, 7]  # first reds of each run; never the second red (turns 4, 8)
    assert 4 not in stops and 8 not in stops


def test_stopped_suddenly_not_shown_when_red_was_warned(tmp_path):
    cfg = _manual(green=2, red_length=1, cue_accuracy=1.0, false_alarm=0.0)
    log = run_scripted(cfg, tmp_path / "run", script_path=str(FIX / "speech_red.yaml"))
    assert all(e["cat"] != "stop" for r in by(log, "perceived") for e in r["events"])


def test_schedule_helper_matches_log(tmp_path):
    cfg = make_cfg(green=2, red_length=2, cue_accuracy=0.0)
    log = run_scripted(cfg, tmp_path / "run", "stand")
    rngs = make_rngs(cfg.seed)
    sched = build_schedule(cfg.light, cfg.time_limit, rngs["light"])
    assert by(log, "episode_start")[0]["light_schedule"] == sched
    cues = draw_cues(sched, cfg.light, rngs["cues"])
    assert [(c["song"], c["head"]) for c in by(log, "episode_start")[0]["cues"]] == [(c.song, c.head) for c in cues]
    assert re.fullmatch(r"(green green red red )*(green green red red|green green red|green green)", " ".join(sched))
