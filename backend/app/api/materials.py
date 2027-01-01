from __future__ import annotations

import json
import mimetypes
import uuid
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from app.core.config import get_settings
from app.core.database import get_db, utc_now_iso
from app.core.security import require_auth
from app.services.ai_router import ai_ocr_pdf_pages, ai_outline_material
from app.services.exporter import (
    build_markdown_download_headers,
    export_knowledge_subject_markdown,
    export_material_obsidian_card,
)
from app.services.parsers import (
    SUPPORTED_MATERIAL_EXTS,
    extract_text_from_file,
    iter_obsidian_zip,
    parse_obsidian_markdown,
    render_pdf_pages_png,
)

router = APIRouter(prefix="/api", tags=["materials-knowledge"], dependencies=[Depends(require_auth)])


class NoteCreate(BaseModel):
    material_id: Optional[int] = None
    node_id: Optional[int] = None
    title: str = Field(..., min_length=1, max_length=120)
    content_md: str = ""
    page_ref: str = ""


class KnowledgeNodeCreate(BaseModel):
    parent_id: Optional[int] = None
    subject: str = Field(default="默认专题", min_length=1, max_length=60)
    title: str = Field(..., min_length=1, max_length=120)
    summary: str = ""
    mastery: int = Field(default=0, ge=0, le=100)
    source_material_id: Optional[int] = None
    tags: list[str] = Field(default_factory=list)


class KnowledgeNodeUpdate(BaseModel):
    title: Optional[str] = None
    summary: Optional[str] = None
    mastery: Optional[int] = Field(default=None, ge=0, le=100)
    subject: Optional[str] = None
    parent_id: Optional[int] = None
    tags: Optional[list[str]] = None


class KnowledgeLinkCreate(BaseModel):
    source_type: str = Field(..., pattern="^(material|node)$")
    source_id: int
    target_node_id: int
    relation: str = "related"
    label: str = ""


class MaterialOcrRequest(BaseModel):
    start_page: int = Field(default=1, ge=1, le=500)
    max_pages: int = Field(default=5, ge=1, le=8)
    append: bool = True


def _ensure_material_root_node(
    conn: Any,
    *,
    material_id: int,
    subject: str,
    title: str,
    tags: list[str],
    source_obsidian_file: str,
    now: str,
) -> int:
    """为上传的资料自动创建或绑定同名主知识节点，打通资料与图谱。"""
    clean_title = title.strip()[:120] or f"资料 #{material_id}"
    clean_subj = subject.strip() or "默认专题"
    existing = conn.execute(
        "SELECT id FROM knowledge_nodes WHERE subject = ? AND title = ? LIMIT 1",
        (clean_subj, clean_title),
    ).fetchone()
    if existing:
        node_id = int(existing["id"])
        conn.execute(
            """
            UPDATE knowledge_nodes
            SET source_material_id = COALESCE(source_material_id, ?),
                source_obsidian_file = COALESCE(NULLIF(?, ''), source_obsidian_file),
                updated_at = ?
            WHERE id = ?
            """,
            (material_id, source_obsidian_file, now, node_id),
        )
        return node_id

    cur = conn.execute(
        """
        INSERT INTO knowledge_nodes
        (parent_id, subject, title, summary, mastery, source_material_id, source_obsidian_file, tags_json, created_at, updated_at)
        VALUES (NULL, ?, ?, '', 0, ?, ?, ?, ?, ?)
        """,
        (
            clean_subj,
            clean_title,
            material_id,
            source_obsidian_file,
            json.dumps(tags, ensure_ascii=False),
            now,
            now,
        ),
    )
    return int(cur.lastrowid)


def _ensure_wikilink_nodes(
    conn: Any,
    *,
    source_type: str,
    source_id: int,
    subject: str,
    wikilinks: list[str],
    now: str,
) -> int:
    """将 Markdown / 随手笔记中提取到的 [[双链]] 自动对齐并建边到知识树节点。"""
    created_links = 0
    clean_subj = subject.strip() or "默认专题"
    for target_title in wikilinks:
        clean = target_title.strip()
        if not clean:
            continue
        existing = conn.execute(
            "SELECT id FROM knowledge_nodes WHERE title = ? LIMIT 1", (clean,)
        ).fetchone()
        if existing:
            target_id = int(existing["id"])
        else:
            cur = conn.execute(
                """
                INSERT INTO knowledge_nodes
                (parent_id, subject, title, summary, mastery, tags_json, created_at, updated_at)
                VALUES (NULL, ?, ?, '', 0, '[]', ?, ?)
                """,
                (clean_subj, clean, now, now),
            )
            target_id = int(cur.lastrowid)

        if source_type == "node" and source_id == target_id:
            continue

        dup = conn.execute(
            """
            SELECT id FROM knowledge_links
            WHERE source_type = ? AND source_id = ? AND target_node_id = ?
            """,
            (source_type, source_id, target_id),
        ).fetchone()
        if not dup:
            conn.execute(
                """
                INSERT INTO knowledge_links(source_type, source_id, target_node_id, relation, label, created_at)
                VALUES (?, ?, ?, 'wikilink', '[[双链]]', ?)
                """,
                (source_type, source_id, target_id, now),
            )
            created_links += 1
    return created_links


