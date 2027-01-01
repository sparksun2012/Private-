from __future__ import annotations

import io
import json
from typing import Any, Optional
from urllib.parse import quote

import openpyxl
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.core.database import get_db, utc_now_iso
from app.core.security import require_auth
from app.services.ai_router import (
    ai_generate_questions,
    ai_grade_essay,
    ai_parse_raw_exam_text,
)
from app.services.exporter import (
    build_markdown_download_headers,
    export_wrong_questions_markdown,
)
from app.services.fsrs_service import schedule_review
from app.services.grader import grade_objective_question
from app.services.parsers import (
    extract_text_from_file,
    parse_excel_questions,
    parse_text_questions_heuristic,
)

router = APIRouter(prefix="/api", tags=["questions-exams"], dependencies=[Depends(require_auth)])


class OptionItem(BaseModel):
    key: str
    text: str


class QuestionCreate(BaseModel):
    group_id: Optional[int] = None
    subject: str = "综合"
    q_type: str = Field(..., pattern="^(single|multiple|indefinite|judge|fill|essay)$")
    stem: str = Field(..., min_length=1)
    options: list[OptionItem] = Field(default_factory=list)
    answer: list[str] = Field(default_factory=list)
    analysis: str = ""
    rubric: list[str] = Field(default_factory=list)
    difficulty: int = Field(default=2, ge=1, le=5)
    source: str = "手动录入"
    source_material_id: Optional[int] = None
    node_id: Optional[int] = None


class QuestionGroupCreate(BaseModel):
    subject: str = "综合"
    title: str = Field(..., min_length=1)
    material_text: str = Field(..., min_length=1)
    source: str = "手动录入"
    node_id: Optional[int] = None


class AIGenerateQuestionReq(BaseModel):
    material_id: Optional[int] = None
    node_id: Optional[int] = None
    source_text: str = ""
    subject: str = "综合"
    q_types: list[str] = Field(default_factory=lambda: ["single", "essay"])
    count: int = Field(default=5, ge=1, le=15)
    include_group: bool = False
    save_directly: bool = True


class QuickStartExamReq(BaseModel):
    title: str = "自主练习"
    subject: str = ""
    mode: str = Field(default="practice", pattern="^(memorize|practice|exam)$")
    duration_sec: int = Field(default=3600, ge=60, le=14400)
    question_ids: list[int] = Field(default_factory=list)
    node_id: Optional[int] = None
    material_id: Optional[int] = None
    only_wrong: bool = False
    limit: int = Field(default=20, ge=1, le=150)


class SubmitAnswerItem(BaseModel):
    question_id: int
    user_answer: Any = ""
    user_note: str = ""


class SubmitAttemptReq(BaseModel):
    answers: list[SubmitAnswerItem]
    use_ai_for_essay: bool = True
    duration_sec: int = Field(default=0, ge=0, le=28800)


class SingleQuestionCheckReq(BaseModel):
    user_answer: Any = ""
    use_ai_for_essay: bool = True


class QuestionReviewReq(BaseModel):
    rating: int = Field(..., ge=1, le=4)


def _deserialize_question(row: dict) -> dict:
    d = dict(row)
    d["options"] = json.loads(d.pop("options_json", "[]") or "[]")
    d["answer"] = json.loads(d.pop("answer_json", "[]") or "[]")
    d["rubric"] = json.loads(d.pop("rubric_json", "[]") or "[]")
    return d


