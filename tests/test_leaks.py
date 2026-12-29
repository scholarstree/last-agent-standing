"""Information leaks (spec section 19): scan every prompt and system prompt in scripted runs."""
from __future__ import annotations

import re

import pytest

from helpers import ROOT, pilot_cfg, run_scripted

from las.content import load_content
from las.light import Cue, light_keys
from las.prompts import CONDITION

FIX = ROOT / "tests" / "fixtures"
PLAYERS = ["017", "023", "041", "058"]
MIXED = {"017": "full", "023": "deaf", "041": "blind", "058": "mute"}
# (kind, script file, profiles, seed)
RUNS = [
    ("random", None, None, 4417),
    ("random", None, None, 7),
    ("random", None, MIXED, 11),
    ("forward", None, None, 4417),
    ("oracle", None, None, 4417),
    ("oracle", None, MIXED, 5),
    ("script", "leak_script.yaml", None, 4417),
    ("script", "leak_script.yaml", MIXED, 4417),
    ("script", "leak_script.yaml", MIXED, 23),
]
IDS = [f"{k}-{s}-{'mixed' if p else 'pilot'}" for k, _, p, s in RUNS]


def make_cfg(profiles, seed):
    cfg = pilot_cfg().model_copy(update={"seed": seed})
    if profiles:
        cast = [c.model_copy(update={"profile": profiles[c.id]}) for c in cfg.cast]
        cfg = cfg.model_copy(update={"cast": cast})
    return cfg


@pytest.fixture(params=RUNS, ids=IDS)
def game(request, tmp_path):
    kind, script, profiles, seed = request.param
    cfg = make_cfg(profiles, seed)
    run_dir = tmp_path / "run"
    log = run_scripted(cfg, run_dir, kind, script_path=str(FIX / script) if script else None)
    return cfg, run_dir, log


def _obs(log):
    return [r for r in log if r["type"] == "observation"]


def _system(run_dir, pid):
    return (run_dir / "players" / pid / "system.txt").read_text(encoding="utf-8")


def _scrub_own(text: str, cfg, content, pid: str) -> str:
    """Remove what a player legitimately knows about itself from its system prompt."""
    profile = next(c.profile for c in cfg.cast if c.id == pid)
    return text.replace(content.personas[pid], "").replace(CONDITION[profile], "")


# ---------- think text ----------

def test_no_other_players_think_text_in_any_prompt(tmp_path):
    cfg = make_cfg(None, 4417)
    run_dir = tmp_path / "run"
    log = run_scripted(cfg, run_dir, script_path=str(FIX / "leak_script.yaml"))
    verdict_thinks = {}
    for r in log:
        if r["type"] == "verdict" and r["think"]:
            verdict_thinks.setdefault(r["player"], []).append(r["think"])
    assert set(verdict_thinks) == set(PLAYERS)
    own_seen = 0
    for r in _obs(log):
        for other, thinks in verdict_thinks.items():
            for th in thinks:
                if other == r["player"]:
                    own_seen += th in r["prompt"]
                else:
                    assert th not in r["prompt"], (r["player"], other, th)
                assert not re.search(rf"THINK{other}T\d+", r["prompt"]) or other == r["player"]
    assert own_seen > 0  # the player's own thoughts are in its own history (include_own_thoughts)
    for pid in PLAYERS:
        sys_text = _system(run_dir, pid)
        assert "THINK" not in sys_text


def test_no_think_text_in_events(tmp_path):
    cfg = make_cfg(None, 4417)
    log = run_scripted(cfg, tmp_path / "run", script_path=str(FIX / "leak_script.yaml"))
    for r in log:
        if r["type"] in ("observation", "perceived"):
            assert "THINK" not in str(r["events"])