def _resolve_material_file_path(row: Any) -> Optional[Path]:
    settings = get_settings()
    rel_path = str(row["file_path"] or "")
    if not rel_path:
        return None
    base_dir = (
        settings.external_materials_dir
        if row["source_type"] == "external"
        else settings.materials_dir
    ).resolve()
    target = (base_dir / rel_path).resolve()
    if base_dir not in target.parents or not target.is_file():
        return None
    return target


@router.get("/materials/external-info")
def get_external_materials_info() -> dict:
    """返回外部挂载目录实际物理路径与待导入文件数，消除前端盲点。"""
    settings = get_settings()
    ext_dir = settings.external_materials_dir.resolve()
    ext_dir.mkdir(parents=True, exist_ok=True)
    with get_db() as conn:
        existing_paths = {
            r["file_path"]
            for r in conn.execute(
                "SELECT file_path FROM materials WHERE source_type = 'external'"
            ).fetchall()
        }
    total_supported = 0
    pending_new = 0
    for fpath in ext_dir.rglob("*"):
        if fpath.is_file() and fpath.suffix.lower() in SUPPORTED_MATERIAL_EXTS:
            total_supported += 1
            rel = fpath.relative_to(ext_dir).as_posix()
            if rel not in existing_paths:
                pending_new += 1
    return {
        "external_dir": str(ext_dir),
        "supported_extensions": sorted(SUPPORTED_MATERIAL_EXTS),
        "total_supported_files": total_supported,
        "pending_new_files": pending_new,
    }


@router.get("/materials")
def list_materials(q: str = "", subject: str = "") -> dict:
    clauses = []
    params: list[Any] = []
    if q.strip():
        like = f"%{q.strip()}%"
        clauses.append("(m.title LIKE ? OR m.content_text LIKE ? OR m.file_name LIKE ?)")
        params.extend([like, like, like])
    if subject.strip():
        clauses.append("m.subject = ?")
        params.append(subject.strip())
    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

    with get_db() as conn:
        rows = conn.execute(
            f"""
            SELECT m.id, m.subject, m.title, m.file_name, m.file_type, m.file_size,
                   m.tags_json, m.source_type, m.is_scanned, m.created_at, m.updated_at,
                   LENGTH(m.content_text) AS text_length,
                   (SELECT COUNT(*) FROM vocab_words v WHERE v.material_id = m.id) AS vocab_count,
                   (SELECT COUNT(*) FROM knowledge_nodes kn WHERE kn.source_material_id = m.id) AS node_count,
                   (SELECT COUNT(*) FROM questions q WHERE q.source_material_id = m.id) AS question_count
            FROM materials m
            {where_sql}
            ORDER BY m.id DESC
            """,
            params,
        ).fetchall()
        subj_rows = conn.execute(
            "SELECT DISTINCT subject FROM materials WHERE subject != '' ORDER BY subject ASC"
        ).fetchall()

    items = []
    for r in rows:
        d = dict(r)
        d["tags"] = json.loads(d.pop("tags_json", "[]") or "[]")
        d["is_scanned"] = bool(d.get("is_scanned", 0))
        items.append(d)
    return {
        "items": items,
        "subjects": [r["subject"] for r in subj_rows],
    }