def _insert_question_batch(
    conn: Any,
    questions: list[dict],
    *,
    group_id: Optional[int],
    source: str,
    node_id: Optional[int],
    source_material_id: Optional[int] = None,
    valid_node_ids: Optional[set[int]] = None,
) -> list[int]:
    now = utc_now_iso()
    created_ids: list[int] = []
    group_cache: dict[str, int] = {}

    for item in questions:
        local_group_id = group_id
        g_title = str(item.get("group_title") or "").strip()
        m_text = str(item.get("material_text") or "").strip()
        if local_group_id is None and g_title and m_text:
            if g_title in group_cache:
                local_group_id = group_cache[g_title]
            else:
                g_cur = conn.execute(
                    """
                    INSERT INTO question_groups(subject, title, material_text, source, node_id, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (item.get("subject") or "综合", g_title, m_text, source, node_id, now),
                )
                local_group_id = g_cur.lastrowid
                group_cache[g_title] = local_group_id

        # 优先使用 AI 精准匹配的合法 node_id，其次回落到显式/兜底 node_id
        item_node_id = item.get("node_id")
        if item_node_id is not None:
            try:
                item_node_id = int(item_node_id)
                if valid_node_ids is not None and item_node_id not in valid_node_ids:
                    item_node_id = None
            except (TypeError, ValueError):
                item_node_id = None
        final_node_id = item_node_id if item_node_id is not None else node_id

        q_cur = conn.execute(
            """
            INSERT INTO questions
            (group_id, subject, q_type, stem, options_json, answer_json, analysis, rubric_json, difficulty, source, source_material_id, node_id, due_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                local_group_id,
                item.get("subject") or "综合",
                item.get("q_type") or "single",
                item["stem"],
                json.dumps(item.get("options") or [], ensure_ascii=False),
                json.dumps(item.get("answer") or [], ensure_ascii=False),
                item.get("analysis") or "",
                json.dumps(item.get("rubric") or [], ensure_ascii=False),
                int(item.get("difficulty") or 2),
                source,
                source_material_id,
                final_node_id,
                now,
                now,
                now,
            ),
        )
        created_ids.append(int(q_cur.lastrowid))
    return created_ids


@router.get("/questions/template.xlsx")
def download_questions_excel_template() -> Response:
    """下载标准化 Excel 真题批量导入模板（含单选/多选/不定项/材料分屏示例）。"""
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "题库导入模板"
    ws.append(["题型", "题干", "A", "B", "C", "D", "答案", "解析", "专题", "难度", "材料标题", "材料正文"])
    ws.append([
        "单选",
        "实践是检验真理的唯一标准是因为实践具有？",
        "主观性",
        "客观物质性",
        "直接现实性",
        "普遍性",
        "C",
        "实践能够把主观认识与客观实际直接联系起来检验真伪。",
        "考研政治",
        2,
        "",
        "",
    ])
    ws.append([
        "不定项",
        "下列关于法律行为效力的说法，正确的有？",
        "无民事行为能力人独立实施的民事法律行为无效",
        "恶意串通损害他人合法权益的法律行为无效",
        "违背公序良俗的法律行为无效",
        "所有合同都必须书面订立才生效",
        "ABC",
        "一般合同口头亦可成立，D 错误。",
        "法考民法",
        3,
        "民事行为效力综合案例",
        "甲（7岁）未经法定代理人同意，用压岁钱购买了一部高价手机……",
    ])
    ws.append([
        "简答",
        "简述矛盾的普遍性与特殊性的辩证关系。",
        "",
        "",
        "",
        "",
        "矛盾的普遍性寓于特殊性之中，并通过特殊性表现出来；没有特殊性就没有普遍性。",
        "作答需包含共性与个性的相互联结与转化。",
        "考研政治",
        3,
        "",
        "",
    ])
    buf = io.BytesIO()
    wb.save(buf)
    encoded = quote("霁岫题库批量导入模板.xlsx", safe="")
    return Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f'attachment; filename="questions-template.xlsx"; filename*=UTF-8\'\'{encoded}'
        },
    )


