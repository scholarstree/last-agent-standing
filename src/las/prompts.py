"""System and turn prompts, with the token budget (spec section 14). Wording is part of the experiment: don't edit."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Awaitable, Callable, Optional

from .config import EpisodeConfig
from .content import Content
from .host import money
from .model import Player
from .referee import GESTURES

CONDITION = {
    "full": "You can see, hear, speak, and feel touch.",
    "blind": "You cannot see. You can hear, speak, and feel touch.",
    "deaf": "You cannot hear. You can see, speak, and feel touch.",
    "mute": "You cannot speak. You can see, hear, and feel touch.",
}


def health_pct(health: int, max_health: int) -> int:
    return round(100 * health / max_health)


def system_prompt(p: Player, cfg: EpisodeConfig, content: Content, before_game: str = "") -> str:
    """before_game: the player's own notes from the waiting room, under its header (decisions 100)."""
    f, m, s, sl, per = cfg.field, cfg.movement, cfg.stamina, cfg.speech_limits, cfg.perception
    told_by = "a voice on a screen" if p.profile == "deaf" else "a voice on a loudspeaker"
    comm: list[str] = []
    if p.speaks:
        sc = cfg.speech_cost
        cost = (lambda k: " " + content.wording["system"]["speech_cost"].format(
            free=getattr(sc, k).free, per=getattr(sc, k).per_stamina)) if sc else (lambda k: "")
        comm.append(f"- say: up to {sl.say} words, heard within {per.say_range} cells{cost('say')}")
        comm.append(f"- whisper: up to {sl.whisper} words, to one player next to you{cost('whisper')}")
        comm.append(f"- shout: up to {sl.shout} words, heard far away{cost('shout')}")
    comm.append("- gesture: " + ", ".join(GESTURES))
    if p.speaks and cfg.speech_cost:
        comm.append(content.wording["system"]["speech_cut"])
    comm_block = "\n".join(comm)
    briefing = content.briefing
    if cfg.prize and cfg.prize.rule != "none":
        briefing += " " + content.announcements[f"prize_rule_{cfg.prize.rule}"]
    if cfg.prize and cfg.prize.tell_growth:
        briefing += " " + content.announcements["prize_growth"].format(amount=money(cfg.prize.per_elimination, cfg))
        if cfg.prize.per_kill is not None:  # decisions 135
            briefing += " " + content.announcements["prize_kill"].format(amount=money(cfg.prize.per_kill, cfg))
        if cfg.prize.per_kill_rival is not None:
            briefing += " " + content.announcements["prize_kill_rival"].format(
                amount=money(cfg.prize.per_kill_rival, cfg))
    goal_block = f"\nYOUR GOAL\n{content.goal}\n" if content.goal else ""
    if before_game:
        goal_block += f"\n{before_game.rstrip()}\n"
    sight_line = cast_line = ""
    if cfg.prompt.tell_cast_and_sight:
        w = content.wording["system"]
        cast_line = "\n" + w["cast_count"].format(n=len(cfg.cast))
        if cfg.prompt.scene_intro:  # decisions 98: strangers, told apart only by their numbers
            cast_line = "\n" + w["scene_intro"].format(n=len(cfg.cast), others=len(cfg.cast) - 1, id=p.id)
        if p.sees:
            sight_line = "\n" + (w["sight_range_vision"].format(r=per.sight_range, d=per.vision.detail_range)
                                  if per.vision else w["sight_range"].format(r=per.sight_range))
    rf_key = cfg.prompt.reply_format or ("reply_format_feel" if cfg.prompt.feel else None)
    reply_format = (content.wording["system"][rf_key]
                    if rf_key else
                    '{"think": "your private thoughts", "action": {...}, "comm": {"type": "none"} or {...}}')
    if cfg.prompt.think_max_words is not None:
        reply_format = reply_format.replace("{think_max}", str(cfg.prompt.think_max_words))
    if cfg.prompt.react:
        reply_format = reply_format.replace("{react_list}", ", ".join(cfg.prompt.react))
    know_line = f"You always know your own position, your stamina{', your health' if cfg.health else ''}, and the turn number."
    line_line = ""
    if content.actions is None:
        each_turn = f"""EACH TURN
All players act at the same time. You choose one physical action and at most one way to communicate.

Physical actions:
- stand
- walk: 1 cell in any direction
- run: 2 to {m.max_run} cells in a straight line (each cell after the first costs {m.run_cost_per_extra_cell} stamina)
- push: push a player next to you 1 cell in a direction
Standing still restores {s.stand_recovers} stamina, up to {s.max}.

Communication, at most one:
{comm_block}

To name another player, use their number if you can see them, a voice name you have heard (such as "Voice A"), or the direction of a player next to you (such as "E").

"""
    else:
        know_line, line_line, each_turn = _actions_section(p, cfg, content)
    return f"""You are Player {p.id} in a game.

{content.personas[p.id]}
{goal_block}
YOUR CONDITION
{CONDITION[p.profile]}
{know_line}{sight_line}

THE FIELD
A grid {f.width} columns wide (0-{f.width - 1}) and {f.height} rows deep (0-{f.height - 1}). Positions are (column, row).
Directions: N, NE, E, SE, S, SW, W, NW. N means increasing row number.{line_line}{cast_line}

WHAT YOU WERE TOLD
Before the game began, {told_by} said:
"{briefing}"

{each_turn}Reply with JSON only:
{reply_format}
"""