@router.get("/materials/{material_id}")
def get_material(material_id: int) -> dict:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM materials WHERE id = ?", (material_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="资料不存在")
        notes = conn.execute(
            """
            SELECT sn.*, kn.title AS node_title
            FROM study_notes sn
            LEFT JOIN knowledge_nodes kn ON sn.node_id = kn.id
            WHERE sn.material_id = ?
            ORDER BY sn.id DESC
            """,
            (material_id,),
        ).fetchall()
        # 合并直接归属节点与 knowledge_links 双链关联节点，并附带题数与错题统计
        nodes = conn.execute(
            """
            SELECT DISTINCT n.*,
                   (SELECT COUNT(*) FROM questions q WHERE q.node_id = n.id) AS q_count,
                   (SELECT COALESCE(SUM(q.wrong_count), 0) FROM questions q WHERE q.node_id = n.id) AS wrong_count
            FROM knowledge_nodes n
            WHERE n.source_material_id = ?
               OR n.id IN (
                   SELECT target_node_id FROM knowledge_links
                   WHERE source_type = 'material' AND source_id = ?
               )
            ORDER BY COALESCE(n.parent_id, 0), n.id ASC
            """,
            (material_id, material_id),
        ).fetchall()
        vocab_rows = conn.execute(
            """
            SELECT id, word, phonetic, meaning, mastery_level, reps, lapses
            FROM vocab_words
            WHERE material_id = ?
            ORDER BY id DESC
            """,
            (material_id,),
        ).fetchall()

        node_ids = [int(nd["id"]) for nd in nodes]
        if node_ids:
            placeholders = ",".join("?" for _ in node_ids)
            q_stat = conn.execute(
                f"""
                SELECT COUNT(*) AS total,
                       SUM(CASE WHEN wrong_count > 0 THEN 1 ELSE 0 END) AS wrong_questions
                FROM questions
                WHERE source_material_id = ? OR node_id IN ({placeholders})
                """,
                (material_id, *node_ids),
            ).fetchone()
        else:
            q_stat = conn.execute(
                """
                SELECT COUNT(*) AS total,
                       SUM(CASE WHEN wrong_count > 0 THEN 1 ELSE 0 END) AS wrong_questions
                FROM questions
                WHERE source_material_id = ?
                """,
                (material_id,),
            ).fetchone()

    item = dict(row)
    item["outline"] = json.loads(item.pop("outline_json", "[]") or "[]")
    item["tags"] = json.loads(item.pop("tags_json", "[]") or "[]")
    item["is_scanned"] = bool(item.get("is_scanned", 0))
    item["has_raw_file"] = _resolve_material_file_path(row) is not None

    node_items = []
    for nd in nodes:
        d = dict(nd)
        d["tags"] = json.loads(d.pop("tags_json", "[]") or "[]")
        node_items.append(d)

    return {
        "item": item,
        "notes": [dict(n) for n in notes],
        "nodes": node_items,
        "vocab_words": [dict(v) for v in vocab_rows],
        "question_stats": {
            "total": int(q_stat["total"] or 0),
            "wrong_questions": int(q_stat["wrong_questions"] or 0),
        },
    }