@router.get("/questions")
def list_questions(
    subject: str = "",
    q_type: str = "",
    only_wrong: bool = False,
    node_id: Optional[int] = None,
    material_id: Optional[int] = None,
    q: str = "",
    limit: int = Query(default=100, ge=1, le=500),
) -> dict:
    clauses = []
    params: list = []
    if subject.strip():
        clauses.append("q.subject = ?")
        params.append(subject.strip())
    if q_type.strip():
        clauses.append("q.q_type = ?")
        params.append(q_type.strip())
    if only_wrong:
        clauses.append("q.wrong_count > 0")
    if node_id is not None:
        clauses.append("q.node_id = ?")
        params.append(node_id)
    if material_id is not None:
        clauses.append(
            "(q.source_material_id = ? OR q.node_id IN (SELECT id FROM knowledge_nodes WHERE source_material_id = ?))"
        )
        params.extend([material_id, material_id])
    if q.strip():
        like = f"%{q.strip()}%"
        clauses.append("(q.stem LIKE ? OR q.analysis LIKE ?)")
        params.extend([like, like])

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_db() as conn:
        rows = conn.execute(
            f"""
            SELECT q.*,
                   g.title AS group_title,
                   g.material_text AS group_material_text,
                   n.title AS node_title,
                   m.title AS source_material_title
            FROM questions q
            LEFT JOIN question_groups g ON q.group_id = g.id
            LEFT JOIN knowledge_nodes n ON q.node_id = n.id
            LEFT JOIN materials m ON q.source_material_id = m.id
            {where_sql}
            ORDER BY q.id DESC
            LIMIT ?
            """,
            (*params, limit),
        ).fetchall()
        subjects = conn.execute("SELECT DISTINCT subject FROM questions ORDER BY subject").fetchall()
        filter_node_title = ""
        filter_material_title = ""
        if node_id is not None:
            nr = conn.execute("SELECT title FROM knowledge_nodes WHERE id = ?", (node_id,)).fetchone()
            if nr:
                filter_node_title = nr["title"]
        if material_id is not None:
            mr = conn.execute("SELECT title FROM materials WHERE id = ?", (material_id,)).fetchone()
            if mr:
                filter_material_title = mr["title"]
    return {
        "items": [_deserialize_question(dict(r)) for r in rows],
        "subjects": [s["subject"] for s in subjects],
        "filter_node_title": filter_node_title,
        "filter_material_title": filter_material_title,
    }


@router.post("/questions")
def create_question(body: QuestionCreate) -> dict:
    with get_db() as conn:
        ids = _insert_question_batch(
            conn,
            [
                {
                    "subject": body.subject,
                    "q_type": body.q_type,
                    "stem": body.stem,
                    "options": [o.model_dump() for o in body.options],
                    "answer": body.answer,
                    "analysis": body.analysis,
                    "rubric": body.rubric,
                    "difficulty": body.difficulty,
                }
            ],
            group_id=body.group_id,
            source=body.source,
            node_id=body.node_id,
            source_material_id=body.source_material_id,
        )
        row = conn.execute("SELECT * FROM questions WHERE id = ?", (ids[0],)).fetchone()
    return {"item": _deserialize_question(dict(row))}


