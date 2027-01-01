from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.core.database import get_db, utc_now_iso
from app.core.security import require_auth
from app.services.ai_router import ai_generate_daily_review

router = APIRouter(prefix="/api", tags=["dashboard-settings"], dependencies=[Depends(require_auth)])


class SettingsUpdate(BaseModel):
    vocab_target_new: Optional[int] = Field(default=None, ge=1, le=500)
    vocab_target_review: Optional[int] = Field(default=None, ge=1, le=1000)
    pomodoro_focus_min: Optional[int] = Field(default=None, ge=5, le=120)
    pomodoro_break_min: Optional[int] = Field(default=None, ge=1, le=60)
    daily_focus_target_min: Optional[int] = Field(default=None, ge=10, le=600)
    daily_question_target: Optional[int] = Field(default=None, ge=1, le=300)
    goal_title: Optional[str] = Field(default=None, max_length=80)
    goal_deadline: Optional[str] = Field(default=None, max_length=20)


class StudySessionCreate(BaseModel):
    session_type: str = Field(default="pomodoro", pattern="^(pomodoro|vocab|exam|reading|review)$")
    duration_sec: int = Field(..., ge=1, le=28800)
    subject: str = ""
    ref_type: str = ""
    ref_id: Optional[int] = None
    summary: str = ""


def _read_settings_map(conn: Any) -> dict[str, str]:
    rows = conn.execute("SELECT key, value FROM app_settings WHERE key != 'password_hash'").fetchall()
    return {r["key"]: r["value"] for r in rows}


def _build_settings_dict(m: dict[str, str]) -> dict[str, Any]:
    return {
        "vocab_target_new": int(m.get("vocab_target_new", 20)),
        "vocab_target_review": int(m.get("vocab_target_review", 40)),
        "pomodoro_focus_min": int(m.get("pomodoro_focus_min", 25)),
        "pomodoro_break_min": int(m.get("pomodoro_break_min", 5)),
        "daily_focus_target_min": int(m.get("daily_focus_target_min", 50)),
        "daily_question_target": int(m.get("daily_question_target", 10)),
        "goal_title": m.get("goal_title", "个人自主学习与备考冲刺"),
        "goal_deadline": m.get("goal_deadline", ""),
    }


def _compute_days_left(deadline_str: str) -> Optional[int]:
    if not deadline_str.strip():
        return None
    try:
        target = date.fromisoformat(deadline_str.strip()[:10])
        return (target - date.today()).days
    except ValueError:
        return None


@router.post("/study-sessions")
def create_study_session(body: StudySessionCreate) -> dict:
    """记录真实番茄专注、资料精读或自主学习学时，驱动每日督促进度与热力图。"""
    now = utc_now_iso()
    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO study_sessions(session_type, duration_sec, subject, ref_type, ref_id, summary, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                body.session_type,
                body.duration_sec,
                body.subject.strip(),
                body.ref_type.strip(),
                body.ref_id,
                body.summary.strip() or f"完成 {max(1, round(body.duration_sec / 60))} 分钟专注学习",
                now,
            ),
        )
        today_sec = conn.execute(
            """
            SELECT COALESCE(SUM(duration_sec), 0) AS s
            FROM study_sessions
            WHERE SUBSTR(created_at, 1, 10) = ?
            """,
            (date.today().isoformat(),),
        ).fetchone()["s"]
    return {
        "id": int(cur.lastrowid),
        "today_focus_min": round(int(today_sec) / 60),
    }