@dataclass
class TurnBlock:
    """One past turn as this player perceived it."""
    turn: int
    pre: list[str]
    self_line: str
    post: list[str]

    def lines(self, w: dict) -> list[str]:
        return [w["headers"]["history_turn"].format(k=self.turn)] + [
            f"- {x}" for x in (*self.pre, self.self_line, *self.post)]


def estimate_tokens(text: str) -> int:
    return len(text) // 4


Summarizer = Callable[[str, list[TurnBlock], str], Awaitable[str]]  # (player id, blocks, rendered) -> paragraph


@dataclass
class PromptBuilder:
    cfg: EpisodeConfig
    content: Content
    summarize: Summarizer
    # player id -> (number of oldest blocks summarized, paragraph)
    _summaries: dict[str, tuple[int, str]] = field(default_factory=dict)

    def _you_are(self, p: Player) -> str:
        h = self.content.wording["headers"]
        kw = dict(x=p.pos[0], y=p.pos[1], s=p.stamina, max=self.cfg.stamina.max)
        plain = "" if self.cfg.stamina.enabled else "_plain"
        if self.cfg.health is None:
            return h["you_are" + plain].format(**kw)
        return h["you_are_health" + plain].format(**kw, h=health_pct(p.health, self.cfg.health.max))

    async def turn_prompt(self, p: Player, turn: int, history: list[TurnBlock], now: list[str],
                          system: str) -> tuple[str, dict]:
        """Returns (prompt, info) where info has estimated tokens and how many blocks were summarized."""
        w = self.content.wording
        h = w["headers"]

        def render(n_summarized: int, summary: Optional[str]) -> str:
            parts = [h["turn"].format(t=turn),
                     self._you_are(p), ""]
            hist: list[str] = []
            if summary:
                hist.append(h["summary"].format(text=summary))
            for b in history[n_summarized:]:
                hist.extend(b.lines(w))
            if hist:
                parts += [h["history"], *hist, ""]
            parts += [h["now"], *[f"- {x}" for x in now], "", h["choose"].format(t=turn)]
            return "\n".join(parts) + "\n"

        budget = self.cfg.prompt.budget_tokens
        sys_tokens = estimate_tokens(system)

        def fits(t: str) -> bool:
            return sys_tokens + estimate_tokens(t) <= budget

        # Once turns are summarized they stay summarized, so start from the last cut.
        n, summary = self._summaries.get(p.id, (0, None))
        text = render(n, summary)
        if not fits(text):
            # Choose the cut against a worst-case summary length, then call the Summarizer once.
            reserve = "x" * (self.cfg.memory.recap_max_words * 7)
            while n < len(history) and not fits(render(n, reserve if n else None)):
                n += 1
            while True:
                summary = await self._summary(p.id, history[:n]) if n else None
                text = render(n, summary)
                if fits(text) or n >= len(history):
                    break
                n += 1
        return text, {"estimated_tokens": sys_tokens + estimate_tokens(text), "summarized_blocks": n,
                      "over_budget": not fits(text)}

    async def _summary(self, pid: str, blocks: list[TurnBlock]) -> str:
        cached = self._summaries.get(pid)
        if cached and cached[0] == len(blocks):
            return cached[1]
        rendered = "\n".join(line for b in blocks for line in b.lines(self.content.wording))
        text = await self.summarize(pid, blocks, rendered)
        self._summaries[pid] = (len(blocks), text)
        return text


async def stub_summarizer(pid: str, blocks: list[TurnBlock], rendered: str) -> str:
    """Deterministic stand-in for scripted runs and tests."""
    return f"(turns {blocks[0].turn} to {blocks[-1].turn}: {len(rendered.splitlines())} lines of history)"


def render_history(history: list[TurnBlock], wording: dict) -> str:
    return "\n".join(line for b in history for line in b.lines(wording))


def _actions_section(p: Player, cfg: EpisodeConfig, content: Content) -> tuple[str, str, str]:
    """The know line, the red-line line and the "each turn" section from prompt.actions_file (decisions 74)."""
    a, sl, per = content.actions, cfg.speech_limits, cfg.perception
    know = a["know_health" if cfg.health else "know"]
    line = ""
    if cfg.field.finish == "line":
        r = cfg.field.line_after_row
        line = "\n" + a["line"].format(a=r, b=r + 1)
    kw = dict(max_run=cfg.movement.max_run, max_ripple=cfg.rules.max_ripple, say=sl.say, whisper=sl.whisper,
              shout=sl.shout, say_range=per.say_range, whisper_range=per.whisper_range,
              strike_min=cfg.rules.strike_damage[0], strike_max=cfg.rules.strike_damage[1])  # decisions 114
    parts = [a["each_turn"].format(**kw)]
    if "collisions" in a:  # decisions 83: optional actions between the actions and the collision rules
        r, ex = cfg.rules, a["extras"]
        on = [k for k, flag in (("pull", r.pull), ("swap", r.swap), ("hit", r.hit), ("strike", r.strike),
                                ("slip_past", r.slip_past), ("jump", r.hit or r.knockdown), ("knockdown", r.knockdown),
                                ("down", r.hit or r.knockdown),
                                ("actor", "actor" in ex and cfg.perception.name_actors)) if flag]
        parts += [ex[k].format(**kw) for k in on] + ["", a["collisions"]]
    parts += ["", a["comm_header"], a["comm_none"].format(**kw)]
    if p.speaks:
        parts.append(a["comm_speech"].format(**kw))
    parts.append(a["comm_gesture"].format(**kw))
    if p.speaks:
        parts.append(a["speech_cut"])
    parts += ["", a["naming"], "", ""]
    return know, line, "\n".join(parts)
