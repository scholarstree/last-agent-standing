"""The light schedule, cue draws and the timing table (spec section 7)."""
from __future__ import annotations

import random
from dataclasses import dataclass

from .config import LightCfg


def build_schedule(light: LightCfg, time_limit: int, rng: random.Random) -> list[str]:
    """schedule[t-1] is the light of turn t."""
    schedule: list[str] = []
    while len(schedule) < time_limit:
        t = len(schedule) + 1
        phase = next((ph for ph in light.phases if ph.until_turn >= t), light.phases[-1])
        lo, hi = light.opening_green if t == 1 and light.opening_green else phase.green  # decisions 126
        g = rng.randint(lo, hi)
        rl = light.red_length
        r = rl if isinstance(rl, int) else rng.randint(rl[0], rl[1])  # decisions 86: drawn only for a range
        schedule += ["green"] * g + ["red"] * r
    return schedule[:time_limit]


@dataclass(frozen=True)
class Cue:
    song: bool  # hearing cue
    head: bool  # sight cue


def draw_cues(schedule: list[str], light: LightCfg, rng: random.Random) -> list[Cue]:
    """cues[t-1] for every turn. Red turns get no cue. Drawn in turn order, song before head.

    The turn after the last turn is treated as green (nothing follows it)."""
    cues: list[Cue] = []
    # decisions 126: no false alarm in the opening green run, so its verse runs to the first red
    opening = schedule.index("red") if "red" in schedule else len(schedule)
    for i, colour in enumerate(schedule):
        if colour != "green":
            cues.append(Cue(False, False))
            continue
        nxt_red = i + 1 < len(schedule) and schedule[i + 1] == "red"
        phase = next((ph for ph in light.phases if ph.until_turn >= i + 1), light.phases[-1])
        fa = light.false_alarm if phase.false_alarm is None else phase.false_alarm  # decisions 107
        if light.opening_green and i < opening:
            fa = 0.0
        p = light.cue_accuracy if nxt_red else fa
        song = rng.random() < p
        head = rng.random() < p  # drawn even when synced, so the song cues match the unsynced run
        cues.append(Cue(song, song if light.sync_cues else head))
    return cues


# Perception keys. Hearing keys index perception.yaml `song`, sight keys index `watcher`.
SIGHT_KEY = {
    "begins": "first_look",
    "starts_again": "turns_green",
    "final_bars": "head_turning",
    "playing": "facing_away",
    "ended": "facing_field",
    "silence": "facing_field",
    "stopped_suddenly": "turned_suddenly",
}


def light_keys(t: int, schedule: list[str], cues: list[Cue], sense: str) -> list[str]:
    """Song keys a player perceives in the prompt for turn t (before acting), per the timing table.

    sense is "song" (hearing) or "head" (sight). Returns song-vocabulary keys; map with SIGHT_KEY for sight."""
    cur = schedule[t - 1]
    prev = schedule[t - 2] if t >= 2 else None
    prev_cue = getattr(cues[t - 2], sense) if t >= 2 else False
    cue = getattr(cues[t - 1], sense)
    if cur == "green":
        keys: list[str] = []
        if t == 1:
            keys.append("begins")
        elif prev == "red" or prev_cue:
            keys.append("starts_again")
        if cue:
            keys.append("final_bars")
        if not keys:
            keys.append("playing")
        return keys
    # red
    if prev == "red":
        return ["silence"]
    if prev_cue:
        return ["ended"]
    return ["playing"]  # unwarned


def song_verses(schedule: list[str], cues: list[Cue]) -> list[tuple[int, int] | None]:
    """verses[t-1] = (planned, index) for every turn the song is heard singing, else None (decisions 64).

    A verse is a run of singing turns sung as one whole line. It ends complete on a turn with a song cue
    (the final bars), or is cut on an unwarned red or the last turn; a cut verse was planned one turn longer,
    so its last heard chunk still trails off. `planned` picks the lyric (and so the tempo) from the wording."""
    T = len(schedule)
    singing = [light_keys(t, schedule, cues, "song")[0] not in ("ended", "silence") for t in range(1, T + 1)]
    verses: list[tuple[int, int] | None] = [None] * T
    i = 0
    while i < T:
        if not singing[i]:
            i += 1
            continue
        j = i
        while not cues[j].song and schedule[j] != "red" and j + 1 < T:
            j += 1
        n = j - i + 1
        planned = n if cues[j].song else n + 1
        for k in range(i, j + 1):
            verses[k] = (planned, k - i)
        i = j + 1
    return verses


def unwarned_red(t: int, schedule: list[str], cues: list[Cue], sense: str) -> bool:
    """True if turn t is red and this sense got no warning (so 'stopped suddenly' follows it)."""
    if schedule[t - 1] != "red":
        return False
    if t >= 2 and schedule[t - 2] == "red":
        return False
    return not (t >= 2 and getattr(cues[t - 2], sense))


def rough_tempo(verses: list[tuple[int, int] | None], rng: random.Random, chance: float,
                max_len: int) -> list[tuple[int, int] | None]:
    """Make the song's tempo a rough hint, not exact (decisions 95). With `chance`, a verse is sung at the tempo of
    a verse one turn longer or shorter than it really is. A longer one is rushed: it skips a phrase so the final
    words still fall on the warning turn. A shorter one is held: it sings a phrase twice. A cut verse (an unwarned
    red or the last turn) can only be planned longer, so its last heard words never sound like the end.
    One draw per verse, in turn order; nothing is drawn when chance is 0."""
    out = list(verses)
    i, T = 0, len(verses)
    while i < T:
        if verses[i] is None:
            i += 1
            continue
        planned = verses[i][0]
        j = i
        while j + 1 < T and verses[j + 1] is not None and verses[j + 1][1] == verses[j][1] + 1 \
                and verses[j + 1][0] == planned:
            j += 1
        n = j - i + 1
        complete = verses[j][1] == planned - 1
        roll = rng.random()
        if chance and roll < chance:
            longer = rng.random() < 0.5 or not complete
            new = planned + 1 if longer else planned - 1
            if complete and 2 <= new <= max_len:
                if new > n:   # rushed: the first n-1 phrases, then the final words
                    idx = list(range(n - 1)) + [new - 1]
                else:         # held: the phrase before the end is sung again
                    idx = [min(k, new - 2) for k in range(n - 1)] + [new - 1]
                out[i:j + 1] = [(new, k) for k in idx]
            elif not complete and new <= max_len:  # cut verse: a longer plan, same opening phrases
                out[i:j + 1] = [(new, k) for k in range(n)]
        i = j + 1
    return out
