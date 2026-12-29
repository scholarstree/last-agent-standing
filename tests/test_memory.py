"""End-of-game memory and the budget Summarizer (spec sections 14 Budget, 15)."""
from __future__ import annotations

import asyncio

from helpers import ROOT, pilot_cfg, run_scripted
from las.content import load_content
from las.memory import _unwrap
from las.model import Player
from las.prompts import PromptBuilder, TurnBlock, system_prompt


def test_unwrap_nested_json():
    assert _unwrap('{"recap": "{\\"recap\\": \\"hi\\"}"}', "recap") == "hi"
    assert _unwrap("plain text", "recap") == "plain text"
    assert _unwrap("{not json", "recap") == "{not json"


def test_budget_summarizer_called_once_per_turn_and_cut_is_monotonic():
    cfg = pilot_cfg()
    cfg = cfg.model_copy(update={"prompt": cfg.prompt.model_copy(update={"budget_tokens": 1200})})
    content = load_content(cfg, ROOT)
    calls = []

    async def summarize(pid, blocks, rendered):
        calls.append(len(blocks))
        return "short summary"

    pb = PromptBuilder(cfg, content, summarize)
    p = Player("041", "blind", "m", "personas/margaret.md", (3, 4), 4)
    system = system_prompt(p, cfg, content)
    history: list[TurnBlock] = []
    cuts = []
    for t in range(1, 16):
        before = len(calls)
        text, info = asyncio.run(pb.turn_prompt(p, t, history, ["The song is playing."], system))
        assert len(calls) - before <= 1
        assert not info["over_budget"]
        cuts.append(info["summarized_blocks"])
        history.append(TurnBlock(t, ["The song is playing."], "You stood still. You thought: \"" + "x" * 300 + "\"",
                                 ['Voice A (near, E): "hello there"']))
    assert cuts == sorted(cuts) and cuts[-1] > 0


def test_crossers_get_memory_files(tmp_path):
    log = run_scripted(pilot_cfg(), tmp_path / "run", "oracle")
    for pid in ("017", "023", "041", "058"):
        assert (tmp_path / "run" / "players" / pid / "recap.md").is_file()
        assert (tmp_path / "run" / "players" / pid / "memory.md").is_file()
    kinds = sorted((r["player"], r["kind"]) for r in log if r["type"] == "memory_call")
    assert kinds == sorted((pid, k) for pid in ("017", "023", "041", "058") for k in ("recap", "memory"))


def test_eliminated_players_write_no_memory(tmp_path):
    run_scripted(pilot_cfg(), tmp_path / "run", "forward")
    assert not list((tmp_path / "run" / "players").glob("*/recap.md"))


def test_player_writes_its_own_recap_and_summary(tmp_path):
    import asyncio
    from las.config import load_episode
    from las.content import load_content
    from las.memory import MemoryWriter
    from las.prompts import TurnBlock
    from las.log import GameLog

    cfg = load_episode(ROOT / "config" / "archive" / "pilot-49.yaml")
    calls = []

    class P:
        name = "fake"

        async def call(self, sys_path, prompt, schema, model):
            calls.append((sys_path, prompt, model))
            from las.providers.base import CallResult
            return CallResult(True, {"recap": "I remember the shots."}, False, None, None, 0.0, 1, 0, "")

    run = tmp_path / "run"
    run.mkdir()
    log = GameLog(run / "log.jsonl")
    mw = MemoryWriter(cfg, load_content(cfg, ROOT), ROOT, run, P(), log)
    sys_path = run / "sys.txt"
    sys_path.write_text("PERSONA", encoding="utf-8")
    mw.players["009"] = (sys_path, "claude-haiku-5-5")
    out = asyncio.run(mw.budget_summary("009", [TurnBlock(1, [], "x", []), TurnBlock(2, [], "y", [])], "HISTORY"))
    assert out == "I remember the shots."
    assert calls[0][0] == sys_path and calls[0][2] == "claude-haiku-5-5"
    assert "Your memory of turns 1 to 2 is fading" in calls[0][1] and calls[0][1].startswith("HISTORY")
    (run / "players" / "009").mkdir(parents=True)
    asyncio.run(mw.write_recap(5, "009", "ALL"))
    assert calls[1][0] == sys_path and "The game is over. In your own words" in calls[1][1]
