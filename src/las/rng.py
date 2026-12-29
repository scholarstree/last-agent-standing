"""All randomness comes from one seed. Child generators are derived from it in a fixed order."""
from __future__ import annotations

import random

# Order matters: never reorder or insert in the middle, or old seeds change meaning. Append only.
STREAMS = ("light", "cues", "start", "falls", "watcher", "scripted", "health", "tempo", "lobby", "strike",
           "bridge_groups", "bridge_boards", "bridge_entry",  # decisions 128
           "bridge_knock",  # decisions 130
           "marbles_pairs", "marbles_colors", "marbles_opener",  # decisions 132
           "team_pick")  # decisions 134


def make_rngs(seed: int) -> dict[str, random.Random]:
    root = random.Random(seed)
    return {name: random.Random(root.getrandbits(64)) for name in STREAMS}
