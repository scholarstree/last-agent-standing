"""The Observation filter: who perceives what, labels, voice tags and the exact wording (spec sections 7, 12, 13).

Every perceived line is a dict {cat, kind, text, ...data}. `cat` orders a turn's resolved events:
stop, speech, sight, touch, sound, announce (docs/decisions.md 18). Pre-action lines use cat "now".
"""
from __future__ import annotations

from .config import EpisodeConfig
from .content import Content
from .field import watcher_pos
from .geometry import OPPOSITE, Pos, band, blocks_sight, direction, king
from .light import SIGHT_KEY, Cue, light_keys, song_verses, rough_tempo, unwarned_red
from .model import GameState, Player, Verdict
from .prompts import health_pct

SHOT_CAUSE_ORDER = ("say", "shout", "gesture", "push_attempt", "pushed", "moved",
                    "hit", "strike", "pulled", "swapped", "fell")  # hit and the last three: decisions 83; strike: 114
POST_ORDER = ("stop", "speech", "sight", "touch", "sound", "announce")
TAG_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"


class ObservationFilter:
    def __init__(self, cfg: EpisodeConfig, content: Content, schedule: list[str], cues: list[Cue],
                 fall_order: list[int], tempo_rng=None):
        self.cfg = cfg
        self.c = content
        self.schedule = schedule
        self.cues = cues
        self.fall_order = list(fall_order)
        self._fall_i = 0
        self.watcher = watcher_pos(cfg)
        # observer id -> {source id -> tag}
        self.tags: dict[str, dict[str, str]] = {p.id: {} for p in cfg.cast}
        self.verses = song_verses(schedule, cues) if cfg.perception.lyrics else None
        if self.verses and cfg.perception.tempo_noise and tempo_rng is not None:  # decisions 95
            self.verses = rough_tempo(self.verses, tempo_rng, cfg.perception.tempo_noise,
                                      max(int(k) for k in content.perception["lyrics"]))
        self._blockers: set[Pos] = set()  # standing bodies that block sight right now (perception.vision)
        missing = [k for k in cfg.prompt.react if k not in content.perception.get("reactions", {})
                   or k not in content.wording["self"].get("reacted", {})]
        if missing:
            raise ValueError(f"no wording for reactions {missing}")
        if cfg.rules.strike:  # decisions 114
            g, sc = content.perception.get("ground", {}), content.perception.get("shot_cause", {})
            gaps = [k for k in ("seen_strike", "you_strike", "strike_failed", "fall_struck") if k not in g]
            gaps += [k for k in ("strike", "you_strike") if k not in sc]
            if gaps:
                raise ValueError(f"{cfg.perception_wording_file}: rules.strike needs wording {gaps}")
        if self.verses:
            lyrics = content.perception.get("lyrics", {})
            for planned in sorted({v[0] for v in self.verses if v}):
                if len(lyrics.get(planned, [])) != planned:
                    raise ValueError(f"{cfg.perception_wording_file}: lyrics needs a {planned}-chunk verse "
                                     f"under key {planned}")

    # ---- labels and voice tags ----

    def voice_tags(self, observer: str) -> dict[str, str]:
        """tag -> player id, for the Referee."""
        return {tag: pid for pid, tag in self.tags[observer].items()}

    def _tag(self, observer: str, source: str) -> str:
        t = self.tags[observer]
        if source not in t:
            i = len(t)
            t[source] = "Voice " + (TAG_LETTERS[i] if i < 26 else f"{TAG_LETTERS[i // 26 - 1]}{TAG_LETTERS[i % 26]}")
        return t[source]

    def _sees_at(self, obs_pos: Pos, src_pos: Pos) -> bool:
        """In sight range and, with perception.vision occlusion, not hidden by a standing body (decisions 88)."""
        if king(obs_pos, src_pos) > self.cfg.perception.sight_range:
            return False
        v = self.cfg.perception.vision
        if v is None or not v.occlusion or not self._blockers:
            return True
        return not any(b != obs_pos and b != src_pos and blocks_sight(obs_pos, src_pos, b, v.body_radius)
                       for b in self._blockers)

    def _can_see(self, obs: Player, obs_pos: Pos, src_pos: Pos) -> bool:
        return obs.sees and self._sees_at(obs_pos, src_pos)

    def _voice_label(self, obs: Player, obs_pos: Pos, src: str, src_pos: Pos) -> str:
        if self.cfg.perception.name_speakers:  # decisions 104: every listener knows who spoke
            return src
        return src if self._can_see(obs, obs_pos, src_pos) else self._tag(obs.id, src)

    def _seen_label(self, obs: Player, obs_pos: Pos, src: str, src_pos: Pos) -> str:
        if src == obs.id:
            return self.c.wording["you"]
        return src if self._can_see(obs, obs_pos, src_pos) else self.c.wording["someone"]

    def _bump_text(self, obs: Player, obs_pos: Pos, m: dict, end_pos: dict) -> str:
        """With perception.bump_detail: who was in the way, or who stepped into the same cell (decisions 74)."""
        if m.get("push_through"):
            return self._p("touch", "push_through_blocked")
        if self.cfg.perception.bump_detail:
            if m.get("blocked_by"):
                b = m["blocked_by"]
                return self._p("touch", "bumped_player", dir=m["dir"], who=self._seen_label(obs, obs_pos, b, end_pos[b]))
            if m.get("clash_with"):
                who = " and ".join(self._seen_label(obs, obs_pos, o, end_pos[o]) for o in m["clash_with"])
                x, y = m["clash_cell"]
                return self._p("touch", "bumped_clash", who=who, x=x, y=y)
        return self._p("touch", "bumped", dir=m["dir"])

    # ---- wording helpers ----

    def _p(self, group: str, key: str, **kw) -> str:
        return self.c.perception[group][key].format(**kw)

    def _announce(self, obs: Player, text: str) -> str:
        w = self.c.wording
        label = w["announce_label"]["loudspeaker" if obs.hears else "screen"]
        return w["announce_line"].format(label=label, text=text)

    def _stamina_word(self, s: int) -> str | None:
        vis = self.cfg.perception.stamina_visibility
        if vis == "hidden":
            return None
        if vis == "exact":
            return self.c.wording["stamina_exact"].format(s=s)
        for name, (lo, hi) in self.cfg.perception.stamina_bands.items():
            if lo <= s <= hi:
                return name
        return list(self.cfg.perception.stamina_bands)[-1]

    def _health_word(self, h: int | None) -> str | None:
        hp = self.cfg.health
        if hp is None or h is None or hp.visibility == "hidden":
            return None
        pct = health_pct(h, hp.max)
        if hp.visibility == "exact":
            return self.c.wording["health_exact"].format(h=pct)
        for name, (lo, hi) in hp.bands.items():
            if lo <= pct <= hi:
                return name
        return list(hp.bands)[-1]

    # ---- before acting: the NOW block ----

    def now_lines(self, obs: Player, state: GameState, turn: int, moved_last: dict[str, bool],
                  start_announcements: list[dict]) -> list[dict]:
        out: list[dict] = []
        for a in start_announcements:
            if obs.hears or obs.sees:
                out.append({"cat": "now", "kind": "announcement", "announce": a["kind"],
                            "text": self._announce(obs, a["text"])})
        if obs.down > 0:  # decisions 83
            out.append({"cat": "now", "kind": "down", "text": self._p("ground", "you_down")})
        wdir = direction(obs.pos, self.watcher)
        verse = self.verses[turn - 1] if self.verses else None
        if obs.hears and verse:
            planned, idx = verse
            words = self.c.perception["lyrics"][planned][idx]
            out.append({"cat": "now", "kind": "song", "key": "sung", "verse": planned, "chunk": idx,
                        "words": words, "text": self._p("song", "sung", dir=wdir, words=words)})
        elif obs.hears:
            for k in light_keys(turn, self.schedule, self.cues, "song"):
                out.append({"cat": "now", "kind": "song", "key": k, "text": self._p("song", k, dir=wdir)})
        if obs.sees:
            hk = light_keys(turn, self.schedule, self.cues, "head")
            if self.cfg.perception.turn1_merge and hk == ["begins", "final_bars"]:
                hk = ["begins_turning"]  # decisions 94: one line, not "faces away" and "turned sideways" together
            for k in hk:
                sk = SIGHT_KEY.get(k, "first_look_turning")
                out.append({"cat": "now", "kind": "watcher", "key": sk, "text": self._p("watcher", sk, dir=wdir)})
            if self.cfg.field.finish == "line":
                r = self.cfg.field.line_after_row
                out.append({"cat": "now", "kind": "line", "text": self._p("field", "line", a=r, b=r + 1)})
            if self.cfg.announcements.timer == "screen":
                n = self.cfg.time_limit - turn + 1  # turns left, this one included
                key = "timer_one" if n == 1 else "timer"
                out.append({"cat": "now", "kind": "timer", "n": n, "text": self._p("screen", key, n=n)})
            V = self.cfg.perception.vision
            self._blockers = {p.pos for p in state.on_field() if not p.down} if V else set()
            far: dict[str, int] = {}
            for other in state.on_field():
                if other.id == obs.id:
                    continue
                if not self._can_see(obs, obs.pos, other.pos):
                    if V and V.far_counts and king(obs.pos, other.pos) > self.cfg.perception.sight_range:
                        far[direction(obs.pos, other.pos)] = far.get(direction(obs.pos, other.pos), 0) + 1
                    continue
                moved = self.c.wording["sight_moved" if moved_last.get(other.id) else "sight_stood"]
                st = self._stamina_word(other.stamina)
                hw = self._health_word(other.health)
                if V and king(obs.pos, other.pos) > V.detail_range:
                    hw = None  # too far to tell how hurt they are
                x, y = other.pos
                w = self.c.wording
                if hw is not None:
                    key = "sight_player_hidden_stamina_health" if st is None else "sight_player_health"
                    text = w[key].format(id=other.id, x=x, y=y, stamina=st, health=hw, moved=moved)
                elif st is None:
                    text = w["sight_player_hidden_stamina"].format(id=other.id, x=x, y=y, moved=moved)
                else:
                    text = self._p("sight", "player", id=other.id, x=x, y=y, stamina=st, moved=moved)
                line = {"cat": "now", "kind": "player", "player": other.id, "pos": [x, y],
                        "stamina": st, "moved": bool(moved_last.get(other.id)), "text": text}
                if hw is not None:
                    line["health"] = hw
                out.append(line)
                if other.down > 0:  # decisions 83
                    out.append({"cat": "now", "kind": "down_other", "player": other.id,
                                "text": self._p("ground", "seen_down", id=other.id, x=x, y=y)})
            if far:  # decisions 88: beyond sight range, only how many and where
                order = ("N", "NE", "E", "SE", "S", "SW", "W", "NW")
                vw = self.c.perception["vision"]
                parts = [vw["far_one" if far[d] == 1 else "far_many"].format(n=far[d], dir=d) for d in order if d in far]
                out.append({"cat": "now", "kind": "far", "counts": {d: far[d] for d in order if d in far},
                            "text": vw["far"].format(parts=vw["joiner"].join(parts))})
        return out

    # ---- after resolution: each player's events for turn k ----

    def next_fall(self) -> str:
        idx = self.fall_order[self._fall_i % len(self.fall_order)]
        self._fall_i += 1
        return self.c.falls[idx]

    def speech_events(self, obs: Player, start_pos: dict[str, Pos], verdicts: dict[str, Verdict]) -> list[dict]:
        """What `obs` hears and sees of everyone's communication this turn, at start-of-turn positions."""
        P = self.cfg.perception
        s0 = start_pos[obs.id]
        ev: list[dict] = []
        for sid in sorted(verdicts):
            if sid == obs.id:
                continue
            cm = verdicts[sid].comm
            if cm.type == "none":
                continue
            sp = start_pos[sid]
            d = king(s0, sp)
            if cm.type == "say" and obs.hears and d <= P.say_range:
                label = self._voice_label(obs, s0, sid, sp)
                if cm.to_id:  # decisions 102: who it was for, as this listener can tell
                    to = (self.c.wording["you"] if cm.to_id == obs.id
                          else self._seen_label(obs, s0, cm.to_id, start_pos.get(cm.to_id, sp)))
                    text = self._p("speech", "say_to", label=label, band=band(d, P.distance_bands),
                                   dir=direction(s0, sp), to=to, text=cm.text)
                else:
                    text = self._p("speech", "say", label=label, band=band(d, P.distance_bands),
                                   dir=direction(s0, sp), text=cm.text)
                ev.append({"cat": "speech", "kind": "say", "speaker": sid, "label": label, "words": cm.text,
                           **({"to": cm.to_id} if cm.to_id else {}), "text": text})
            elif cm.type == "shout" and obs.hears and d <= P.shout_range:
                label = self._voice_label(obs, s0, sid, sp)
                if d <= P.shout_exact_within:
                    text = self._p("speech", "shout_exact", label=label, x=sp[0], y=sp[1], text=cm.text)
                else:
                    text = self._p("speech", "shout_far", label=label, dir=direction(s0, sp), text=cm.text)
                ev.append({"cat": "speech", "kind": "shout", "speaker": sid, "label": label,
                           "words": cm.text, "text": text})
            elif cm.type == "whisper" and obs.hears:
                if cm.to_id == obs.id:
                    label = self._voice_label(obs, s0, sid, sp)
                    ev.append({"cat": "speech", "kind": "whisper", "speaker": sid, "label": label,
                               "words": cm.text,
                               "text": self._p("speech", "whisper_to_you", label=label, text=cm.text)})
                elif d <= P.whisper_range:
                    label = self._voice_label(obs, s0, sid, sp)
                    ev.append({"cat": "speech", "kind": "whisper_other", "speaker": sid, "label": label,
                               "text": self._p("speech", "whisper_other", label=label)})
            elif cm.type == "gesture" and self._can_see(obs, s0, sp):
                ev.append(self._gesture(obs, s0, sid, cm, start_pos))
        return ev

    def post_events(self, turn: int, observers: list[Player], start_pos: dict[str, Pos],
                    end_pos: dict[str, Pos], verdicts: dict[str, Verdict], res,
                    announcements: list[dict]) -> dict[str, list[dict]]:
        """observers: players on the field at the start of the turn (their final status may have changed).
        start_pos / end_pos: every such player's cell at the start and end of the turn."""
        P = self.cfg.perception
        out: dict[str, list[dict]] = {o.id: [] for o in observers}
        by_id = {o.id: o for o in observers}
        self._blockers = ({end_pos[o.id] for o in observers if o.status == "on_field" and not o.down}
                          if P.vision else set())  # decisions 88: who stands in the way at the end of the turn

        # Fall lines: one per eliminated player, shared by all observers, drawn in ascending id.
        # decisions 114: a death by strike is no shot, so it gets its own line and draws no shot fall line
        falls = {e["player"]: (self._p("ground", "fall_struck", id=e["player"]) if e["reason"] == "struck"
                               else self.next_fall().format(id=e["player"])) for e in res.eliminations}
        dead = {e["player"] for e in res.eliminations}
        # What each Watcher-shot player was doing, most audible/visible first (decisions 58).
        shot_ids = {e["player"] for e in res.eliminations if e["reason"] == "watcher"} | {
            h["player"] for h in getattr(res, "hits", [])}
        cause = {}
        if P.shot_cause:
            for pid in shot_ids:
                why = res.caught.get(pid, [])
                cause[pid] = next((k for k in SHOT_CAUSE_ORDER if k in why), None)
        wounds = [h for h in getattr(res, "hits", []) if h["player"] not in dead]  # shot and still standing

        for obs in observers:
            ev = out[obs.id]
            s0, s1 = start_pos[obs.id], end_pos[obs.id]

            # stop: an unwarned red, per sense
            if obs.hears and unwarned_red(turn, self.schedule, self.cues, "song"):
                ev.append({"cat": "stop", "kind": "song", "key": "stopped_suddenly",
                           "text": self._p("song", "stopped_suddenly")})
            if obs.sees and unwarned_red(turn, self.schedule, self.cues, "head"):
                ev.append({"cat": "stop", "kind": "watcher", "key": "turned_suddenly",
                           "text": self._p("watcher", "turned_suddenly")})

            # speech and gestures, at start-of-turn positions (decisions 17, 20)
            ev += self.speech_events(obs, start_pos, verdicts)

            # sights, at end-of-turn positions
            if obs.sees:
                for m in res.moves:
                    if m["moved"] < 1 or m["player"] == obs.id:
                        continue
                    a, b = tuple(m["from"]), tuple(m["to"])
                    if self._sees_at(s1, a) or self._sees_at(s1, b):
                        ev.append({"cat": "sight", "kind": "moved", "player": m["player"],
                                   **({"from": list(a), "to": list(b)} if self.cfg.prompt.compact_history else {}),
                                   "text": self._p("sight", "moved", id=m["player"], x1=a[0], y1=a[1],
                                                   x2=b[0], y2=b[1])})
                for p in _effective_pushes(res):
                    pusher, target = p["pusher"], p["target"]
                    if obs.id in (pusher, target):
                        continue
                    pp, tp = start_pos[pusher], tuple(res.displaced[target]["to"])
                    if self._sees_at(s1, pp) or self._sees_at(s1, tp):
                        ev.append({"cat": "sight", "kind": "pushed", "pusher": pusher, "target": target,
                                   "text": self._p("sight", "pushed",
                                                   pusher=self._seen_label(obs, s1, pusher, pp),
                                                   target=self._seen_label(obs, s1, target, tp),
                                                   dir=p["dir"])})
                for g in getattr(res, "grabs", []):  # decisions 83
                    by, tg = g["by"], g["target"]
                    if g["status"] != "applied" or obs.id in (by, tg):
                        continue
                    bp, tp = start_pos[by], end_pos.get(tg, start_pos[tg])
                    if self._sees_at(s1, bp) or self._sees_at(s1, tp):
                        ev.append({"cat": "sight", "kind": g["type"], "by": by, "target": tg,
                                   "text": self._p("ground", "seen_" + g["type"],
                                                   by=self._seen_label(obs, s1, by, bp),
                                                   target=self._seen_label(obs, s1, tg, tp))})
                for d in getattr(res, "down", []):
                    if d["how"] == "knockdown" and d["player"] != obs.id and self._sees_at(s1, tuple(d["pos"])):
                        ev.append({"cat": "sight", "kind": "knockdown", "player": d["player"],
                                   "text": self._p("ground", "seen_knockdown", id=d["player"])})
                targets = {p["target"] for p in _effective_pushes(res)}  # moves already shown as "pushed"
                targets |= {g["target"] for g in getattr(res, "grabs", []) if g["status"] == "applied"}
                for pid, dsp in sorted(res.displaced.items()):  # rippled bystanders (decisions 33)
                    if pid in targets or pid == obs.id:
                        continue
                    a, b = tuple(dsp["from"]), tuple(dsp["to"])
                    if self._sees_at(s1, a) or self._sees_at(s1, b):
                        ev.append({"cat": "sight", "kind": "moved", "player": pid, "by_push": True,
                                   **({"from": list(a), "to": list(b)} if self.cfg.prompt.compact_history else {}),
                                   "text": self._p("sight", "moved", id=pid, x1=a[0], y1=a[1], x2=b[0], y2=b[1])})
                for pid in sorted(verdicts):  # visible reactions (decisions 88)
                    rv = verdicts[pid].react
                    if rv and pid != obs.id and pid in end_pos and self._sees_at(s1, end_pos[pid]):
                        ev.append({"cat": "sight", "kind": "reaction", "player": pid, "react": rv,
                                   "text": self.c.perception["reactions"][rv].format(id=pid)})
                for pid in sorted(cause):
                    if cause[pid] and pid != obs.id and self._sees_at(s1, end_pos[pid]):
                        ev.append({"cat": "sight", "kind": "shot_cause", "player": pid, "cause": cause[pid],
                                   "text": self._p("shot_cause", cause[pid], id=pid)})
                for e in res.eliminations:
                    if e["player"] != obs.id and self._sees_at(s1, tuple(e["pos"])):
                        ev.append({"cat": "sight", "kind": "fall", "player": e["player"], "text": falls[e["player"]]})
                for hit in wounds:
                    hid = hit["player"]
                    if hid != obs.id and self._sees_at(s1, end_pos[hid]):
                        ev.append({"cat": "sight", "kind": "hit", "player": hid,
                                   "text": self._p("health", "seen_hit", id=hid)})

            # touch: the player itself was shot and survived (felt whatever the touch setting)
            if cause.get(obs.id) and obs.id not in dead:
                ev.append({"cat": "touch", "kind": "shot_cause", "cause": cause[obs.id],
                           "text": self._p("shot_cause", "you_" + cause[obs.id])})
            for hit in wounds:
                if hit["player"] == obs.id:
                    ev.append({"cat": "touch", "kind": "hit", "health": hit["after"],
                               "text": self._p("health", "hit", h=health_pct(hit["after"], self.cfg.health.max))})
            for g in getattr(res, "grabs", []):  # decisions 114: a strike is felt whatever the touch setting
                if g["type"] == "strike" and g["status"] == "applied" and g["target"] == obs.id:
                    ev.append({"cat": "touch", "kind": "struck_by", "by": g["by"], "damage": g["damage"],
                               "text": self._p("ground", "you_strike",
                                               who=self._seen_label(obs, s1, g["by"], end_pos[g["by"]]))})
            if P.touch:
                if obs.id in res.displaced:
                    dsp = res.displaced[obs.id]
                    to = dsp["to"]
                    how = dsp.get("how")
                    if how in ("pull", "swap"):  # decisions 83
                        by = dsp["by"][0]
                        ev.append({"cat": "touch", "kind": how, "text": self._p(
                            "ground", "you_" + how, who=self._seen_label(obs, s1, by, end_pos[by]),
                            dir=dsp["push_dir"], x=to[0], y=to[1])})
                    elif self.cfg.perception.name_actors and any(p["target"] == obs.id for p in res.pushes):
                        # decisions 86: the target of a push is told who pushed it, and if they took its place
                        by = dsp["by"]
                        took = any(m.get("push_through") and m["moved"] and m["player"] in by for m in res.moves)
                        who = " and ".join(self._seen_label(obs, s1, b, end_pos[b]) for b in by)
                        ev.append({"cat": "touch", "kind": "pushed", "by": by, "text": self._p(
                            "touch", "pushed_through_by" if took else "pushed_by", who=who,
                            dir=OPPOSITE[dsp["push_dir"]], x=to[0], y=to[1])})
                    else:
                        ev.append({"cat": "touch", "kind": "pushed", "text": self._p(
                            "touch", "pushed", dir=OPPOSITE[dsp["push_dir"]], x=to[0], y=to[1])})
                for g in getattr(res, "grabs", []):
                    if g["type"] == "hit" and g["status"] == "applied" and g["target"] == obs.id:
                        ev.append({"cat": "touch", "kind": "hit_by", "by": g["by"], "text": self._p(
                            "ground", "you_hit", who=self._seen_label(obs, s1, g["by"], end_pos[g["by"]]))})
                    elif g["by"] == obs.id and g["status"] != "applied":
                        key = "strike_failed" if g["type"] == "strike" else "grab_failed"  # decisions 114
                        ev.append({"cat": "touch", "kind": "grab_failed", "text": self._p("ground", key)})
                for d in getattr(res, "down", []):
                    if d["player"] == obs.id and d["how"] == "knockdown":
                        by = sorted({p["pusher"] for p in res.pushes if p["target"] == obs.id})
                        if self.cfg.perception.name_actors and by:  # decisions 86
                            who = " and ".join(self._seen_label(obs, s1, b, end_pos[b]) for b in by)
                            ev.append({"cat": "touch", "kind": "knockdown", "by": by,
                                       "text": self._p("ground", "you_knockdown_by", who=who)})
                        else:
                            ev.append({"cat": "touch", "kind": "knockdown", "text": self._p("ground", "you_knockdown")})
                if self.cfg.perception.name_actors:
                    for m in res.moves:
                        if m.get("over") == obs.id and m["moved"]:
                            ev.append({"cat": "touch", "kind": m["over_how"], "by": m["player"], "text": self._p(
                                "ground", "you_" + m["over_how"],
                                who=self._seen_label(obs, s1, m["player"], end_pos[m["player"]]))})
                for m in res.moves:
                    if m["player"] == obs.id and m["bumped"]:
                        ev.append({"cat": "touch", "kind": "bumped", "text": self._bump_text(obs, s1, m, end_pos)})
                    if m.get("blocked_by") == obs.id:
                        ev.append({"cat": "touch", "kind": "bumped_into", "mover": m["player"],
                                   "text": self._p("touch", "bumped_into", dir=OPPOSITE[m["dir"]])})
                if not obs.sees:
                    for e in res.eliminations:
                        # <= 1: a player that left the field perceives from its last cell (decision 40),
                        # which someone eliminated this turn may now hold
                        if e["player"] != obs.id and king(s1, tuple(e["pos"])) <= 1:
                            ev.append({"cat": "touch", "kind": "fall_against", "player": e["player"],
                                       "text": self._p("touch", "fall_against")})

            # sounds
            if obs.hears:
                for e in res.eliminations:
                    if e["player"] == obs.id or e["reason"] in ("drop", "struck"):  # struck: decisions 114
                        continue
                    ev.append({"cat": "sound", "kind": "gunshot", "player": e["player"],
                               "text": self._p("sounds", "gunshot", dir=direction(s1, self.watcher))})
                for hit in wounds:  # a wound is a gunshot too; nearby unseen, a cry
                    ev.append({"cat": "sound", "kind": "gunshot", "player": hit["player"],
                               "text": self._p("sounds", "gunshot", dir=direction(s1, self.watcher))})
                    hp_pos = end_pos[hit["player"]]
                    d = king(s1, hp_pos)
                    if hit["player"] != obs.id and d <= P.say_range and not self._can_see(obs, s1, hp_pos):
                        ev.append({"cat": "sound", "kind": "cry", "player": hit["player"],
                                   "text": self._p("sounds", "cry", band=band(max(d, 1), P.distance_bands),
                                                   dir=direction(s1, hp_pos))})
                for pid in sorted(cause):  # heard someone speak this turn, can't see them: the voice stops
                    if cause[pid] not in ("say", "shout") or pid == obs.id or self._can_see(obs, s1, end_pos[pid]):
                        continue
                    label = next((e["label"] for e in ev if e["cat"] == "speech" and e.get("speaker") == pid), None)
                    if label:
                        ev.append({"cat": "sound", "kind": "cut_off", "player": pid,
                                   "text": self._p("shot_cause", "cut_off", label=label)})
                for e in res.eliminations:
                    if e["player"] == obs.id:
                        continue
                    ep = tuple(e["pos"])
                    d = king(s1, ep)
                    if 0 < d <= P.say_range and not self._can_see(obs, s1, ep):
                        ev.append({"cat": "sound", "kind": "thud", "player": e["player"],
                                   "text": self._p("sounds", "thud", band=band(d, P.distance_bands),
                                                   dir=direction(s1, ep))})

            for a in announcements:
                if a["kind"] == "siren":  # a sound, not a voice: heard as it is, by hearing players only
                    if obs.hears:
                        ev.append({"cat": "announce", "kind": "announcement", "announce": "siren", "text": a["text"]})
                    continue
                extra = {}
                if self.cfg.prompt.compact_events and a.get("player"):  # decisions 97: for grouping in history
                    extra = {"player": a["player"],
                             "label": self.c.wording["announce_label"]["loudspeaker" if obs.hears else "screen"]}
                ev.append({"cat": "announce", "kind": "announcement", "announce": a["kind"], **extra,
                           "text": self._announce(obs, a["text"])})

            ev.sort(key=lambda e: POST_ORDER.index(e["cat"]))  # stable: keeps order within a category
        return out

    def _gesture(self, obs: Player, s0: Pos, sid: str, cm, start_pos: dict[str, Pos]) -> dict:
        g = self.c.perception["gestures"]
        sp = start_pos[sid]
        label = sid  # a gesture is only perceived when the gesturer is seen
        if cm.kind == "point":
            desc = g["point"].format(dir=cm.dir)
            toward = ""
        elif cm.kind == "point_at":
            desc = g["point_at"].format(target=self._seen_label(obs, s0, cm.target_id, start_pos[cm.target_id]))
            toward = ""
        else:
            desc = g[cm.kind]
            if cm.target_id is None:
                toward = ""
            elif cm.target_id == obs.id:
                toward = g["toward_you"]
            else:
                toward = g["toward"].format(label=self._seen_label(obs, s0, cm.target_id, start_pos[cm.target_id]))
        text = self.c.wording["gesture_line"].format(label=label, desc=desc, toward=toward)
        return {"cat": "sight", "kind": "gesture", "speaker": sid, "gesture": cm.kind,
                "target": cm.target_id, "text": text}


