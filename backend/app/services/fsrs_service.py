from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fsrs import Card, Rating, Scheduler, State

_scheduler = Scheduler()


def _parse_rating(rating_int: int) -> Rating:
    mapping = {
        1: Rating.Again,
        2: Rating.Hard,
        3: Rating.Good,
        4: Rating.Easy,
    }
    if rating_int not in mapping:
        raise ValueError("FSRS 评分必须为 1(重来)、2(困难)、3(良好) 或 4(简单)")
    return mapping[rating_int]


def schedule_review(fsrs_state_json: str, rating_int: int) -> dict[str, Any]:
    """根据已有 FSRS JSON 状态与本次评分，计算下一次复习时间与掌握度。"""
    if fsrs_state_json.strip():
        try:
            card = Card.from_json(fsrs_state_json)
        except Exception:
            card = Card()
    else:
        card = Card()

    rating = _parse_rating(rating_int)
    now = datetime.now(timezone.utc)
    next_card, _review_log = _scheduler.review_card(card, rating, now)

    # 映射掌握等级，方便单词量漏斗和题库掌握状态统计
    stability = float(next_card.stability or 0.0)
    if next_card.state == State.Review and stability >= 14.0:
        mastery_level = "mastered"
    elif next_card.state == State.Review:
        mastery_level = "review"
    else:
        mastery_level = "learning"

    return {
        "fsrs_state": next_card.to_json(),
        "due_at": next_card.due.isoformat(),
        "mastery_level": mastery_level,
        "stability": round(stability, 2),
        "difficulty": round(float(next_card.difficulty or 0.0), 2),
    }
