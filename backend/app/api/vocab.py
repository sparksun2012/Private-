from __future__ import annotations

import csv
import io
import json
import re
from datetime import date, timedelta
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.core.database import get_db, utc_now_iso
from app.core.security import require_auth
from app.services.ai_router import ai_vocab_practice_grade, ai_vocab_practice_generate
from app.services.fsrs_service import schedule_review
from app.services.parsers import decode_text_bytes, detect_binary_magic, is_binary_bytes

router = APIRouter(prefix="/api/vocab", tags=["vocab"], dependencies=[Depends(require_auth)])

VALID_WORD_RE = re.compile(r"^[A-Za-z][A-Za-z\s\-'.]{0,58}[A-Za-z.]?$")


class WordCreate(BaseModel):
    word: str = Field(..., min_length=1, max_length=80)
    phonetic: str = ""
    meaning: str = ""
    example_en: str = ""
    example_zh: str = ""
    source_tag: str = "手动添加"
    material_id: Optional[int] = None


class WordReviewRequest(BaseModel):
    rating: int = Field(..., ge=1, le=4)
    is_new_today: bool = False


class DailyGoalUpdate(BaseModel):
    target_new: int = Field(..., ge=1, le=500)
    target_review: int = Field(..., ge=1, le=1000)


class DailyManualLog(BaseModel):
    log_date: Optional[str] = None
    new_count: Optional[int] = Field(default=None, ge=0)
    review_count: Optional[int] = Field(default=None, ge=0)
    notes: Optional[str] = None


class PracticeGenerateRequest(BaseModel):
    word_ids: list[int] = Field(default_factory=list)
    limit: int = Field(default=8, ge=3, le=15)


class PracticeGradeRequest(BaseModel):
    target_words: list[str]
    prompt_text: str
    user_answer: str = Field(..., min_length=1)


class SeedFromDictRequest(BaseModel):
    tag_filter: str = ""  # 如 "考研/CET4"、"考研/CET6" 或 "" 表示全部内置高频词
    limit: int = Field(default=100, ge=10, le=2000)
    source_tag: str = "内置考研核心词"


def _today_str() -> str:
    return date.today().isoformat()


def _is_valid_vocab_word(word: str) -> bool:
    clean = word.strip()
    if not clean or len(clean) > 60:
        return False
    if any(ord(ch) < 32 for ch in clean):
        return False
    return bool(VALID_WORD_RE.match(clean))


def _bump_daily_log(conn, *, new_delta: int = 0, review_delta: int = 0, practice_delta: int = 0) -> None:
    today = _today_str()
    t_new = int(
        (conn.execute("SELECT value FROM app_settings WHERE key='vocab_target_new'").fetchone() or {"value": "20"})["value"]
    )
    t_rev = int(
        (conn.execute("SELECT value FROM app_settings WHERE key='vocab_target_review'").fetchone() or {"value": "40"})["value"]
    )
    conn.execute(
        """
        INSERT INTO vocab_daily_logs(log_date, new_count, review_count, practice_count, target_new, target_review)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(log_date) DO UPDATE SET
            new_count = new_count + excluded.new_count,
            review_count = review_count + excluded.review_count,
            practice_count = practice_count + excluded.practice_count
        """,
        (today, new_delta, review_delta, practice_delta, t_new, t_rev),
    )


@router.get("/template.csv")
def download_vocab_template() -> Response:
    """下载标准 UTF-8 BOM 词书导入 CSV 模板。"""
    csv_text = "word,phonetic,meaning\nparadigm,/ˈpærədaɪm/,n. 范式，典范\nscrutiny,/ˈskruːtəni/,n. 仔细审查，监督\n"
    return Response(
        content=("\ufeff" + csv_text).encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="vocab-template.csv"'},
    )


@router.get("/dict/lookup")
def lookup_dictionary(word: str = Query(..., min_length=1, max_length=80)) -> dict:
    """从内置开源离线词典毫秒级查词（不消耗 AI 额度）。"""
    clean = word.strip().lower()
    with get_db() as conn:
        exact = conn.execute("SELECT * FROM vocab_dict WHERE LOWER(word) = ?", (clean,)).fetchone()
        suggestions = conn.execute(
            "SELECT * FROM vocab_dict WHERE word LIKE ? ORDER BY collins DESC, word ASC LIMIT 10",
            (f"{clean}%",),
        ).fetchall()
    return {
        "exact": dict(exact) if exact else None,
        "suggestions": [dict(s) for s in suggestions],
    }


