from __future__ import annotations

from datetime import date, timedelta
from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.core.database import get_db, utc_now_iso
from app.core.security import require_auth

router = APIRouter(prefix="/api", tags=["dashboard-settings"], dependencies=[Depends(require_auth)])


class SettingsUpdate(BaseModel):
    vocab_target_new: int
    vocab_target_review: int
    pomodoro_focus_min: int
    pomodoro_break_min: int


@router.get("/dashboard/overview")
def get_dashboard_overview() -> dict:
    now = utc_now_iso()
    today = date.today().isoformat()
    start_day = (date.today() - timedelta(days=29)).isoformat()

    with get_db() as conn:
        materials_count = conn.execute("SELECT COUNT(*) AS c FROM materials").fetchone()["c"]
        nodes_count = conn.execute("SELECT COUNT(*) AS c FROM knowledge_nodes").fetchone()["c"]
        questions_count = conn.execute("SELECT COUNT(*) AS c FROM questions").fetchone()["c"]
        wrong_count = conn.execute("SELECT COUNT(*) AS c FROM questions WHERE wrong_count > 0").fetchone()["c"]
        due_questions = conn.execute(
            "SELECT COUNT(*) AS c FROM questions WHERE due_at = '' OR due_at <= ?", (now,)
        ).fetchone()["c"]
        due_vocab = conn.execute(
            "SELECT COUNT(*) AS c FROM vocab_words WHERE mastery_level != 'new' AND (due_at = '' OR due_at <= ?)",
            (now,),
        ).fetchone()["c"]
        vocab_total = conn.execute("SELECT COUNT(*) AS c FROM vocab_words").fetchone()["c"]
        vocab_mastered = conn.execute(
            "SELECT COUNT(*) AS c FROM vocab_words WHERE mastery_level = 'mastered'"
        ).fetchone()["c"]
        today_vocab = conn.execute(
            "SELECT * FROM vocab_daily_logs WHERE log_date = ?", (today,)
        ).fetchone()
        recent_materials = conn.execute(
            "SELECT id, title, file_type, updated_at FROM materials ORDER BY id DESC LIMIT 5"
        ).fetchall()
        recent_attempts = conn.execute(
            "SELECT id, title, mode, status, total_score, obtained_score, started_at FROM exam_attempts ORDER BY id DESC LIMIT 5"
        ).fetchall()
        ai_count = conn.execute("SELECT COUNT(*) AS c FROM ai_providers").fetchone()["c"]
        review_activity = conn.execute(
            """
            SELECT SUBSTR(reviewed_at, 1, 10) AS day, COUNT(*) AS cnt
            FROM fsrs_review_logs
            WHERE SUBSTR(reviewed_at, 1, 10) >= ?
            GROUP BY SUBSTR(reviewed_at, 1, 10)
            ORDER BY day ASC
            """,
            (start_day,),
        ).fetchall()
        settings_rows = conn.execute("SELECT key, value FROM app_settings WHERE key != 'password_hash'").fetchall()

    settings_map = {r["key"]: r["value"] for r in settings_rows}
    return {
        "counts": {
            "materials": materials_count,
            "knowledge_nodes": nodes_count,
            "questions": questions_count,
            "wrong_questions": wrong_count,
            "due_questions": due_questions,
            "due_vocab": due_vocab,
            "vocab_total": vocab_total,
            "vocab_mastered": vocab_mastered,
            "ai_providers": ai_count,
        },
        "today_vocab": dict(today_vocab)
        if today_vocab
        else {
            "log_date": today,
            "new_count": 0,
            "review_count": 0,
            "practice_count": 0,
            "target_new": int(settings_map.get("vocab_target_new", 20)),
            "target_review": int(settings_map.get("vocab_target_review", 40)),
        },
        "recent_materials": [dict(m) for m in recent_materials],
        "recent_attempts": [dict(a) for a in recent_attempts],
        "activity_heatmap": [dict(a) for a in review_activity],
        "settings": {
            "vocab_target_new": int(settings_map.get("vocab_target_new", 20)),
            "vocab_target_review": int(settings_map.get("vocab_target_review", 40)),
            "pomodoro_focus_min": int(settings_map.get("pomodoro_focus_min", 25)),
            "pomodoro_break_min": int(settings_map.get("pomodoro_break_min", 5)),
        },
    }


@router.get("/settings")
def get_app_settings() -> dict:
    with get_db() as conn:
        rows = conn.execute("SELECT key, value FROM app_settings WHERE key != 'password_hash'").fetchall()
    m = {r["key"]: r["value"] for r in rows}
    return {
        "vocab_target_new": int(m.get("vocab_target_new", 20)),
        "vocab_target_review": int(m.get("vocab_target_review", 40)),
        "pomodoro_focus_min": int(m.get("pomodoro_focus_min", 25)),
        "pomodoro_break_min": int(m.get("pomodoro_break_min", 5)),
    }


@router.put("/settings")
def update_app_settings(body: SettingsUpdate) -> dict:
    now = utc_now_iso()
    pairs = {
        "vocab_target_new": str(body.vocab_target_new),
        "vocab_target_review": str(body.vocab_target_review),
        "pomodoro_focus_min": str(body.pomodoro_focus_min),
        "pomodoro_break_min": str(body.pomodoro_break_min),
    }
    with get_db() as conn:
        for k, v in pairs.items():
            conn.execute(
                "INSERT OR REPLACE INTO app_settings(key, value, updated_at) VALUES (?, ?, ?)",
                (k, v, now),
            )
    return {"ok": True}