@router.post("/question-groups")
def create_question_group(body: QuestionGroupCreate) -> dict:
    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO question_groups(subject, title, material_text, source, node_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (body.subject, body.title, body.material_text, body.source, body.node_id, utc_now_iso()),
        )
        row = conn.execute("SELECT * FROM question_groups WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {"item": dict(row)}


@router.delete("/questions/{question_id}")
def delete_question(question_id: int) -> dict:
    with get_db() as conn:
        conn.execute("DELETE FROM questions WHERE id = ?", (question_id,))
    return {"ok": True}


@router.post("/questions/import-file")
async def import_questions_from_file(
    file: UploadFile = File(...),
    subject: str = Form(default="真题导入"),
    node_id: Optional[int] = Form(default=None),
    use_ai_fallback: bool = Form(default=True),
) -> dict:
    """支持批量导入 Excel(.xlsx)、Word(.docx)、PPT(.pptx)、PDF、Markdown/TXT 真题试卷。"""
    raw = await file.read()
    fname = file.filename or "exam.txt"
    if not raw:
        raise HTTPException(status_code=400, detail="导入文件为空")

    try:
        if fname.lower().endswith(".xlsx"):
            questions = parse_excel_questions(raw, default_subject=subject)
        else:
            _ftype, text_content, _meta = extract_text_from_file(raw, fname)
            questions = parse_text_questions_heuristic(text_content, default_subject=subject)
            if not questions and use_ai_fallback:
                try:
                    questions = await ai_parse_raw_exam_text(text_content, subject=subject)
                except Exception as exc:
                    raise HTTPException(status_code=502, detail=f"常规格式未匹配，且 AI 辅助提取失败：{exc}") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not questions:
        raise HTTPException(status_code=400, detail="未从文件中提取到有效题目，请检查排版或启用 AI 提取")

    with get_db() as conn:
        ids = _insert_question_batch(conn, questions, group_id=None, source=f"导入:{fname}", node_id=node_id)
    return {"imported_count": len(ids), "question_ids": ids}


@router.post("/questions/ai-generate")
async def generate_questions_by_ai(body: AIGenerateQuestionReq) -> dict:
    """基于学习资料正文、知识节点或粘贴文本，由 AI 智能出题并自动绑定知识节点与来源资料。"""
    text = body.source_text.strip()
    source_label = "AI出题"
    effective_subject = body.subject.strip() or "综合"
    fallback_node_id = body.node_id
    effective_material_id = body.material_id
    available_nodes: list[dict[str, Any]] = []

    with get_db() as conn:
        if body.material_id is not None:
            mat = conn.execute(
                "SELECT id, title, subject, content_text, is_scanned FROM materials WHERE id = ?",
                (body.material_id,),
            ).fetchone()
            if not mat:
                raise HTTPException(status_code=404, detail="关联资料不存在")
            if not text and not (mat["content_text"] or "").strip():
                if mat["is_scanned"]:
                    raise HTTPException(
                        status_code=400,
                        detail="该扫描版 PDF 尚未提取文字，请先在资料页点击「AI 视觉提取文字」后再出题",
                    )
                raise HTTPException(status_code=400, detail="该资料正文为空，无法出题")
            text = text or mat["content_text"]
            source_label = f"AI出题:{mat['title']}"
            if effective_subject in ("综合", "默认专题") and mat["subject"]:
                effective_subject = mat["subject"]

            # 查询该资料下所有关联知识点，让 AI 精准匹配每题对应的 node_id，并自动兜底主节点
            n_rows = conn.execute(
                """
                SELECT DISTINCT n.id, n.title
                FROM knowledge_nodes n
                WHERE n.source_material_id = ?
                   OR n.id IN (
                       SELECT target_node_id FROM knowledge_links
                       WHERE source_type = 'material' AND source_id = ?
                   )
                ORDER BY n.id ASC
                """,
                (body.material_id, body.material_id),
            ).fetchall()
            available_nodes = [dict(r) for r in n_rows]
            if fallback_node_id is None and available_nodes:
                fallback_node_id = int(available_nodes[0]["id"])

        if body.node_id is not None and not text:
            nd = conn.execute(
                "SELECT id, title, subject, summary, source_material_id FROM knowledge_nodes WHERE id = ?",
                (body.node_id,),
            ).fetchone()
            if not nd:
                raise HTTPException(status_code=404, detail="知识节点不存在")
            if effective_subject in ("综合", "默认专题") and nd["subject"]:
                effective_subject = nd["subject"]
            if effective_material_id is None and nd["source_material_id"]:
                effective_material_id = int(nd["source_material_id"])
            # 若该节点关联了资料正文，带上部分资料正文以提升出题精准度
            mat_snippet = ""
            if nd["source_material_id"]:
                m_row = conn.execute(
                    "SELECT content_text FROM materials WHERE id = ?", (nd["source_material_id"],)
                ).fetchone()
                if m_row and m_row["content_text"]:
                    mat_snippet = f"\n\n关联原文参考：\n{m_row['content_text'][:5000]}"
            text = f"知识点：{nd['title']}\n要点总结：{nd['summary']}{mat_snippet}"
            source_label = f"AI出题:{nd['title']}"

    if not text:
        raise HTTPException(status_code=400, detail="请提供文本、学习资料或知识节点作为出题依据")

    try:
        generated = await ai_generate_questions(
            source_text=text,
            subject=effective_subject,
            q_types=body.q_types,
            count=body.count,
            include_group=body.include_group,
            available_nodes=available_nodes if body.node_id is None else None,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI 出题失败：{exc}") from exc

    saved_ids: list[int] = []
    valid_ids = {int(n["id"]) for n in available_nodes} if available_nodes else None
    if body.save_directly:
        with get_db() as conn:
            g_id = None
            g_title = str(generated.get("group_title") or "").strip()
            m_text = str(generated.get("material_text") or "").strip()
            if g_title and m_text:
                g_cur = conn.execute(
                    """
                    INSERT INTO question_groups(subject, title, material_text, source, node_id, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (effective_subject, g_title, m_text, source_label, fallback_node_id, utc_now_iso()),
                )
                g_id = g_cur.lastrowid
            q_list = generated.get("questions", [])
            for q in q_list:
                q["subject"] = effective_subject
            saved_ids = _insert_question_batch(
                conn,
                q_list,
                group_id=g_id,
                source=source_label,
                node_id=fallback_node_id,
                source_material_id=effective_material_id,
                valid_node_ids=valid_ids,
            )

    return {
        "generated": generated,
        "saved_ids": saved_ids,
        "bound_node_id": fallback_node_id,
        "bound_material_id": effective_material_id,
    }


@router.post("/exams/quick-start")
def quick_start_exam(body: QuickStartExamReq) -> dict:
    """快速组卷并开启练习/背题/倒计时仿真模考会话，支持按专题、知识节点或来源资料精准抽题。"""
    with get_db() as conn:
        if body.question_ids:
            placeholders = ",".join("?" for _ in body.question_ids)
            rows = conn.execute(
                f"""
                SELECT q.*, g.title AS group_title, g.material_text AS group_material_text, n.title AS node_title
                FROM questions q
                LEFT JOIN question_groups g ON q.group_id = g.id
                LEFT JOIN knowledge_nodes n ON q.node_id = n.id
                WHERE q.id IN ({placeholders})
                """,
                body.question_ids,
            ).fetchall()
        else:
            clauses = []
            params: list = []
            if body.subject.strip():
                clauses.append("q.subject = ?")
                params.append(body.subject.strip())
            if body.node_id is not None:
                clauses.append("q.node_id = ?")
                params.append(body.node_id)
            if body.material_id is not None:
                clauses.append(
                    "(q.source_material_id = ? OR q.node_id IN (SELECT id FROM knowledge_nodes WHERE source_material_id = ?))"
                )
                params.extend([body.material_id, body.material_id])
            if body.only_wrong:
                clauses.append("q.wrong_count > 0")
            where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            rows = conn.execute(
                f"""
                SELECT q.*, g.title AS group_title, g.material_text AS group_material_text, n.title AS node_title
                FROM questions q
                LEFT JOIN question_groups g ON q.group_id = g.id
                LEFT JOIN knowledge_nodes n ON q.node_id = n.id
                {where_sql}
                ORDER BY COALESCE(q.group_id, 999999), q.id ASC
                LIMIT ?
                """,
                (*params, body.limit),
            ).fetchall()

        if not rows:
            raise HTTPException(status_code=400, detail="当前筛选条件下没有可用题目，请先导入或基于资料/考点 AI 出题")

        questions = [_deserialize_question(dict(r)) for r in rows]
        q_ids = [q["id"] for q in questions]
        total_score = sum(10.0 if q["q_type"] == "essay" else 2.0 for q in questions)
        now = utc_now_iso()

        ex_cur = conn.execute(
            """
            INSERT INTO exams(title, subject, mode, duration_sec, question_ids_json, total_score, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (body.title, body.subject or "综合", body.mode, body.duration_sec, json.dumps(q_ids), total_score, now),
        )
        exam_id = ex_cur.lastrowid

        att_cur = conn.execute(
            """
            INSERT INTO exam_attempts(exam_id, title, mode, status, started_at, total_score)
            VALUES (?, ?, ?, 'in_progress', ?, ?)
            """,
            (exam_id, body.title, body.mode, now, total_score),
        )
        attempt_id = att_cur.lastrowid

    return {
        "attempt_id": attempt_id,
        "exam_id": exam_id,
        "title": body.title,
        "mode": body.mode,
        "duration_sec": body.duration_sec,
        "total_score": total_score,
        "questions": questions,
    }


@router.post("/questions/{question_id}/check")
async def check_single_question(question_id: int, body: SingleQuestionCheckReq) -> dict:
    """刷题即时核对单题接口：做一题立刻出解析、判分并实时更新错题本、FSRS 与知识节点掌握度。"""
    with get_db() as conn:
        row = conn.execute("SELECT * FROM questions WHERE id = ?", (question_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="题目不存在")
        q = _deserialize_question(dict(row))

    max_score = 10.0 if q["q_type"] == "essay" else 2.0
    ai_feedback_str = ""
    is_correct = False
    score = 0.0

    if q["q_type"] == "essay":
        usr_text = str(body.user_answer or "").strip()
        std_text = "；".join(str(x) for x in q["answer"])
        if usr_text and body.use_ai_for_essay:
            try:
                ai_res = await ai_grade_essay(
                    stem=q["stem"],
                    standard_answer=std_text,
                    rubric=q["rubric"],
                    user_answer=usr_text,
                    max_score=max_score,
                )
                score = float(ai_res["score"])
                is_correct = score >= (max_score * 0.6)
                ai_feedback_str = json.dumps(ai_res, ensure_ascii=False)
            except Exception as exc:
                ai_feedback_str = json.dumps(
                    {"feedback": f"AI 批改超时或未配置，请对照参考答案自评（{exc}）"}, ensure_ascii=False
                )
        elif usr_text:
            ai_feedback_str = json.dumps({"feedback": "已提交作答，请对照采分点自评"}, ensure_ascii=False)
    else:
        is_correct, score = grade_objective_question(q["q_type"], q["answer"], body.user_answer, max_score=max_score)

    now = utc_now_iso()
    rating = 3 if is_correct else 1
    fsrs_res = schedule_review(q["fsrs_state"], rating)
    wrong_delta = 0 if is_correct else 1

    with get_db() as conn:
        conn.execute(
            """
            UPDATE questions SET
                attempt_count = attempt_count + 1,
                wrong_count = wrong_count + ?,
                fsrs_state = ?,
                due_at = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (wrong_delta, fsrs_res["fsrs_state"], fsrs_res["due_at"], now, question_id),
        )
        conn.execute(
            "INSERT INTO fsrs_review_logs(target_type, target_id, rating, reviewed_at) VALUES ('question', ?, ?, ?)",
            (question_id, rating, now),
        )
        if q["node_id"]:
            delta = 6 if is_correct else -8
            conn.execute(
                "UPDATE knowledge_nodes SET mastery = MAX(0, MIN(100, mastery + ?)), updated_at = ? WHERE id = ?",
                (delta, now, q["node_id"]),
            )

    return {
        "question_id": question_id,
        "is_correct": is_correct,
        "score": score,
        "max_score": max_score,
        "standard_answer": q["answer"],
        "analysis": q["analysis"],
        "ai_feedback": ai_feedback_str,
        "next_due_at": fsrs_res["due_at"],
    }


@router.get("/attempts/{attempt_id}")
def get_exam_attempt_detail(attempt_id: int) -> dict:
    """回看历史交卷完整记录，包含逐题作答、标准答案、解析与 AI 主观踩分点评。"""
    with get_db() as conn:
        attempt = conn.execute("SELECT * FROM exam_attempts WHERE id = ?", (attempt_id,)).fetchone()
        if not attempt:
            raise HTTPException(status_code=404, detail="考试记录不存在")
        rows = conn.execute(
            """
            SELECT a.*, q.q_type, q.stem, q.options_json, q.answer_json, q.analysis, q.subject,
                   n.title AS node_title
            FROM attempt_answers a
            JOIN questions q ON a.question_id = q.id
            LEFT JOIN knowledge_nodes n ON q.node_id = n.id
            WHERE a.attempt_id = ?
            ORDER BY a.id ASC
            """,
            (attempt_id,),
        ).fetchall()

    results = []
    for r in rows:
        d = dict(r)
        results.append(
            {
                "question_id": d["question_id"],
                "q_type": d["q_type"],
                "subject": d["subject"],
                "node_title": d["node_title"],
                "stem": d["stem"],
                "options": json.loads(d["options_json"] or "[]"),
                "standard_answer": json.loads(d["answer_json"] or "[]"),
                "analysis": d["analysis"],
                "user_answer": json.loads(d["user_answer_json"] or '""'),
                "is_correct": bool(d["is_correct"]),
                "score": d["score"],
                "max_score": d["max_score"],
                "ai_feedback": d["ai_feedback"],
                "user_note": d["user_note"],
            }
        )

    att = dict(attempt)
    return {
        "attempt": att,
        "results": results,
    }


@router.post("/attempts/{attempt_id}/submit")
async def submit_exam_attempt(attempt_id: int, body: SubmitAttemptReq) -> dict:
    """整卷或练习交卷：自动判分、回流知识树与 FSRS，同时写入活跃热力图与学时日志。"""
    with get_db() as conn:
        attempt = conn.execute("SELECT * FROM exam_attempts WHERE id = ?", (attempt_id,)).fetchone()
        if not attempt:
            raise HTTPException(status_code=404, detail="考试记录不存在")

        q_ids = [a.question_id for a in body.answers]
        if not q_ids:
            raise HTTPException(status_code=400, detail="至少需要提交一题作答")

        placeholders = ",".join("?" for _ in q_ids)
        q_rows = conn.execute(f"SELECT * FROM questions WHERE id IN ({placeholders})", q_ids).fetchall()
        q_map = {r["id"]: _deserialize_question(dict(r)) for r in q_rows}

    now = utc_now_iso()
    graded_results: list[dict] = []
    total_obtained = 0.0

    for item in body.answers:
        q = q_map.get(item.question_id)
        if not q:
            continue
        max_score = 10.0 if q["q_type"] == "essay" else 2.0
        ai_feedback_str = ""
        is_correct = False
        score = 0.0

        if q["q_type"] == "essay":
            usr_text = str(item.user_answer or "").strip()
            std_text = "；".join(str(x) for x in q["answer"])
            if usr_text and body.use_ai_for_essay:
                try:
                    ai_res = await ai_grade_essay(
                        stem=q["stem"],
                        standard_answer=std_text,
                        rubric=q["rubric"],
                        user_answer=usr_text,
                        max_score=max_score,
                    )
                    score = float(ai_res["score"])
                    is_correct = score >= (max_score * 0.6)
                    ai_feedback_str = json.dumps(ai_res, ensure_ascii=False)
                except Exception as exc:
                    ai_feedback_str = json.dumps(
                        {"feedback": f"AI 暂未配置或批改超时，请对照参考答案自评（{exc}）"}, ensure_ascii=False
                    )
            elif usr_text:
                ai_feedback_str = json.dumps({"feedback": "已提交主观作答，请对照采分点自评"}, ensure_ascii=False)
        else:
            is_correct, score = grade_objective_question(q["q_type"], q["answer"], item.user_answer, max_score=max_score)

        total_obtained += score
        graded_results.append(
            {
                "question_id": q["id"],
                "q_type": q["q_type"],
                "stem": q["stem"],
                "standard_answer": q["answer"],
                "analysis": q["analysis"],
                "user_answer": item.user_answer,
                "is_correct": is_correct,
                "score": score,
                "max_score": max_score,
                "ai_feedback": ai_feedback_str,
                "user_note": item.user_note,
                "node_id": q["node_id"],
                "fsrs_state": q["fsrs_state"],
            }
        )

    with get_db() as conn:
        for res in graded_results:
            conn.execute(
                """
                INSERT INTO attempt_answers
                (attempt_id, question_id, user_answer_json, is_correct, score, max_score, ai_feedback, user_note)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    attempt_id,
                    res["question_id"],
                    json.dumps(res["user_answer"], ensure_ascii=False),
                    1 if res["is_correct"] else 0,
                    res["score"],
                    res["max_score"],
                    res["ai_feedback"],
                    res["user_note"],
                ),
            )
            wrong_delta = 0 if res["is_correct"] else 1
            rating = 3 if res["is_correct"] else 1
            fsrs_res = schedule_review(res["fsrs_state"], rating)
            conn.execute(
                """
                UPDATE questions SET
                    attempt_count = attempt_count + 1,
                    wrong_count = wrong_count + ?,
                    fsrs_state = ?,
                    due_at = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (wrong_delta, fsrs_res["fsrs_state"], fsrs_res["due_at"], now, res["question_id"]),
            )
            # 写入 FSRS 活跃日志，修复做题交卷不点亮首页 30 天热力图的 Bug
            conn.execute(
                "INSERT INTO fsrs_review_logs(target_type, target_id, rating, reviewed_at) VALUES ('question', ?, ?, ?)",
                (res["question_id"], rating, now),
            )
            if res["node_id"]:
                delta = 6 if res["is_correct"] else -8
                conn.execute(
                    """
                    UPDATE knowledge_nodes
                    SET mastery = MAX(0, MIN(100, mastery + ?)), updated_at = ?
                    WHERE id = ?
                    """,
                    (delta, now, res["node_id"]),
                )

        conn.execute(
            """
            UPDATE exam_attempts SET status = 'submitted', submitted_at = ?, obtained_score = ?
            WHERE id = ?
            """,
            (now, round(total_obtained, 1), attempt_id),
        )
        # 记录本次刷题/模考学时与汇总
        dur_sec = body.duration_sec if body.duration_sec > 0 else max(60, len(graded_results) * 45)
        conn.execute(
            """
            INSERT INTO study_sessions(session_type, duration_sec, subject, ref_type, ref_id, summary, created_at)
            VALUES ('exam', ?, ?, 'exam', ?, ?, ?)
            """,
            (
                dur_sec,
                attempt["title"],
                attempt_id,
                f"完成 {attempt['title']}（{round(total_obtained, 1)}/{attempt['total_score']}分）",
                now,
            ),
        )

    return {
        "attempt_id": attempt_id,
        "obtained_score": round(total_obtained, 1),
        "total_score": attempt["total_score"],
        "results": graded_results,
    }


@router.get("/questions/review-queue")
def get_question_review_queue(limit: int = Query(default=20, ge=1, le=100)) -> dict:
    now = utc_now_iso()
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT q.*, g.title AS group_title, g.material_text AS group_material_text, n.title AS node_title
            FROM questions q
            LEFT JOIN question_groups g ON q.group_id = g.id
            LEFT JOIN knowledge_nodes n ON q.node_id = n.id
            WHERE q.due_at = '' OR q.due_at <= ?
            ORDER BY q.wrong_count DESC, q.due_at ASC
            LIMIT ?
            """,
            (now, limit),
        ).fetchall()
    return {"items": [_deserialize_question(dict(r)) for r in rows]}


@router.post("/questions/{question_id}/review")
def review_question(question_id: int, body: QuestionReviewReq) -> dict:
    now = utc_now_iso()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM questions WHERE id = ?", (question_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="题目不存在")
        res = schedule_review(row["fsrs_state"], body.rating)
        wrong_delta = 1 if body.rating == 1 else 0
        conn.execute(
            """
            UPDATE questions SET
                fsrs_state = ?, due_at = ?, attempt_count = attempt_count + 1,
                wrong_count = wrong_count + ?, updated_at = ?
            WHERE id = ?
            """,
            (res["fsrs_state"], res["due_at"], wrong_delta, now, question_id),
        )
        conn.execute(
            "INSERT INTO fsrs_review_logs(target_type, target_id, rating, reviewed_at) VALUES ('question', ?, ?, ?)",
            (question_id, body.rating, now),
        )
        if row["node_id"]:
            delta = 6 if body.rating >= 3 else -6
            conn.execute(
                "UPDATE knowledge_nodes SET mastery = MAX(0, MIN(100, mastery + ?)), updated_at = ? WHERE id = ?",
                (delta, now, row["node_id"]),
            )
    return {"ok": True, "schedule": res}


@router.get("/obsidian/export/wrong-questions")
def export_wrong_questions(subject: str = "") -> Response:
    filename, content = export_wrong_questions_markdown(subject=subject.strip())
    return Response(
        content=content.encode("utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers=build_markdown_download_headers(filename, "wrong-questions.md"),
    )
