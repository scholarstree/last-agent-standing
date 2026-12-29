"""Host announcements (spec section 13). Plain templates; text from content/announcements.yaml."""
from __future__ import annotations

from .config import EpisodeConfig
from .content import Content
from .model import GameState


def money(amount: int, cfg: EpisodeConfig) -> str:
    return f"{cfg.prize.currency}{amount:,}"


def pot(state: GameState, cfg: EpisodeConfig) -> int:
    dead = [p.id for p in state.players.values() if p.status == "eliminated"]
    if cfg.prize.per_kill is not None:  # decisions 135: each death adds what resolve_turn recorded for it
        return cfg.prize.start + sum(state.death_values.get(pid, cfg.prize.per_elimination) for pid in dead)
    return cfg.prize.start + cfg.prize.per_elimination * len(dead)


def prize_share(state: GameState, cfg: EpisodeConfig) -> int | None:
    """Shared rule: the final pot divided equally among those who passed, rounded down (decisions 55)."""
    if not cfg.prize or cfg.prize.rule != "shared":
        return None
    passed = sum(1 for p in state.players.values() if p.status == "crossed")
    return pot(state, cfg) // passed if passed else None


def start_announcement(cfg: EpisodeConfig, content: Content) -> list[dict]:
    out = []
    if cfg.announcements.start:
        out.append({"kind": "start", "text": content.announcements["start"]})
    if cfg.prize:
        out.append({"kind": "prize", "amount": cfg.prize.start,
                    "text": content.announcements["prize_start"].format(amount=money(cfg.prize.start, cfg))})
    return out


def turn_announcements(resolution, state: GameState, cfg: EpisodeConfig, content: Content) -> list[dict]:
    """Order: eliminations, prize, crossings, time remaining, end (docs/decisions.md 1, 48)."""
    a = cfg.announcements
    w = content.announcements
    joiner = content.wording.get("ids_joiner", ", ")
    out: list[dict] = []
    if a.death_siren and resolution.eliminations:
        out.append({"kind": "siren", "text": w["death_siren"]})
    if a.eliminations == "numbers":
        for e in resolution.eliminations:
            out.append({"kind": "elimination", "player": e["player"],
                        "text": w["elimination"].format(id=e["player"])})
    if cfg.prize and resolution.eliminations:
        amount = pot(state, cfg)
        out.append({"kind": "prize", "amount": amount,
                    "text": w["prize_now"].format(amount=money(amount, cfg))})
        if a.share_on_death:  # decisions 76: what each death is worth to everyone left
            left = sum(1 for p in state.players.values() if p.status != "eliminated")
            if left:
                out.append({"kind": "share_now", "left": left, "amount": amount // left,
                            "text": w["share_now"].format(n=left, amount=money(amount // left, cfg))})
    if a.crossings:
        for c in resolution.crossings:
            out.append({"kind": "crossing", "player": c["player"],
                        "text": w["crossing"].format(id=c["player"])})
    turn = resolution.turn
    game_over = not state.on_field() or turn >= cfg.time_limit
    n = cfg.time_limit - turn
    if not game_over and n in a.time_remaining_at:
        text = w["time_remaining_one"] if n == 1 else w["time_remaining"].format(n=n)
        out.append({"kind": "time_remaining", "n": n, "text": text})
    if game_over and a.end:
        survivors = sorted(p.id for p in state.players.values() if p.status == "crossed")
        text = (w["end_survivors"].format(ids=joiner.join(survivors)) if survivors else w["end_none"])
        out.append({"kind": "end", "survivors": survivors, "text": text})
        share = prize_share(state, cfg)
        if share is not None:
            out.append({"kind": "prize_share", "amount": share,
                        "text": w["prize_share"].format(amount=money(share, cfg))})
    return out