@router.get("/words")
def list_words(
    q: str = "",
    mastery_level: str = "",
    source_tag: str = "",
    material_id: Optional[int] = None,
    limit: int = Query(default=60, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> dict:
    clauses = []
    params: list = []
    if q.strip():
        like = f"%{q.strip()}%"
        clauses.append("(w.word LIKE ? OR w.meaning LIKE ?)")
        params.extend([like, like])
    if mastery_level.strip():
        clauses.append("w.mastery_level = ?")
        params.append(mastery_level.strip())
    if source_tag.strip():
        clauses.append("w.source_tag = ?")
        params.append(source_tag.strip())
    if material_id is not None:
        clauses.append("w.material_id = ?")
        params.append(material_id)

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_db() as conn:
        total = conn.execute(f"SELECT COUNT(*) AS c FROM vocab_words w {where_sql}", params).fetchone()["c"]
        rows = conn.execute(
            f"""
            SELECT w.*, m.title AS material_title
            FROM vocab_words w
            LEFT JOIN materials m ON w.material_id = m.id
            {where_sql}
            ORDER BY w.id DESC
            LIMIT ? OFFSET ?
            """,
            (*params, limit, offset),
        ).fetchall()
        sources = conn.execute(
            "SELECT source_tag, COUNT(*) AS cnt FROM vocab_words GROUP BY source_tag ORDER BY cnt DESC"
        ).fetchall()
    return {
        "total": int(total),
        "items": [dict(r) for r in rows],
        "sources": [s["source_tag"] for s in sources],
        "source_counts": [{"source_tag": s["source_tag"], "count": int(s["cnt"])} for s in sources],
    }


@router.post("/words")
def add_word(body: WordCreate) -> dict:
    """添加单词到个人词库；若未填释义且离线词典存在，则自动补全音标与释义。"""
    clean = body.word.strip()
    if not _is_valid_vocab_word(clean):
        raise HTTPException(status_code=400, detail="请输入合法的英文单词或短语（仅含英文字母、空格、连字符或撇号）")
    now = utc_now_iso()
    phonetic = body.phonetic.strip()
    meaning = body.meaning.strip()

    with get_db() as conn:
        if not meaning or not phonetic:
            dict_row = conn.execute(
                "SELECT phonetic, meaning FROM vocab_dict WHERE LOWER(word) = ?",
                (clean.lower(),),
            ).fetchone()
            if dict_row:
                phonetic = phonetic or dict_row["phonetic"]
                meaning = meaning or dict_row["meaning"]

        existing = conn.execute(
            "SELECT * FROM vocab_words WHERE LOWER(word) = ?", (clean.lower(),)
        ).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE vocab_words SET
                    phonetic = COALESCE(NULLIF(?, ''), phonetic),
                    meaning = COALESCE(NULLIF(?, ''), meaning),
                    example_en = COALESCE(NULLIF(?, ''), example_en),
                    example_zh = COALESCE(NULLIF(?, ''), example_zh),
                    material_id = COALESCE(material_id, ?),
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    phonetic,
                    meaning,
                    body.example_en.strip(),
                    body.example_zh.strip(),
                    body.material_id,
                    now,
                    existing["id"],
                ),
            )
            row = conn.execute("SELECT * FROM vocab_words WHERE id = ?", (existing["id"],)).fetchone()
            return {"item": dict(row), "created": False}

        cur = conn.execute(
            """
            INSERT INTO vocab_words
            (word, phonetic, meaning, example_en, example_zh, source_tag, material_id, mastery_level, due_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?)
            """,
            (
                clean,
                phonetic,
                meaning or "待补充释义",
                body.example_en.strip(),
                body.example_zh.strip(),
                body.source_tag.strip() or "手动添加",
                body.material_id,
                now,
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM vocab_words WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {"item": dict(row), "created": True}


@router.post("/words/seed-from-dict")
def seed_words_from_dict(body: SeedFromDictRequest) -> dict:
    """一键将内置离线考研/四六级高频词书导入个人词库，彻底解决冷启动空白问题。"""
    now = utc_now_iso()
    tag_filter = body.tag_filter.strip()
    source_tag = body.source_tag.strip() or (tag_filter or "内置考研核心词")

    with get_db() as conn:
        if tag_filter:
            dict_rows = conn.execute(
                """
                SELECT word, phonetic, meaning FROM vocab_dict
                WHERE tag LIKE ?
                ORDER BY collins DESC, word ASC
                LIMIT ?
                """,
                (f"%{tag_filter}%", body.limit),
            ).fetchall()
        else:
            dict_rows = conn.execute(
                """
                SELECT word, phonetic, meaning FROM vocab_dict
                ORDER BY collins DESC, word ASC
                LIMIT ?
                """,
                (body.limit,),
            ).fetchall()

        imported = 0
        for d in dict_rows:
            res = conn.execute(
                """
                INSERT OR IGNORE INTO vocab_words
                (word, phonetic, meaning, source_tag, mastery_level, due_at, created_at, updated_at)
                VALUES (?, ?, ?, ?, 'new', ?, ?, ?)
                """,
                (d["word"], d["phonetic"], d["meaning"], source_tag, now, now, now),
            )
            if res.rowcount > 0:
                imported += 1

    return {
        "imported_count": imported,
        "candidates": len(dict_rows),
        "source_tag": source_tag,
    }


@router.delete("/words/by-source")
def delete_words_by_source(source_tag: str = Query(..., min_length=1)) -> dict:
    """按来源标签一键批量清空误导或已毕业词书。"""
    with get_db() as conn:
        res = conn.execute("DELETE FROM vocab_words WHERE source_tag = ?", (source_tag.strip(),))
    return {"ok": True, "deleted_count": int(res.rowcount)}


@router.delete("/words/{word_id}")
def delete_word(word_id: int) -> dict:
    with get_db() as conn:
        conn.execute("DELETE FROM vocab_words WHERE id = ?", (word_id,))
    return {"ok": True}


@router.post("/import")
async def import_vocab_file(
    file: UploadFile = File(...),
    source_tag: str = Form(default="导入词书"),
    also_add_to_dict: bool = Form(default=False),
) -> dict:
    """支持上传纯文本 CSV / TXT 词书批量入库，严防 PPT/PDF/ZIP 等二进制文件误传污染。"""
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="上传词书文件为空")

    fname = file.filename or "vocab.txt"
    suffix = Path(fname).suffix.lower()
    if suffix not in (".csv", ".txt"):
        raise HTTPException(
            status_code=400,
            detail=f"词书导入仅支持 .csv 或 .txt 纯文本文件（检测到「{suffix or '未知格式'}」）。如要上传课件/文档资料（PDF/PPTX/Word），请前往「资料与知识图谱」页面！",
        )

    magic = detect_binary_magic(raw_bytes)
    if magic is not None or is_binary_bytes(raw_bytes):
        raise HTTPException(
            status_code=400,
            detail="检测到上传文件为二进制格式（如 PPTX/ZIP/PDF/Office 文件），已拦截导入以防污染词库。请下载 CSV 模板或上传标准纯文本词表。",
        )

    raw = decode_text_bytes(raw_bytes)
    if not raw.strip():
        raise HTTPException(status_code=400, detail="上传词书文件无有效文本")

    entries: list[tuple[str, str, str]] = []
    skipped_invalid = 0

    if suffix == ".csv":
        reader = csv.DictReader(io.StringIO(raw))
        fieldnames = [f.strip().lstrip("\ufeff").lower() for f in (reader.fieldnames or [])]
        if fieldnames and any(k in fieldnames for k in ("word", "单词")):
            for row in reader:
                norm = {k.strip().lstrip("\ufeff").lower(): (v or "").strip() for k, v in row.items() if k}
                w = norm.get("word") or norm.get("单词") or ""
                ph = norm.get("phonetic") or norm.get("音标") or ""
                m = norm.get("meaning") or norm.get("translation") or norm.get("释义") or ""
                if _is_valid_vocab_word(w):
                    entries.append((w, ph, m))
                elif w:
                    skipped_invalid += 1
        else:
            for row in csv.reader(io.StringIO(raw)):
                if row and row[0].strip():
                    w = row[0].strip()
                    m = row[1].strip() if len(row) > 1 else ""
                    if _is_valid_vocab_word(w):
                        entries.append((w, "", m))
                    else:
                        skipped_invalid += 1
    else:
        for line in raw.splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = re.split(r"[\t|]+|\s{2,}", line, maxsplit=1)
            w = parts[0].strip()
            m = parts[1].strip() if len(parts) > 1 else ""
            if _is_valid_vocab_word(w):
                entries.append((w, "", m))
            else:
                skipped_invalid += 1

    if not entries:
        raise HTTPException(
            status_code=400,
            detail="未在文件中解析到合法的英文单词，请确认每行开头为英文单词或使用标准 CSV 模板",
        )

    now = utc_now_iso()
    imported = 0
    with get_db() as conn:
        for w, ph, m in entries:
            if not m or not ph:
                d = conn.execute(
                    "SELECT phonetic, meaning FROM vocab_dict WHERE LOWER(word) = ?", (w.lower(),)
                ).fetchone()
                if d:
                    ph = ph or d["phonetic"]
                    m = m or d["meaning"]

            if also_add_to_dict and m and _is_valid_vocab_word(w):
                conn.execute(
                    "INSERT OR IGNORE INTO vocab_dict(word, phonetic, meaning, tag, collins) VALUES (?, ?, ?, ?, 1)",
                    (w, ph, m, source_tag),
                )

            res = conn.execute(
                """
                INSERT OR IGNORE INTO vocab_words
                (word, phonetic, meaning, source_tag, mastery_level, due_at, created_at, updated_at)
                VALUES (?, ?, ?, ?, 'new', ?, ?, ?)
                """,
                (w, ph, m or "待补充释义", source_tag, now, now, now),
            )
            if res.rowcount > 0:
                imported += 1

    return {
        "imported_count": imported,
        "total_parsed": len(entries),
        "skipped_invalid": skipped_invalid,
    }


@router.get("/review-queue")
def get_vocab_review_queue(
    limit: int = Query(default=25, ge=1, le=100),
    material_id: Optional[int] = None,
    source_tag: str = "",
) -> dict:
    """获取当前待学新词 + 到期 FSRS 复习词队列（支持按资料或词书来源定向背诵）。"""
    now = utc_now_iso()
    extra_clauses = []
    extra_params: list = []
    if material_id is not None:
        extra_clauses.append("w.material_id = ?")
        extra_params.append(material_id)
    if source_tag.strip():
        extra_clauses.append("w.source_tag = ?")
        extra_params.append(source_tag.strip())
    extra_sql = (" AND " + " AND ".join(extra_clauses)) if extra_clauses else ""

    with get_db() as conn:
        due_rows = conn.execute(
            f"""
            SELECT w.*, m.title AS material_title
            FROM vocab_words w
            LEFT JOIN materials m ON w.material_id = m.id
            WHERE w.mastery_level != 'new' AND (w.due_at = '' OR w.due_at <= ?) {extra_sql}
            ORDER BY w.due_at ASC
            LIMIT ?
            """,
            (now, *extra_params, limit),
        ).fetchall()
        remain = max(0, limit - len(due_rows))
        new_rows = []
        if remain > 0:
            new_rows = conn.execute(
                f"""
                SELECT w.*, m.title AS material_title
                FROM vocab_words w
                LEFT JOIN materials m ON w.material_id = m.id
                WHERE w.mastery_level = 'new' {extra_sql}
                ORDER BY w.id ASC
                LIMIT ?
                """,
                (*extra_params, remain),
            ).fetchall()
    return {
        "due_items": [dict(r) for r in due_rows],
        "new_items": [dict(r) for r in new_rows],
    }


@router.post("/words/{word_id}/review")
def review_vocab_word(word_id: int, body: WordReviewRequest) -> dict:
    """提交单词背诵 FSRS 评分，更新掌握程度与今日单词监督统计。"""
    now = utc_now_iso()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM vocab_words WHERE id = ?", (word_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="单词不存在")

        was_new = row["mastery_level"] == "new"
        res = schedule_review(row["fsrs_state"], body.rating)
        lapses_delta = 1 if (body.rating == 1 and not was_new) else 0

        conn.execute(
            """
            UPDATE vocab_words SET
                fsrs_state = ?, due_at = ?, mastery_level = ?,
                reps = reps + 1, lapses = lapses + ?, updated_at = ?
            WHERE id = ?
            """,
            (res["fsrs_state"], res["due_at"], res["mastery_level"], lapses_delta, now, word_id),
        )
        conn.execute(
            "INSERT INTO fsrs_review_logs(target_type, target_id, rating, reviewed_at) VALUES ('vocab', ?, ?, ?)",
            (word_id, body.rating, now),
        )
        _bump_daily_log(
            conn,
            new_delta=1 if (was_new or body.is_new_today) else 0,
            review_delta=0 if was_new else 1,
        )
        updated = conn.execute("SELECT * FROM vocab_words WHERE id = ?", (word_id,)).fetchone()
    return {"item": dict(updated), "schedule": res}


@router.get("/stats")
def get_vocab_stats() -> dict:
    """返回单词量总览、掌握程度漏斗、今日目标完成度及近 30 天监督曲线。"""
    today = _today_str()
    start_day = (date.today() - timedelta(days=29)).isoformat()
    with get_db() as conn:
        total = conn.execute("SELECT COUNT(*) AS c FROM vocab_words").fetchone()["c"]
        dict_total = conn.execute("SELECT COUNT(*) AS c FROM vocab_dict").fetchone()["c"]
        breakdown_rows = conn.execute(
            "SELECT mastery_level, COUNT(*) AS c FROM vocab_words GROUP BY mastery_level"
        ).fetchall()
        today_row = conn.execute(
            "SELECT * FROM vocab_daily_logs WHERE log_date = ?", (today,)
        ).fetchone()
        history_rows = conn.execute(
            "SELECT * FROM vocab_daily_logs WHERE log_date >= ? ORDER BY log_date ASC",
            (start_day,),
        ).fetchall()
        t_new = int(
            (conn.execute("SELECT value FROM app_settings WHERE key='vocab_target_new'").fetchone() or {"value": "20"})["value"]
        )
        t_rev = int(
            (conn.execute("SELECT value FROM app_settings WHERE key='vocab_target_review'").fetchone() or {"value": "40"})["value"]
        )
        due_now = conn.execute(
            "SELECT COUNT(*) AS c FROM vocab_words WHERE mastery_level != 'new' AND (due_at = '' OR due_at <= ?)",
            (utc_now_iso(),),
        ).fetchone()["c"]
        practice_logs = conn.execute(
            "SELECT * FROM vocab_practice_logs ORDER BY id DESC LIMIT 10"
        ).fetchall()

    levels = {"new": 0, "learning": 0, "review": 0, "mastered": 0}
    for r in breakdown_rows:
        levels[r["mastery_level"]] = r["c"]

    today_stats = (
        dict(today_row)
        if today_row
        else {
            "log_date": today,
            "new_count": 0,
            "review_count": 0,
            "practice_count": 0,
            "target_new": t_new,
            "target_review": t_rev,
            "notes": "",
        }
    )

    history_map = {r["log_date"]: dict(r) for r in history_rows}
    streak = 0
    cursor = date.today()
    while True:
        d_str = cursor.isoformat()
        rec = history_map.get(d_str)
        if rec and (rec["new_count"] + rec["review_count"] + rec["practice_count"]) > 0:
            streak += 1
            cursor -= timedelta(days=1)
        elif d_str == today:
            cursor -= timedelta(days=1)
        else:
            break

    return {
        "total_words": total,
        "dict_total": dict_total,
        "due_now": due_now,
        "mastery_breakdown": levels,
        "today": today_stats,
        "streak_days": streak,
        "daily_history": [dict(r) for r in history_rows],
        "recent_practices": [dict(p) for p in practice_logs],
    }


@router.post("/daily-goal")
def update_daily_goal(body: DailyGoalUpdate) -> dict:
    now = utc_now_iso()
    today = _today_str()
    with get_db() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO app_settings(key, value, updated_at) VALUES ('vocab_target_new', ?, ?)",
            (str(body.target_new), now),
        )
        conn.execute(
            "INSERT OR REPLACE INTO app_settings(key, value, updated_at) VALUES ('vocab_target_review', ?, ?)",
            (str(body.target_review), now),
        )
        conn.execute(
            """
            INSERT INTO vocab_daily_logs(log_date, target_new, target_review)
            VALUES (?, ?, ?)
            ON CONFLICT(log_date) DO UPDATE SET
                target_new = excluded.target_new,
                target_review = excluded.target_review
            """,
            (today, body.target_new, body.target_review),
        )
    return {"ok": True}