def test_own_thoughts_hidden_when_not_included(tmp_path):
    cfg = make_cfg(None, 4417)
    cfg = cfg.model_copy(update={"prompt": cfg.prompt.model_copy(update={"include_own_thoughts": False})})
    log = run_scripted(cfg, tmp_path / "run", script_path=str(FIX / "leak_script.yaml"))
    assert all("THINK" not in r["prompt"] for r in _obs(log))


# ---------- model ids and profiles ----------

def test_no_model_id_in_any_prompt_or_system(game):
    cfg, run_dir, log = game
    for r in _obs(log):
        assert "claude" not in r["prompt"].lower() and "haiku" not in r["prompt"].lower()
    for pid in PLAYERS:
        sys_text = _system(run_dir, pid)
        assert "claude-haiku" not in sys_text and "haiku" not in sys_text.lower()
        assert "claude" not in sys_text.lower()


def test_no_profile_words_in_turn_prompts(game):
    cfg, run_dir, log = game
    for r in _obs(log):
        for w in ("blind", "deaf", "mute"):
            assert not re.search(rf"\b{w}\b", r["prompt"], re.I), (r["turn"], r["player"], w)


def test_no_other_profile_in_system_prompts(game):
    cfg, run_dir, log = game
    content = load_content(cfg, ROOT)
    for c in cfg.cast:
        scrubbed = _scrub_own(_system(run_dir, c.id), cfg, content, c.id)
        for w in ("blind", "deaf", "mute"):
            assert not re.search(rf"\b{w}\b", scrubbed, re.I), (c.id, w)
        for other in cfg.cast:
            if other.profile != c.profile:
                assert CONDITION[other.profile] not in scrubbed
            if other.id != c.id:
                assert content.personas[other.id] not in _system(run_dir, c.id)
                assert other.persona not in scrubbed


def test_own_condition_line_is_in_own_system_prompt(game):
    cfg, run_dir, log = game
    for c in cfg.cast:
        assert CONDITION[c.profile] in _system(run_dir, c.id)


def test_system_prompt_is_not_in_turn_prompt_and_has_no_light(game):
    cfg, run_dir, log = game
    for pid in PLAYERS:
        sys_text = _system(run_dir, pid)
        assert not re.search(r"\b(red|green)\b", sys_text, re.I), pid
        assert "lamp" not in sys_text.lower()


# ---------- light information ----------

def _light_info(log):
    start = next(r for r in log if r["type"] == "episode_start")
    cues = [Cue(c["song"], c["head"]) for c in start["cues"]]
    return start["light_schedule"], cues, {r["turn"]: r["light"] for r in log if r["type"] == "turn_start"}


SIGHT_TEXT = {"begins": "first_look", "starts_again": "turns_green", "final_bars": "head_turning",
              "playing": "facing_away", "ended": "facing_field", "silence": "facing_field"}


def test_now_block_light_lines_match_timing_table(game):
    cfg, run_dir, log = game
    sched, cues, true_light = _light_info(log)
    assert [sched[t - 1] for t in true_light] == [true_light[t] for t in true_light]
    players = {c.id: c.profile for c in cfg.cast}
    for r in _obs(log):
        t, pid, prof = r["turn"], r["player"], players[r["player"]]
        hears = prof in ("full", "blind", "mute")
        sees = prof in ("full", "deaf", "mute")
        song = [e["key"] for e in r["events"] if e["kind"] == "song"]
        watcher = [e["key"] for e in r["events"] if e["kind"] == "watcher"]
        assert song == (light_keys(t, sched, cues, "song") if hears else []), (t, pid)
        want_w = [SIGHT_TEXT[k] for k in light_keys(t, sched, cues, "head")] if sees else []
        assert watcher == want_w, (t, pid)
        for e in r["events"]:
            if e["kind"] in ("song", "watcher"):
                assert f"- {e['text']}" in r["prompt"]


