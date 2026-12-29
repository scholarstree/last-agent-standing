"""No lamp: only the song and the Watcher's head (docs/decisions.md 62)."""
from __future__ import annotations

from helpers import ROOT, run_scripted
from las.config import check_config, load_episode

CFG = load_episode(ROOT / "config" / "archive" / "pilot-17.yaml")


def test_no_lamp_anywhere_a_player_reads(tmp_path):
    assert check_config(CFG, ROOT) == []
    cfg = CFG.model_copy(update={"health": CFG.health.model_copy(update={"roster_file": None})})
    log = run_scripted(cfg, tmp_path / "run", "random")
    texts = [r["prompt"] for r in log if r["type"] == "observation"]
    texts += [(tmp_path / "run" / "players" / c.id / "system.txt").read_text() for c in cfg.cast]
    assert texts and not any("lamp" in t.lower() for t in texts)
    joined = "\n".join(texts)
    assert "A giant doll stands at the far end" in joined and "The doll's head begins to turn." in joined
    assert "Watcher" not in joined