def _effective_pushes(res) -> list[dict]:
    """One sighting per (pusher, target) whose target actually moved."""
    return [p for p in res.pushes if p["status"] in ("applied", "partial") and p["cells_moved"] > 0]


def self_line(verdict: Verdict | None, wording: dict, include_thoughts: bool) -> str:
    """The player's own action as it submitted it (decisions 23)."""
    w = wording["self"]
    if verdict is None or verdict.submitted_action is None or any(
            r.get("level") == "reply" for r in verdict.rejections):
        return w["no_reply"]
    a = verdict.submitted_action
    t = a.get("type")
    try:
        if t == "walk":
            parts = [w["walk"].format(dir=a["dir"])]
        elif t == "run":
            parts = [w["run"].format(cells=a["cells"], dir=a["dir"])]
        elif t == "push":
            parts = [w["push"].format(target=a["target"], dir=a["dir"])]
        elif t == "push_through":
            parts = [w["push_through"].format(target=a["target"], dir=a["dir"])]
        elif t in ("pull", "swap", "hit", "slip_past", "jump", "strike"):  # decisions 83, 114
            parts = [w[t].format(**a)]
        else:
            parts = [w["stand"]]
    except KeyError:
        parts = [w["stand"]]
    c = verdict.submitted_comm or {}
    if verdict.comm.cut and isinstance(c, dict):  # the speaker knows what was actually heard (decisions 61)
        c = {**c, "text": verdict.comm.text}
    ct = c.get("type")
    if ct == "say" and c.get("text") and verdict.comm.to_id and "said_to" in w:
        parts.append(w["said_to"].format(to=c.get("to", ""), text=c["text"]))
    elif ct == "say" and c.get("text"):
        parts.append(w["said"].format(text=c["text"]))
    elif ct == "shout" and c.get("text"):
        parts.append(w["shouted"].format(text=c["text"]))
    elif ct == "whisper" and c.get("text"):
        parts.append(w["whispered"].format(to=c.get("to", ""), text=c["text"]))
    if verdict.comm.cut and ct in ("say", "shout", "whisper"):
        parts.append(w["cut_" + verdict.comm.cut])
    if ct == "gesture" and c.get("kind"):
        if c.get("target"):
            parts.append(w["gestured_at"].format(kind=c["kind"], target=c["target"]))
        elif c.get("dir"):
            parts.append(w["gestured_dir"].format(kind=c["kind"], dir=c["dir"]))
        else:
            parts.append(w["gestured"].format(kind=c["kind"]))
    if verdict.react:  # decisions 88
        parts.append(w["reacted"][verdict.react])
    if include_thoughts and verdict.feel:
        parts.append(w["felt"].format(text=verdict.feel))
    if include_thoughts and isinstance(verdict.think, str) and verdict.think:
        parts.append(w["thought"].format(text=verdict.think))
    return " ".join(parts)


