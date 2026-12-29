"""The strict reply schema: one shape per action and communication (docs/decisions.md 81)."""
from __future__ import annotations

import json
import re

from helpers import ROOT
from las.config import check_config, load_episode
from las.referee import REPLY_SCHEMA, reply_schema

CFG = load_episode(ROOT / "config" / "archive" / "pilot-34.yaml")


def _shape(s, part, type_):
    for v in s["properties"][part]["anyOf"]:
        t = v["properties"]["type"]
        if t.get("const") == type_ or type_ in t.get("enum", []):
            yield v


def test_used_only_when_on():
    assert check_config(CFG, ROOT) == [] and check_config(load_episode(ROOT / "config" / "archive" / "pilot-35.yaml"), ROOT) == []
    assert reply_schema(load_episode(ROOT / "config" / "archive" / "pilot-32.yaml"))["properties"]["action"]["type"] == "object"
    assert list(reply_schema(CFG)["properties"]) == ["feel", "think", "action", "comm"]
    assert "anyOf" not in json.dumps(REPLY_SCHEMA)


def test_every_action_requires_what_it_needs():
    s = reply_schema(CFG)
    (push,) = _shape(s, "action", "push_through")
    assert set(push["required"]) == {"type", "target", "dir"} and push["additionalProperties"] is False
    assert "push" in push["properties"]["type"]["enum"]
    (run,) = _shape(s, "action", "run")
    assert run["properties"]["cells"]["enum"] == list(range(2, CFG.movement.max_run + 1))
    (wh,) = _shape(s, "comm", "whisper")
    assert set(wh["required"]) == {"type", "to", "text"}
    point = [v for v in _shape(s, "comm", "gesture") if "point" in v["properties"]["kind"]["enum"]][0]
    assert "dir" in point["required"]


def test_targets_never_list_the_cast():
    s = json.dumps(reply_schema(CFG))
    assert not any(f'"{c.id}"' in s for c in CFG.cast)
    pat = re.compile(reply_schema(CFG)["properties"]["action"]["anyOf"][3]["properties"]["target"]["pattern"])
    for ok in ("096", "NE", "Voice A", "Voice AB"):
        assert pat.match(ok)
    for bad in ('009", "dir": "N"}, ', "player 096", "96", ""):
        assert not pat.match(bad)