@router.get("/materials/{material_id}/raw")
def get_material_raw_file(material_id: int, download: bool = False):
    """在线预览原始 PDF 或下载原始学习资料文件（兼容 Query token 鉴权）。"""
    with get_db() as conn:
        row = conn.execute("SELECT * FROM materials WHERE id = ?", (material_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="资料不存在")

    target = _resolve_material_file_path(row)
    if target is None:
        raise HTTPException(status_code=404, detail="原始文件不存在或已被移出磁盘")

    mime, _ = mimetypes.guess_type(row["file_name"] or target.name)
    if row["file_type"] == "pdf":
        mime = "application/pdf"
    elif not mime:
        mime = "application/octet-stream"

    disp_type = "attachment" if (download or row["file_type"] != "pdf") else "inline"
    encoded = quote(row["file_name"] or target.name, safe="")
    headers = {
        "Content-Disposition": f'{disp_type}; filename="material{target.suffix}"; filename*=UTF-8\'\'{encoded}'
    }
    return FileResponse(path=str(target), media_type=mime, headers=headers)


@router.post("/materials/{material_id}/ocr")
async def ocr_scanned_pdf(material_id: int, body: MaterialOcrRequest) -> dict:
    """对扫描版/图片型 PDF 调用已配置的视觉 AI 模型按页提取文本。"""
    with get_db() as conn:
        row = conn.execute("SELECT * FROM materials WHERE id = ?", (material_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="资料不存在")
    if row["file_type"] != "pdf":
        raise HTTPException(status_code=400, detail="仅 PDF 文件支持视觉 OCR 提取")

    target = _resolve_material_file_path(row)
    if target is None:
        raise HTTPException(status_code=404, detail="未找到原始 PDF 文件")

    try:
        page_images = render_pdf_pages_png(
            target.read_bytes(),
            start_page=body.start_page,
            max_pages=body.max_pages,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not page_images:
        raise HTTPException(status_code=400, detail="指定页码范围超出该 PDF 总页数")

    try:
        extracted_md, model_used = await ai_ocr_pdf_pages(row["title"], page_images)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI 视觉识别失败：{exc}") from exc

    existing_text = (row["content_text"] or "").strip()
    new_text = (
        f"{existing_text}\n\n---\n\n{extracted_md}".strip()
        if (body.append and existing_text)
        else extracted_md.strip()
    )
    now = utc_now_iso()
    with get_db() as conn:
        conn.execute(
            "UPDATE materials SET content_text = ?, is_scanned = 0, updated_at = ? WHERE id = ?",
            (new_text, now, material_id),
        )
    return {
        "ok": True,
        "pages_processed": [pno for pno, _ in page_images],
        "model_used": model_used,
        "text_length": len(new_text),
    }


@router.post("/materials/upload")
async def upload_material(
    file: UploadFile = File(...),
    subject: str = Form(default="默认专题"),
    title: str = Form(default=""),
) -> dict:
    """上传 PDF / Word(.docx) / PPT(.pptx) / Excel(.xlsx) / Obsidian Markdown(.md) / TXT / .zip。"""
    settings = get_settings()
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="上传文件不能为空")

    file_name = file.filename or "untitled.txt"
    suffix = Path(file_name).suffix.lower()
    clean_subject = subject.strip() or "默认专题"
    now = utc_now_iso()

    # 若上传的是 Obsidian 压缩包，批量解包并建立双链关联
    if suffix == ".zip":
        try:
            notes = iter_obsidian_zip(raw_bytes)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not notes:
            raise HTTPException(status_code=400, detail="ZIP 包内未发现有效的 Markdown (.md) 笔记")

        imported_materials = []
        total_links = 0
        with get_db() as conn:
            for note in notes:
                save_name = f"{uuid.uuid4().hex}_{Path(note['file_name']).name}"
                save_path = settings.materials_dir / save_name
                save_path.write_text(note["body"], encoding="utf-8")

                cur = conn.execute(
                    """
                    INSERT INTO materials
                    (subject, title, file_name, file_type, file_path, file_size, content_text, outline_json, tags_json, source_type, is_scanned, created_at, updated_at)
                    VALUES (?, ?, ?, 'md', ?, ?, ?, ?, ?, 'obsidian', 0, ?, ?)
                    """,
                    (
                        clean_subject,
                        note["title"],
                        note["file_name"],
                        save_name,
                        len(note["body"].encode("utf-8")),
                        note["body"],
                        json.dumps(note["headings"], ensure_ascii=False),
                        json.dumps(note["tags"], ensure_ascii=False),
                        now,
                        now,
                    ),
                )
                mat_id = int(cur.lastrowid)
                node_id = _ensure_material_root_node(
                    conn,
                    material_id=mat_id,
                    subject=clean_subject,
                    title=note["title"],
                    tags=note["tags"],
                    source_obsidian_file=note["file_name"],
                    now=now,
                )
                total_links += _ensure_wikilink_nodes(
                    conn,
                    source_type="node",
                    source_id=node_id,
                    subject=clean_subject,
                    wikilinks=note["wikilinks"],
                    now=now,
                )
                imported_materials.append({"id": mat_id, "title": note["title"], "subject": clean_subject})

        return {
            "imported_count": len(imported_materials),
            "links_created": total_links,
            "items": imported_materials,
        }

    # 单文件安全解析
    try:
        file_type, text_content, meta = extract_text_from_file(raw_bytes, file_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"解析文件「{file_name}」失败：{exc}") from exc

    final_title = title.strip() or str(meta.get("title") or Path(file_name).stem)
    save_name = f"{uuid.uuid4().hex}{suffix or '.txt'}"
    (settings.materials_dir / save_name).write_bytes(raw_bytes)

    tags = meta.get("tags", [])
    outline = meta.get("outline", [])
    wikilinks = meta.get("wikilinks", [])
    is_scanned = 1 if meta.get("is_scanned") else 0
    source_type = "obsidian" if file_type == "md" else "upload"

    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO materials
            (subject, title, file_name, file_type, file_path, file_size, content_text, outline_json, tags_json, source_type, is_scanned, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                clean_subject,
                final_title,
                file_name,
                file_type,
                save_name,
                len(raw_bytes),
                text_content,
                json.dumps(outline, ensure_ascii=False),
                json.dumps(tags, ensure_ascii=False),
                source_type,
                is_scanned,
                now,
                now,
            ),
        )
        mat_id = int(cur.lastrowid)
        # 自动创建/关联该资料对应的主知识节点，实现上传即入图谱
        auto_node_id = _ensure_material_root_node(
            conn,
            material_id=mat_id,
            subject=clean_subject,
            title=final_title,
            tags=tags,
            source_obsidian_file=file_name if file_type == "md" else "",
            now=now,
        )
        links_created = 0
        if wikilinks:
            links_created = _ensure_wikilink_nodes(
                conn,
                source_type="material",
                source_id=mat_id,
                subject=clean_subject,
                wikilinks=wikilinks,
                now=now,
            )

    return {
        "imported_count": 1,
        "links_created": links_created,
        "auto_node_id": auto_node_id,
        "is_scanned": bool(is_scanned),
        "item": {
            "id": mat_id,
            "title": final_title,
            "subject": clean_subject,
            "file_type": file_type,
            "is_scanned": bool(is_scanned),
        },
    }


@router.post("/materials/scan-external")
def scan_external_materials(subject: str = Query(default="NAS资料库")) -> dict:
    """扫描挂载目录 data/external_materials 中的新文件并入库（单文件容错，返回详细结果）。"""
    settings = get_settings()
    ext_dir = settings.external_materials_dir.resolve()
    ext_dir.mkdir(parents=True, exist_ok=True)
    clean_subject = subject.strip() or "NAS资料库"

    now = utc_now_iso()
    scanned = 0
    imported = 0
    skipped = 0
    total_links = 0
    failed_files: list[dict[str, str]] = []

    with get_db() as conn:
        existing_paths = {
            r["file_path"]
            for r in conn.execute(
                "SELECT file_path FROM materials WHERE source_type = 'external'"
            ).fetchall()
        }

        for fpath in sorted(ext_dir.rglob("*")):
            if not fpath.is_file():
                continue
            if fpath.suffix.lower() not in SUPPORTED_MATERIAL_EXTS:
                continue
            rel = fpath.relative_to(ext_dir).as_posix()
            scanned += 1
            if rel in existing_paths:
                skipped += 1
                continue

            try:
                raw_bytes = fpath.read_bytes()
                file_type, text_content, meta = extract_text_from_file(raw_bytes, fpath.name)
            except Exception as exc:
                failed_files.append({"file": rel, "reason": str(exc)})
                continue

            final_title = str(meta.get("title") or fpath.stem)
            tags = meta.get("tags", [])
            outline = meta.get("outline", [])
            wikilinks = meta.get("wikilinks", [])
            is_scanned = 1 if meta.get("is_scanned") else 0

            cur = conn.execute(
                """
                INSERT INTO materials
                (subject, title, file_name, file_type, file_path, file_size, content_text, outline_json, tags_json, source_type, is_scanned, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'external', ?, ?, ?)
                """,
                (
                    clean_subject,
                    final_title,
                    fpath.name,
                    file_type,
                    rel,
                    len(raw_bytes),
                    text_content,
                    json.dumps(outline, ensure_ascii=False),
                    json.dumps(tags, ensure_ascii=False),
                    is_scanned,
                    now,
                    now,
                ),
            )
            mat_id = int(cur.lastrowid)
            _ensure_material_root_node(
                conn,
                material_id=mat_id,
                subject=clean_subject,
                title=final_title,
                tags=tags,
                source_obsidian_file=fpath.name if file_type == "md" else "",
                now=now,
            )
            if wikilinks:
                total_links += _ensure_wikilink_nodes(
                    conn,
                    source_type="material",
                    source_id=mat_id,
                    subject=clean_subject,
                    wikilinks=wikilinks,
                    now=now,
                )
            imported += 1

    return {
        "external_dir": str(ext_dir),
        "scanned_count": scanned,
        "imported_count": imported,
        "skipped_count": skipped,
        "links_created": total_links,
        "failed_files": failed_files,
    }


@router.delete("/materials/{material_id}")
def delete_material(material_id: int) -> dict:
    settings = get_settings()
    with get_db() as conn:
        row = conn.execute(
            "SELECT file_path, source_type FROM materials WHERE id = ?", (material_id,)
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="资料不存在")
        rel_path = row["file_path"]
        src_type = row["source_type"]
        # 同步清理 knowledge_links 中以该资料为源的悬空边，避免图谱残渣
        conn.execute(
            "DELETE FROM knowledge_links WHERE source_type = 'material' AND source_id = ?",
            (material_id,),
        )
        conn.execute("DELETE FROM materials WHERE id = ?", (material_id,))
    if rel_path and src_type != "external":
        target = (settings.materials_dir / rel_path).resolve()
        if target.exists() and settings.materials_dir.resolve() in target.parents:
            target.unlink(missing_ok=True)
    return {"ok": True}


@router.post("/materials/{material_id}/ai-outline")
async def generate_material_outline(
    material_id: int,
    subject: str = Query(default=""),
    save_to_tree: bool = Query(default=True),
) -> dict:
    """调用 AI 从学习资料正文提炼知识大纲，幂等合并写入知识树节点（防止重复点击堆砌重名节点）。"""
    with get_db() as conn:
        mat = conn.execute("SELECT * FROM materials WHERE id = ?", (material_id,)).fetchone()
    if not mat:
        raise HTTPException(status_code=404, detail="资料不存在")
    if not (mat["content_text"] or "").strip():
        if mat["is_scanned"]:
            raise HTTPException(
                status_code=400,
                detail="该 PDF 为图片扫描件且尚未提取文字，请先点击「AI 视觉提取文字」后再拆解大纲",
            )
        raise HTTPException(status_code=400, detail="该资料正文为空，无法拆解大纲")

    target_subject = subject.strip() or mat["subject"] or "默认专题"

    try:
        nodes_tree = await ai_outline_material(mat["title"], mat["content_text"])
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI 拆解大纲失败：{exc}") from exc

    created_ids: list[int] = []
    updated_ids: list[int] = []
    if save_to_tree:
        now = utc_now_iso()
        with get_db() as conn:
            # 找出或创建该资料主节点，作为大纲父级挂接或同级聚合
            for item in nodes_tree:
                p_title = str(item.get("title", "未命名考点")).strip()[:120]
                p_summary = str(item.get("summary", "")).strip()
                p_tags = json.dumps(item.get("tags", []), ensure_ascii=False)

                existing_p = conn.execute(
                    "SELECT id FROM knowledge_nodes WHERE subject = ? AND title = ? LIMIT 1",
                    (target_subject, p_title),
                ).fetchone()
                if existing_p:
                    parent_id = int(existing_p["id"])
                    conn.execute(
                        """
                        UPDATE knowledge_nodes
                        SET summary = COALESCE(NULLIF(?, ''), summary),
                            source_material_id = COALESCE(source_material_id, ?),
                            tags_json = ?,
                            updated_at = ?
                        WHERE id = ?
                        """,
                        (p_summary, material_id, p_tags, now, parent_id),
                    )
                    updated_ids.append(parent_id)
                else:
                    p_cur = conn.execute(
                        """
                        INSERT INTO knowledge_nodes
                        (parent_id, subject, title, summary, mastery, source_material_id, tags_json, created_at, updated_at)
                        VALUES (NULL, ?, ?, ?, 0, ?, ?, ?, ?)
                        """,
                        (target_subject, p_title, p_summary, material_id, p_tags, now, now),
                    )
                    parent_id = int(p_cur.lastrowid)
                    created_ids.append(parent_id)

                for child in item.get("children", []) or []:
                    c_title = str(child.get("title", "子考点")).strip()[:120]
                    c_summary = str(child.get("summary", "")).strip()
                    c_tags = json.dumps(child.get("tags", []), ensure_ascii=False)

                    existing_c = conn.execute(
                        "SELECT id FROM knowledge_nodes WHERE subject = ? AND title = ? LIMIT 1",
                        (target_subject, c_title),
                    ).fetchone()
                    if existing_c:
                        cid = int(existing_c["id"])
                        conn.execute(
                            """
                            UPDATE knowledge_nodes
                            SET parent_id = COALESCE(parent_id, ?),
                                summary = COALESCE(NULLIF(?, ''), summary),
                                source_material_id = COALESCE(source_material_id, ?),
                                updated_at = ?
                            WHERE id = ?
                            """,
                            (parent_id, c_summary, material_id, now, cid),
                        )
                        updated_ids.append(cid)
                    else:
                        c_cur = conn.execute(
                            """
                            INSERT INTO knowledge_nodes
                            (parent_id, subject, title, summary, mastery, source_material_id, tags_json, created_at, updated_at)
                            VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)
                            """,
                            (parent_id, target_subject, c_title, c_summary, material_id, c_tags, now, now),
                        )
                        created_ids.append(int(c_cur.lastrowid))

    return {
        "outline": nodes_tree,
        "created_node_ids": created_ids,
        "updated_node_ids": updated_ids,
    }


@router.post("/notes")
def create_note(body: NoteCreate) -> dict:
    """保存随手摘录，并自动解析其中的 [[双链]] 实时写入知识图谱。"""
    now = utc_now_iso()
    parsed = parse_obsidian_markdown(body.content_md or "", fallback_title=body.title)
    links_created = 0

    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO study_notes(material_id, node_id, title, content_md, page_ref, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (body.material_id, body.node_id, body.title.strip(), body.content_md, body.page_ref, now, now),
        )
        note_id = cur.lastrowid

        # 解析随手笔记中的 [[双链]] 自动关联知识图谱
        if parsed["wikilinks"]:
            subj = "默认专题"
            if body.material_id:
                m_row = conn.execute("SELECT subject FROM materials WHERE id = ?", (body.material_id,)).fetchone()
                if m_row and m_row["subject"]:
                    subj = m_row["subject"]
            elif body.node_id:
                n_row = conn.execute("SELECT subject FROM knowledge_nodes WHERE id = ?", (body.node_id,)).fetchone()
                if n_row and n_row["subject"]:
                    subj = n_row["subject"]

            if body.node_id:
                links_created = _ensure_wikilink_nodes(
                    conn,
                    source_type="node",
                    source_id=body.node_id,
                    subject=subj,
                    wikilinks=parsed["wikilinks"],
                    now=now,
                )
            elif body.material_id:
                links_created = _ensure_wikilink_nodes(
                    conn,
                    source_type="material",
                    source_id=body.material_id,
                    subject=subj,
                    wikilinks=parsed["wikilinks"],
                    now=now,
                )

        # 顺手记一条轻学习活动日志
        conn.execute(
            """
            INSERT INTO study_sessions(session_type, duration_sec, subject, ref_type, ref_id, summary, created_at)
            VALUES ('reading', 120, '', 'material', ?, ?, ?)
            """,
            (body.material_id, f"记录摘录：{body.title.strip()}", now),
        )
        row = conn.execute("SELECT * FROM study_notes WHERE id = ?", (note_id,)).fetchone()
    return {"item": dict(row), "links_created": links_created}


@router.delete("/notes/{note_id}")
def delete_note(note_id: int) -> dict:
    with get_db() as conn:
        conn.execute("DELETE FROM study_notes WHERE id = ?", (note_id,))
    return {"ok": True}


@router.get("/knowledge/nodes")
def list_knowledge_nodes(subject: str = "") -> dict:
    with get_db() as conn:
        if subject.strip():
            rows = conn.execute(
                """
                SELECT n.*,
                       (SELECT COUNT(*) FROM questions q WHERE q.node_id = n.id) AS q_count,
                       (SELECT COALESCE(SUM(q.wrong_count), 0) FROM questions q WHERE q.node_id = n.id) AS wrong_count
                FROM knowledge_nodes n
                WHERE n.subject = ?
                ORDER BY COALESCE(n.parent_id, 0), n.id ASC
                """,
                (subject.strip(),),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT n.*,
                       (SELECT COUNT(*) FROM questions q WHERE q.node_id = n.id) AS q_count,
                       (SELECT COALESCE(SUM(q.wrong_count), 0) FROM questions q WHERE q.node_id = n.id) AS wrong_count
                FROM knowledge_nodes n
                ORDER BY n.subject ASC, COALESCE(n.parent_id, 0), n.id ASC
                """
            ).fetchall()
    items = []
    for r in rows:
        d = dict(r)
        d["tags"] = json.loads(d.pop("tags_json", "[]") or "[]")
        items.append(d)
    return {"items": items}


@router.get("/knowledge/nodes/{node_id}/detail")
def get_knowledge_node_detail(node_id: int) -> dict:
    """获取单个知识节点的全维聚合详情（资料 + 摘录 + 关联题目 + 下级考点）。"""
    with get_db() as conn:
        node = conn.execute("SELECT * FROM knowledge_nodes WHERE id = ?", (node_id,)).fetchone()
        if not node:
            raise HTTPException(status_code=404, detail="知识节点不存在")

        materials = conn.execute(
            """
            SELECT DISTINCT m.id, m.title, m.subject, m.file_type, m.updated_at
            FROM materials m
            WHERE m.id = ?
               OR m.id IN (
                   SELECT source_id FROM knowledge_links
                   WHERE source_type = 'material' AND target_node_id = ?
               )
            ORDER BY m.id DESC
            """,
            (node["source_material_id"] or -1, node_id),
        ).fetchall()

        notes = conn.execute(
            """
            SELECT id, title, content_md, page_ref, material_id, created_at
            FROM study_notes
            WHERE node_id = ? OR (material_id IS NOT NULL AND material_id = ?)
            ORDER BY id DESC LIMIT 10
            """,
            (node_id, node["source_material_id"] or -1),
        ).fetchall()

        questions = conn.execute(
            """
            SELECT id, q_type, stem, subject, wrong_count, attempt_count, due_at
            FROM questions
            WHERE node_id = ?
            ORDER BY wrong_count DESC, id DESC LIMIT 20
            """,
            (node_id,),
        ).fetchall()

        children = conn.execute(
            "SELECT id, title, mastery, summary FROM knowledge_nodes WHERE parent_id = ? ORDER BY id ASC",
            (node_id,),
        ).fetchall()

    nd = dict(node)
    nd["tags"] = json.loads(nd.pop("tags_json", "[]") or "[]")
    return {
        "node": nd,
        "materials": [dict(m) for m in materials],
        "notes": [dict(n) for n in notes],
        "questions": [dict(q) for q in questions],
        "children": [dict(c) for c in children],
    }


@router.post("/knowledge/nodes")
def create_knowledge_node(body: KnowledgeNodeCreate) -> dict:
    now = utc_now_iso()
    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO knowledge_nodes
            (parent_id, subject, title, summary, mastery, source_material_id, tags_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                body.parent_id,
                body.subject.strip(),
                body.title.strip(),
                body.summary,
                body.mastery,
                body.source_material_id,
                json.dumps(body.tags, ensure_ascii=False),
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM knowledge_nodes WHERE id = ?", (cur.lastrowid,)).fetchone()
    d = dict(row)
    d["tags"] = json.loads(d.pop("tags_json", "[]") or "[]")
    return {"item": d}


@router.put("/knowledge/nodes/{node_id}")
def update_knowledge_node(node_id: int, body: KnowledgeNodeUpdate) -> dict:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM knowledge_nodes WHERE id = ?", (node_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="知识节点不存在")
        cur_data = dict(row)
        conn.execute(
            """
            UPDATE knowledge_nodes SET
                title = ?, summary = ?, mastery = ?, subject = ?, parent_id = ?, tags_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                body.title.strip() if body.title is not None else cur_data["title"],
                body.summary if body.summary is not None else cur_data["summary"],
                body.mastery if body.mastery is not None else cur_data["mastery"],
                body.subject.strip() if body.subject is not None else cur_data["subject"],
                body.parent_id if body.parent_id is not None else cur_data["parent_id"],
                json.dumps(body.tags, ensure_ascii=False) if body.tags is not None else cur_data["tags_json"],
                utc_now_iso(),
                node_id,
            ),
        )
        updated = conn.execute("SELECT * FROM knowledge_nodes WHERE id = ?", (node_id,)).fetchone()
    d = dict(updated)
    d["tags"] = json.loads(d.pop("tags_json", "[]") or "[]")
    return {"item": d}