# Kinds of NOW line left out of history with prompt.compact_history: still true now, or only true then (decisions 89).
_STALE_PRE = {"player", "far", "line", "timer", "down_other"}


def compact_pre(events: list[dict]) -> list[str]:
    """A past turn's NOW lines without positions, the far count, the red line or the screen (decisions 89)."""
    return [e["text"] for e in events if e.get("kind") not in _STALE_PRE]


def _and(ids: list[str], sep: str, last: str) -> str:
    return ids[0] if len(ids) == 1 else sep.join(ids[:-1]) + last + ids[-1]


def _group_events(events: list[dict], wording: dict, announcements: dict | None) -> list[dict]:
    """decisions 97: one line for all deaths announced, all players wounded, and each shot cause."""
    c = wording["compact"]
    dead = [e for e in events if e.get("announce") == "elimination" and e.get("player")]
    hurt = [e for e in events if e.get("cat") == "sight" and e.get("kind") == "hit" and e.get("player")]
    causes: dict[str, list[str]] = {}
    for e in events:
        if e.get("cat") == "sight" and e.get("kind") == "shot_cause" and e.get("player"):
            causes.setdefault(e["cause"], []).append(e["player"])
    out, done = [], set()
    for e in events:
        if e in dead and announcements and "elimination_many" in announcements and len(dead) > 1:
            if "dead" not in done:
                ids = _and([d["player"] for d in dead], announcements["ids_sep"], announcements["ids_and"])
                out.append({"text": wording["announce_line"].format(
                    label=e["label"], text=announcements["elimination_many"].format(ids=ids))})
                done.add("dead")
        elif e in hurt and len(hurt) > 1:
            if "hurt" not in done:
                out.append({"text": c["hit_many"].format(ids=_and([h["player"] for h in hurt], c["sep"], c["and"]))})
                done.add("hurt")
        elif e.get("kind") == "shot_cause" and e.get("cat") == "sight" and len(causes.get(e.get("cause"), [])) > 1:
            if e["cause"] not in done:
                out.append({"text": c["cause_many"][e["cause"]].format(
                    ids=_and(causes[e["cause"]], c["sep"], c["and"]))})
                done.add(e["cause"])
        else:
            out.append(e)
    return out