@router.get("/dashboard/badges")
def get_nav_badges() -> dict:
    """为左侧全局导航栏提供极轻量的实时待办红点角标数据。"""
    now = utc_now_iso()
    today = date.today().isoformat()
    with get_db() as conn:
        due_vocab = conn.execute(
            "SELECT COUNT(*) AS c FROM vocab_words WHERE mastery_level != 'new' AND (due_at = '' OR due_at <= ?)",
            (now,),
        ).fetchone()["c"]
        new_vocab_pool = conn.execute(
            "SELECT COUNT(*) AS c FROM vocab_words WHERE mastery_level = 'new'"
        ).fetchone()["c"]
        today_v = conn.execute(
            "SELECT new_count, target_new FROM vocab_daily_logs WHERE log_date = ?", (today,)
        ).fetchone()
        s_map = _read_settings_map(conn)
        t_new = int(s_map.get("vocab_target_new", 20))
        done_new = int(today_v["new_count"]) if today_v else 0
        remain_new = min(int(new_vocab_pool), max(0, t_new - done_new))

        due_questions = conn.execute(
            "SELECT COUNT(*) AS c FROM questions WHERE due_at = '' OR due_at <= ?", (now,)
        ).fetchone()["c"]
        weak_nodes = conn.execute(
            "SELECT COUNT(*) AS c FROM knowledge_nodes WHERE mastery < 60"
        ).fetchone()["c"]
        today_focus_sec = conn.execute(
            "SELECT COALESCE(SUM(duration_sec), 0) AS s FROM study_sessions WHERE SUBSTR(created_at, 1, 10) = ?",
            (today,),
        ).fetchone()["s"]

    return {
        "vocab_pending": int(due_vocab) + int(remain_new),
        "exam_due": int(due_questions),
        "weak_nodes": int(weak_nodes),
        "today_focus_min": round(int(today_focus_sec) / 60),
        "goal_title": s_map.get("goal_title", "个人自主学习与备考冲刺"),
        "days_left": _compute_days_left(s_map.get("goal_deadline", "")),
    }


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
        today_vocab_row = conn.execute(
            "SELECT * FROM vocab_daily_logs WHERE log_date = ?", (today,)
        ).fetchone()
        recent_materials = conn.execute(
            "SELECT id, title, subject, file_type, is_scanned, updated_at FROM materials ORDER BY id DESC LIMIT 5"
        ).fetchall()
        recent_attempts = conn.execute(
            "SELECT id, title, mode, status, total_score, obtained_score, started_at, submitted_at FROM exam_attempts ORDER BY id DESC LIMIT 5"
        ).fetchall()
        ai_count = conn.execute("SELECT COUNT(*) AS c FROM ai_providers").fetchone()["c"]

        # 今日专注学时与今日已刷题数
        today_focus_sec = conn.execute(
            "SELECT COALESCE(SUM(duration_sec), 0) AS s FROM study_sessions WHERE SUBSTR(created_at, 1, 10) = ?",
            (today,),
        ).fetchone()["s"]
        today_questions_done = conn.execute(
            """
            SELECT COUNT(*) AS c FROM fsrs_review_logs
            WHERE target_type = 'question' AND SUBSTR(reviewed_at, 1, 10) = ?
            """,
            (today,),
        ).fetchone()["c"]
        today_sessions = conn.execute(
            """
            SELECT id, session_type, duration_sec, subject, summary, created_at
            FROM study_sessions
            WHERE SUBSTR(created_at, 1, 10) = ?
            ORDER BY id DESC LIMIT 8
            """,
            (today,),
        ).fetchall()

        # 薄弱知识节点 Top 5（优先按错题数降序、掌握度升序）
        weak_nodes_rows = conn.execute(
            """
            SELECT n.id, n.title, n.subject, n.mastery, n.source_material_id,
                   (SELECT COUNT(*) FROM questions q WHERE q.node_id = n.id) AS q_count,
                   (SELECT COALESCE(SUM(q.wrong_count), 0) FROM questions q WHERE q.node_id = n.id) AS wrong_count
            FROM knowledge_nodes n
            WHERE n.mastery < 70
            ORDER BY wrong_count DESC, n.mastery ASC, n.id DESC
            LIMIT 5
            """
        ).fetchall()

        # 综合近 30 天热力活跃度（合并 FSRS 复习 + 学习专注会话 + 单词打卡）
        fsrs_days = conn.execute(
            """
            SELECT SUBSTR(reviewed_at, 1, 10) AS day, COUNT(*) AS cnt
            FROM fsrs_review_logs
            WHERE SUBSTR(reviewed_at, 1, 10) >= ?
            GROUP BY SUBSTR(reviewed_at, 1, 10)
            """,
            (start_day,),
        ).fetchall()
        session_days = conn.execute(
            """
            SELECT SUBSTR(created_at, 1, 10) AS day, COUNT(*) AS cnt, COALESCE(SUM(duration_sec), 0) AS sec
            FROM study_sessions
            WHERE SUBSTR(created_at, 1, 10) >= ?
            GROUP BY SUBSTR(created_at, 1, 10)
            """,
            (start_day,),
        ).fetchall()
        vocab_days = conn.execute(
            """
            SELECT log_date AS day, (new_count + review_count + practice_count * 5) AS cnt
            FROM vocab_daily_logs
            WHERE log_date >= ?
            """,
            (start_day,),
        ).fetchall()

        settings_map = _read_settings_map(conn)

    cfg = _build_settings_dict(settings_map)

    # 聚合每日活跃度
    day_activity: dict[str, int] = {}
    for r in fsrs_days:
        day_activity[r["day"]] = day_activity.get(r["day"], 0) + int(r["cnt"])
    for r in session_days:
        # 每 10 分钟专注折算 5 点活跃度，至少记 3 点
        pts = max(3, int(r["sec"]) // 120)
        day_activity[r["day"]] = day_activity.get(r["day"], 0) + pts
    for r in vocab_days:
        day_activity[r["day"]] = max(day_activity.get(r["day"], 0), int(r["cnt"]))

    activity_heatmap = [{"day": d, "cnt": c} for d, c in sorted(day_activity.items())]

    # 计算全局连胜天数与断签预警
    today_active = day_activity.get(today, 0) > 0
    streak_days = 0
    cursor = date.today()
    while True:
        d_str = cursor.isoformat()
        if day_activity.get(d_str, 0) > 0:
            streak_days += 1
            cursor -= timedelta(days=1)
        elif d_str == today:
            cursor -= timedelta(days=1)
        else:
            break
    streak_at_risk = (not today_active) and (streak_days > 0)

    today_vocab = (
        dict(today_vocab_row)
        if today_vocab_row
        else {
            "log_date": today,
            "new_count": 0,
            "review_count": 0,
            "practice_count": 0,
            "target_new": cfg["vocab_target_new"],
            "target_review": cfg["vocab_target_review"],
        }
    )

    today_focus_min = round(int(today_focus_sec) / 60)
    vocab_done_total = int(today_vocab["new_count"]) + int(today_vocab["review_count"])
    vocab_target_total = max(1, int(today_vocab["target_new"]) + min(int(due_vocab), int(today_vocab["target_review"])))
    if vocab_total == 0:
        vocab_mission = {
            "key": "vocab",
            "title": "开启英语单词监督计划",
            "subtitle": "个人词库为空，一键导入内置 1900+ 高频学术词即可开背",
            "current": 0,
            "target": cfg["vocab_target_new"],
            "done": False,
            "pct": 0,
            "action_path": "/vocab",
            "action_label": "一键导词开背",
        }
    else:
        v_pct = min(100, round(vocab_done_total * 100 / vocab_target_total))
        vocab_mission = {
            "key": "vocab",
            "title": f"英语背词与复习（新学 {today_vocab['new_count']}/{today_vocab['target_new']} · 到期 {due_vocab}）",
            "subtitle": f"今日已背 {vocab_done_total} 词 · 语境应用 {today_vocab['practice_count']} 次",
            "current": vocab_done_total,
            "target": vocab_target_total,
            "done": vocab_done_total >= vocab_target_total,
            "pct": v_pct,
            "action_path": "/vocab",
            "action_label": "去背词打卡",
        }

    q_target = max(1, cfg["daily_question_target"])
    if questions_count == 0:
        exam_mission = {
            "key": "exam",
            "title": "建立首批题库并完成刷题",
            "subtitle": "可先上传一份资料后点「AI 依此出题」，或在考场导入试卷",
            "current": 0,
            "target": q_target,
            "done": False,
            "pct": 0,
            "action_path": "/library" if materials_count == 0 else "/exam",
            "action_label": "去建题/刷题",
        }
    else:
        q_pct = min(100, round(int(today_questions_done) * 100 / q_target))
        exam_mission = {
            "key": "exam",
            "title": f"每日刷题与错题复盘（到期 {due_questions} 题 · 错题 {wrong_count} 题）",
            "subtitle": f"今日已完成 {today_questions_done} / {q_target} 题",
            "current": int(today_questions_done),
            "target": q_target,
            "done": int(today_questions_done) >= q_target,
            "pct": q_pct,
            "action_path": "/exam",
            "action_label": "去刷题复盘",
        }

    f_target = max(10, cfg["daily_focus_target_min"])
    f_pct = min(100, round(today_focus_min * 100 / f_target))
    focus_mission = {
        "key": "focus",
        "title": f"每日沉浸专注时长（{today_focus_min} / {f_target} 分钟）",
        "subtitle": "点击顶栏番茄钟开启专注（自动播放白噪音，完成后自动记入今日学时）",
        "current": today_focus_min,
        "target": f_target,
        "done": today_focus_min >= f_target,
        "pct": f_pct,
        "action_path": "#pomodoro",
        "action_label": "开启番茄专注",
    }

    weak_nodes = [dict(r) for r in weak_nodes_rows]
    if weak_nodes:
        top_w = weak_nodes[0]
        weak_mission = {
            "key": "weak_node",
            "title": f"攻克薄弱知识点：《{top_w['title']}》",
            "subtitle": f"专题：{top_w['subject']} · 当前掌握度 {top_w['mastery']}% · 关联题 {top_w['q_count']} 道",
            "current": int(top_w["mastery"]),
            "target": 70,
            "done": False,
            "pct": min(100, round(int(top_w["mastery"]) * 100 / 70)),
            "action_path": f"/exam?node_id={top_w['id']}" if top_w["q_count"] > 0 else "/library?tab=graph",
            "action_label": "去攻克考点",
        }
    else:
        weak_mission = {
            "key": "weak_node",
            "title": "沉淀 1 份学习资料或 Obsidian 笔记",
            "subtitle": "支持 PDF / PPTX / Word / Excel / Markdown，上传自动生成知识图谱节点",
            "current": min(1, materials_count),
            "target": 1,
            "done": materials_count > 0,
            "pct": 100 if materials_count > 0 else 0,
            "action_path": "/library",
            "action_label": "去上传资料",
        }

    daily_mission = [vocab_mission, exam_mission, focus_mission, weak_mission]
    mission_pct = round(sum(m["pct"] for m in daily_mission) / len(daily_mission))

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
        "goal": {
            "title": cfg["goal_title"],
            "deadline": cfg["goal_deadline"],
            "days_left": _compute_days_left(cfg["goal_deadline"]),
        },
        "today_focus_min": today_focus_min,
        "today_questions_done": int(today_questions_done),
        "today_sessions": [dict(s) for s in today_sessions],
        "streak_days": streak_days,
        "streak_at_risk": streak_at_risk,
        "mission_pct": mission_pct,
        "daily_mission": daily_mission,
        "weak_nodes": weak_nodes,
        "today_vocab": today_vocab,
        "recent_materials": [dict(m) for m in recent_materials],
        "recent_attempts": [dict(a) for a in recent_attempts],
        "activity_heatmap": activity_heatmap,
        "settings": cfg,
    }