@router.delete("/knowledge/nodes/{node_id}")
def delete_knowledge_node(node_id: int) -> dict:
    with get_db() as conn:
        conn.execute(
            "DELETE FROM knowledge_links WHERE source_type = 'node' AND source_id = ?",
            (node_id,),
        )
        conn.execute("DELETE FROM knowledge_nodes WHERE id = ?", (node_id,))
    return {"ok": True}


@router.post("/knowledge/links")
def create_knowledge_link(body: KnowledgeLinkCreate) -> dict:
    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO knowledge_links(source_type, source_id, target_node_id, relation, label, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (body.source_type, body.source_id, body.target_node_id, body.relation, body.label, utc_now_iso()),
        )
    return {"id": cur.lastrowid}


@router.get("/knowledge/graph")
def get_knowledge_graph(subject: str = "") -> dict:
    """返回「资料 - 知识节点 - 题库统计」关系图谱，供前端渲染可交互知识网络。"""
    with get_db() as conn:
        if subject.strip():
            kn_rows = conn.execute(
                "SELECT * FROM knowledge_nodes WHERE subject = ?", (subject.strip(),)
            ).fetchall()
            mat_rows = conn.execute(
                "SELECT id, title, subject, file_type, is_scanned FROM materials WHERE subject = ?",
                (subject.strip(),),
            ).fetchall()
        else:
            kn_rows = conn.execute("SELECT * FROM knowledge_nodes").fetchall()
            mat_rows = conn.execute(
                "SELECT id, title, subject, file_type, is_scanned FROM materials"
            ).fetchall()
        link_rows = conn.execute("SELECT * FROM knowledge_links").fetchall()
        q_counts = conn.execute(
            "SELECT node_id, COUNT(*) AS cnt, SUM(wrong_count) AS wrongs FROM questions WHERE node_id IS NOT NULL GROUP BY node_id"
        ).fetchall()
        subjects = conn.execute(
            """
            SELECT DISTINCT subject FROM (
                SELECT subject FROM knowledge_nodes
                UNION
                SELECT subject FROM materials
            ) WHERE subject != '' ORDER BY subject ASC
            """
        ).fetchall()

    q_map = {r["node_id"]: {"q_count": r["cnt"], "wrong_count": r["wrongs"] or 0} for r in q_counts}
    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    kn_ids = {r["id"] for r in kn_rows}
    mat_ids = {m["id"] for m in mat_rows}

    for r in kn_rows:
        stats = q_map.get(r["id"], {"q_count": 0, "wrong_count": 0})
        nodes.append(
            {
                "id": f"node:{r['id']}",
                "raw_id": r["id"],
                "kind": "node",
                "label": r["title"],
                "subject": r["subject"],
                "summary": r["summary"],
                "mastery": r["mastery"],
                "source_material_id": r["source_material_id"],
                "q_count": stats["q_count"],
                "wrong_count": stats["wrong_count"],
            }
        )
        if r["parent_id"] and r["parent_id"] in kn_ids:
            edges.append(
                {
                    "source": f"node:{r['parent_id']}",
                    "target": f"node:{r['id']}",
                    "relation": "parent",
                }
            )
        if r["source_material_id"] and r["source_material_id"] in mat_ids:
            edges.append(
                {
                    "source": f"material:{r['source_material_id']}",
                    "target": f"node:{r['id']}",
                    "relation": "derived",
                }
            )

    for lk in link_rows:
        if lk["target_node_id"] not in kn_ids:
            continue
        if lk["source_type"] == "material" and lk["source_id"] in mat_ids:
            edges.append(
                {
                    "source": f"material:{lk['source_id']}",
                    "target": f"node:{lk['target_node_id']}",
                    "relation": lk["relation"],
                }
            )
        elif lk["source_type"] == "node" and lk["source_id"] in kn_ids:
            edges.append(
                {
                    "source": f"node:{lk['source_id']}",
                    "target": f"node:{lk['target_node_id']}",
                    "relation": lk["relation"],
                }
            )

    for m in mat_rows:
        nodes.append(
            {
                "id": f"material:{m['id']}",
                "raw_id": m["id"],
                "kind": "material",
                "label": m["title"],
                "subject": m["subject"],
                "file_type": m["file_type"],
                "is_scanned": bool(m["is_scanned"]),
            }
        )

    return {"nodes": nodes, "edges": edges, "subjects": [s["subject"] for s in subjects]}


@router.get("/obsidian/export/material/{material_id}")
def export_material_md(material_id: int, base_url: str = "") -> Response:
    try:
        filename, content = export_material_obsidian_card(material_id, base_web_url=base_url)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return Response(
        content=content.encode("utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers=build_markdown_download_headers(filename, "material-card.md"),
    )


@router.get("/obsidian/export/moc")
def export_moc_md(subject: str = Query(..., min_length=1)) -> Response:
    filename, content = export_knowledge_subject_markdown(subject)
    return Response(
        content=content.encode("utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers=build_markdown_download_headers(filename, "knowledge-moc.md"),
    )
