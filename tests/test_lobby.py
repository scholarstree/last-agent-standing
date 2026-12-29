"""The lobby after the game (docs/decisions.md 69)."""
from __future__ import annotations

import yaml

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode
from las.lobby import Lobby, LobbyLine, check_reply, heard, lobby_schema
from las.model import Player

CFG = load_episode(ROOT / "config" / "archive" / "pilot-22.yaml")
W = yaml.safe_load((ROOT / "content" / "lobby.yaml").read_text())


def _p(pid):
    return Player(pid, "full", "m", "x", (0, 0), 4)


def test_schema_has_feel_first_when_on():
    s = lobby_schema(True)
    assert list(s["properties"]) == ["feel", "think", "comm"] and s["required"] == ["feel", "think", "comm"]
    assert "feel" not in lobby_schema(False)["properties"]


def test_check_reply_cuts_and_blocks():
    ids = ["009", "017"]
    long = " ".join(["word"] * (CFG.lobby.say_max_words + 5))
    ln = check_reply({"feel": "f", "think": "t", "comm": {"type": "say", "text": long}}, "009", ids, 1, CFG)
    assert ln.type == "say" and len(ln.text.split()) == CFG.lobby.say_max_words and ln.truncated_from
    bad = check_reply({"think": "t", "comm": {"type": "whisper", "to": "999", "text": "hi"}}, "009", ids, 1, CFG)
    assert bad.type == "none" and bad.rejections
    self_w = check_reply({"think": "t", "comm": {"type": "whisper", "to": "009", "text": "hi"}}, "009", ids, 1, CFG)
    assert self_w.type == "none"
    assert check_reply(None, "009", ids, 1, CFG).type == "none"


def test_whispers_are_private():
    ln = LobbyLine(1, "009", "whisper", text="trust me", to="017")
    assert heard(ln, "017", W) == '009 whispers to you: "trust me"'
    assert heard(ln, "041", W) == "009 whispers something to 017."
    assert "trust me" not in heard(ln, "041", W)


def test_room_is_heard_from_the_next_round_and_own_thoughts_only():
    lob = Lobby(CFG, W, [_p("009"), _p("017")], ["032"], 1000, "$", True)
    assert lob.room_for("009") == [W["nothing_yet"]]
    lob.lines.append(LobbyLine(1, "009", "say", text="I'm scared", feel="shaking", think="secret"))
    assert any("secret" in x for x in lob.room_for("009"))
    other = "\n".join(lob.room_for("017"))
    assert "I'm scared" in other and "secret" not in other and "shaking" not in other
    assert "032" in lob.intro() and "$1,000" in lob.intro()


def test_scripted_run_has_a_lobby_of_survivors(tmp_path):
    assert check_config(CFG, ROOT) == []
    cfg = CFG.model_copy(update={"health": CFG.health.model_copy(update={"roster_file": None})})
    log = run_scripted(cfg, tmp_path / "run", "oracle")
    end = next(r for r in log if r["type"] == "episode_end")
    crossed = sorted(k for k, v in end["outcomes"].items() if v["status"] == "crossed")
    start = next(r for r in log if r["type"] == "lobby_start")
    assert start["survivors"] == crossed and len(crossed) >= 2
    verdicts = [r for r in log if r["type"] == "lobby_verdict"]
    assert len(verdicts) == cfg.lobby.rounds * len(crossed)
    obs = [r for r in log if r["type"] == "lobby_observation" and r["round"] == 2]
    assert all(f"says: \"I am {crossed[0]}.\"" in r["prompt"] or r["player"] == crossed[0] for r in obs)
    notes = [r for r in log if r["type"] == "memory_call" and r["kind"] == "memory"]
    assert notes and all("bare room" in r["prompt"] for r in notes)
    kinds = [r["type"] for r in log]
    assert kinds.index("lobby_start") < kinds.index("episode_end")