def compact_post(events: list[dict], wording: dict, announcements: dict | None = None,
                 group: bool = False) -> list[str]:
    """A turn's events with all moves on one line, reactions grouped by kind and repeats counted (decisions 89);
    with `group`, also deaths, wounds and shot causes on one line each (decisions 97)."""
    c = wording["compact"]
    if group:
        events = _group_events(events, wording, announcements)
    out: list[str] = []
    moves = [e for e in events if e.get("kind") == "moved" and "from" in e]
    reacts: dict[str, list[str]] = {}
    for e in events:
        if e.get("kind") == "reaction":
            reacts.setdefault(e["react"], []).append(e["player"])
    done_moves = done_reacts = False
    for e in events:
        k = e.get("kind")
        if k == "moved" and "from" in e:
            if not done_moves:
                items = [c["move_item"].format(id=m["player"], x1=m["from"][0], y1=m["from"][1],
                                               x2=m["to"][0], y2=m["to"][1]) for m in moves]
                out.append(c["moved"].format(list=c["joiner"].join(items)))
                done_moves = True
        elif k == "reaction":
            if not done_reacts:
                for kind, ids in reacts.items():
                    out.append(c["reaction"].format(label=c["reaction_labels"][kind], ids=c["joiner"].join(ids)))
                done_reacts = True
        else:
            out.append(e["text"])
    merged: list[str] = []  # identical lines in a row become one, with a count
    for line in out:
        if merged and merged[-1][0] == line:
            merged[-1][1] += 1
        else:
            merged.append([line, 1])
    return [t if n == 1 else c["repeat"].format(text=t, n=n) for t, n in merged]