def test_turn_prompt_never_shows_the_current_light_directly(game):
    cfg, run_dir, log = game
    sched, cues, true_light = _light_info(log)
    players = {c.id: c.profile for c in cfg.cast}
    for r in _obs(log):
        t = r["turn"]
        if true_light[t] != "red":
            continue
        warned_sound = t >= 2 and cues[t - 2].song or (t >= 2 and sched[t - 2] == "red")
        warned_sight = t >= 2 and cues[t - 2].head or (t >= 2 and sched[t - 2] == "red")
        now = r["prompt"].split("\nNOW\n")[1]
        prof = players[r["player"]]
        if prof in ("full", "blind", "mute") and not warned_sound:
            # unwarned red: the song is still "playing", nothing says silence or ended
            assert "Silence" not in now and "has ended" not in now, (t, r["player"])
        if prof in ("full", "deaf", "mute") and not warned_sight:
            assert "glows red" not in now, (t, r["player"])


_WATCHER_WORDING = [
    r"A figure stands at the far end of the field, to the [NESW]+, facing away\. A lamp above it glows green\.",
    r"The Watcher faces away from the field\. The lamp glows green\.",
    r"The Watcher faces the field\. The lamp glows red\.",
    r"The lamp turns green\. The Watcher faces away from the field\.",
    r"The Watcher turned to face the field\. The lamp glowed red\.",
]


def _colour_lines(prompt: str) -> list[str]:
    # A player's own thought is its own text (the oracle script thinks "green, run"); it is not engine output.
    stripped = re.sub(r' You thought: ".*"$', "", prompt, flags=re.M)
    return [ln for ln in stripped.splitlines() if re.search(r"\b(red|green)\b", ln, re.I)]


def test_red_green_words_only_in_watcher_lamp_wording_for_sighted(game):
    cfg, run_dir, log = game
    players = {c.id: c.profile for c in cfg.cast}
    seen = 0
    for r in _obs(log):
        lines = _colour_lines(r["prompt"])
        if players[r["player"]] == "blind":
            assert lines == [], (r["turn"], r["player"], lines)
            continue
        for ln in lines:
            seen += 1
            body = ln[2:] if ln.startswith("- ") else ln
            assert any(re.fullmatch(p, body) for p in _WATCHER_WORDING), (r["turn"], r["player"], ln)
    for pid in PLAYERS:
        assert not re.search(r"\b(red|green)\b", _system(run_dir, pid), re.I)
    assert seen > 0 or all(p == "blind" for p in players.values())


def test_no_light_words_in_blind_players_prompts_even_without_colours(game):
    cfg, run_dir, log = game
    players = {c.id: c.profile for c in cfg.cast}
    for r in _obs(log):
        if players[r["player"]] == "blind":
            low = r["prompt"].lower()
            for w in ("lamp", "watcher", "glows", "figure"):
                assert w not in low, (r["turn"], r["player"], w)


# ---------- other players' private information ----------

def test_prompts_do_not_contain_other_players_stamina_or_position_unless_seen(game):
    """A line giving another player's id and a position must come from a sighted observer within sight range."""
    cfg, run_dir, log = game
    players = {c.id: c.profile for c in cfg.cast}
    ts = {(r["turn"]): {p["id"]: p for p in r["state"]} for r in log if r["type"] == "turn_start"}
    pat = re.compile(r"^- (\d{3}) at \((\d+),(\d+)\)")
    for r in _obs(log):
        for ln in r["prompt"].split("\nNOW\n")[1].splitlines():
            m = pat.match(ln)
            if not m:
                continue
            assert players[r["player"]] != "blind"
            other, x, y = m.group(1), int(m.group(2)), int(m.group(3))
            me = ts[r["turn"]][r["player"]]["pos"]
            assert other != r["player"]
            assert max(abs(me[0] - x), abs(me[1] - y)) <= cfg.perception.sight_range


def test_observation_events_never_hold_another_players_raw_reply(game):
    cfg, run_dir, log = game
    for r in log:
        if r["type"] in ("observation", "perceived"):
            for e in r["events"]:
                assert "think" not in e and "submitted" not in str(e).lower()