@router.post("/dashboard/daily-review")
async def generate_daily_coach_review() -> dict:
    """调用 AI 督导教练生成今日学习简报，并附带可直接导出至 Obsidian 的学习日记 Markdown。"""
    overview = get_dashboard_overview()
    snapshot = {
        "date": date.today().isoformat(),
        "goal": overview["goal"],
        "mission_pct": overview["mission_pct"],
        "streak_days": overview["streak_days"],
        "today_focus_min": overview["today_focus_min"],
        "today_questions_done": overview["today_questions_done"],
        "today_vocab": overview["today_vocab"],
        "counts": overview["counts"],
        "weak_nodes": overview["weak_nodes"],
    }
    try:
        review = await ai_generate_daily_review(snapshot)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"生成 AI 今日督导简报失败：{exc}") from exc

    today_str = date.today().isoformat()
    weak_lines = "\n".join(
        f"- [[{w['title']}]]（专题：{w['subject']}，掌握度 {w['mastery']}%）"
        for w in overview["weak_nodes"]
    ) or "- 暂无薄弱考点告警"
    advice_lines = "\n".join(f"- {a}" for a in (review.get("weak_advice") or []))
    step_lines = "\n".join(f"- [ ] {s}" for s in (review.get("tomorrow_steps") or []))

    diary_md = "\n".join(
        [
            "---",
            f"title: 学习督导日记-{today_str}",
            f"date: {today_str}",
            "tags:",
            "  - 学习复盘",
            "  - 霁岫工作台",
            "---",
            "",
            f"# {today_str} 学习复盘：{review.get('headline', '')}",
            "",
            f"> [!summary] 今日进度总评（综合达成率 {overview['mission_pct']}% · 连续打卡 {overview['streak_days']} 天）",
            f"> - 今日专注：{overview['today_focus_min']} 分钟 | 刷题：{overview['today_questions_done']} 道 | 背词：新学 {overview['today_vocab']['new_count']} / 复习 {overview['today_vocab']['review_count']}",
            f"> - 督导评语：{review.get('completion_comment', '')}",
            "",
            "## 重点薄弱知识点",
            weak_lines,
            "",
            "## 改进建议",
            advice_lines,
            "",
            "## 明日可执行计划",
            step_lines,
            "",
        ]
    )
    return {
        "review": review,
        "diary_markdown": diary_md,
        "filename": f"学习督导日记-{today_str}.md",
    }


@router.get("/settings")
def get_app_settings() -> dict:
    with get_db() as conn:
        m = _read_settings_map(conn)
    return _build_settings_dict(m)


@router.put("/settings")
def update_app_settings(body: SettingsUpdate) -> dict:
    now = utc_now_iso()
    updates: dict[str, str] = {}
    for field_name in (
        "vocab_target_new",
        "vocab_target_review",
        "pomodoro_focus_min",
        "pomodoro_break_min",
        "daily_focus_target_min",
        "daily_question_target",
        "goal_title",
        "goal_deadline",
    ):
        val = getattr(body, field_name)
        if val is not None:
            updates[field_name] = str(val).strip()

    with get_db() as conn:
        for k, v in updates.items():
            conn.execute(
                "INSERT OR REPLACE INTO app_settings(key, value, updated_at) VALUES (?, ?, ?)",
                (k, v, now),
            )
        m = _read_settings_map(conn)
    return {"ok": True, "settings": _build_settings_dict(m)}