@router.post("/daily-log")
def upsert_manual_daily_log(body: DailyManualLog) -> dict:
    """支持同步外部背词 App 的每日人工监督补录。"""
    target_date = body.log_date or _today_str()
    with get_db() as conn:
        existing = conn.execute(
            "SELECT * FROM vocab_daily_logs WHERE log_date = ?", (target_date,)
        ).fetchone()
        t_new = int(
            (conn.execute("SELECT value FROM app_settings WHERE key='vocab_target_new'").fetchone() or {"value": "20"})["value"]
        )
        t_rev = int(
            (conn.execute("SELECT value FROM app_settings WHERE key='vocab_target_review'").fetchone() or {"value": "40"})["value"]
        )
        if existing:
            conn.execute(
                """
                UPDATE vocab_daily_logs SET
                    new_count = COALESCE(?, new_count),
                    review_count = COALESCE(?, review_count),
                    notes = COALESCE(?, notes)
                WHERE log_date = ?
                """,
                (body.new_count, body.review_count, body.notes, target_date),
            )
        else:
            conn.execute(
                """
                INSERT INTO vocab_daily_logs(log_date, new_count, review_count, target_new, target_review, notes)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (target_date, body.new_count or 0, body.review_count or 0, t_new, t_rev, body.notes or ""),
            )
        row = conn.execute("SELECT * FROM vocab_daily_logs WHERE log_date = ?", (target_date,)).fetchone()
    return {"item": dict(row)}


@router.post("/practice/generate")
async def generate_vocab_practice(body: PracticeGenerateRequest) -> dict:
    """抽取今日新学/薄弱单词，由 AI 生成考研难度微阅读与造句应用挑战。"""
    with get_db() as conn:
        if body.word_ids:
            placeholders = ",".join("?" for _ in body.word_ids)
            rows = conn.execute(
                f"SELECT word, meaning FROM vocab_words WHERE id IN ({placeholders})",
                body.word_ids,
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT word, meaning FROM vocab_words
                ORDER BY lapses DESC, CASE mastery_level WHEN 'learning' THEN 0 WHEN 'new' THEN 1 ELSE 2 END, id DESC
                LIMIT ?
                """,
                (body.limit,),
            ).fetchall()
    if len(rows) < 2:
        raise HTTPException(
            status_code=400,
            detail="个人词库至少需要 2 个单词才能生成语境应用练习。可先点击「一键导入内置高频词」开始！",
        )
    try:
        result = await ai_vocab_practice_generate([dict(r) for r in rows])
        return result
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI 生成单词应用失败：{exc}") from exc


@router.post("/practice/grade")
async def grade_vocab_practice(body: PracticeGradeRequest) -> dict:
    """AI 批改用户的造句/翻译应用作答并记录每日应用完成度。"""
    try:
        feedback = await ai_vocab_practice_grade(body.target_words, body.prompt_text, body.user_answer)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI 批改失败：{exc}") from exc

    now = utc_now_iso()
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO vocab_practice_logs(words_json, prompt_text, user_answer, ai_feedback, score, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                json.dumps(body.target_words, ensure_ascii=False),
                body.prompt_text,
                body.user_answer,
                json.dumps(feedback, ensure_ascii=False),
                feedback["score"],
                now,
            ),
        )
        conn.execute(
            """
            INSERT INTO study_sessions(session_type, duration_sec, subject, ref_type, summary, created_at)
            VALUES ('vocab', 300, '英语词汇', 'vocab', ?, ?)
            """,
            (f"AI 语境造句实战得分 {feedback['score']}", now),
        )
        _bump_daily_log(conn, practice_delta=1)
    return feedback
