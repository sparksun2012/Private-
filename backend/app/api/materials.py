from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.core.config import get_settings
from app.core.database import get_db, utc_now_iso
from app.core.security import require_auth
from app.services.ai_router import ai_outline_material
from app.services.exporter import (
    build_markdown_download_headers,
    export_knowledge_subject_markdown,
    export_material_obsidian_card,
)
from app.services.parsers import extract_text_from_file, iter_obsidian_zip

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


def _ensure_wikilink_nodes(
    conn: Any,
    *,
    source_type: str,
    source_id: int,
    subject: str,
    wikilinks: list[str],
    now: str,
) -> int:
    """将 Markdown 中提取到的 [[双链]] 自动对齐并建边到知识树节点。"""
    created_links = 0
    for target_title in wikilinks:
        clean = target_title.strip()
        if not clean:
            continue
        existing = conn.execute(
            "SELECT id FROM knowledge_nodes WHERE title = ? LIMIT 1", (clean,)
        ).fetchone()
        if existing:
            target_id = existing["id"]
        else:
            cur = conn.execute(
                """
                INSERT INTO knowledge_nodes
                (parent_id, subject, title, summary, mastery, tags_json, created_at, updated_at)
                VALUES (NULL, ?, ?, '', 0, '[]', ?, ?)
                """,
                (subject, clean, now, now),
            )
            target_id = cur.lastrowid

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


@router.get("/materials")
def list_materials(q: str = "") -> dict:
    with get_db() as conn:
        if q.strip():
            like = f"%{q.strip()}%"
            rows = conn.execute(
                """
                SELECT id, title, file_name, file_type, file_size, tags_json, source_type, created_at, updated_at,
                       LENGTH(content_text) AS text_length
                FROM materials
                WHERE title LIKE ? OR content_text LIKE ? OR file_name LIKE ?
                ORDER BY id DESC
                """,
                (like, like, like),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT id, title, file_name, file_type, file_size, tags_json, source_type, created_at, updated_at,
                       LENGTH(content_text) AS text_length
                FROM materials ORDER BY id DESC
                """
            ).fetchall()
    items = []
    for r in rows:
        d = dict(r)
        d["tags"] = json.loads(d.pop("tags_json", "[]") or "[]")
        items.append(d)
    return {"items": items}


@router.get("/materials/{material_id}")
def get_material(material_id: int) -> dict:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM materials WHERE id = ?", (material_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="资料不存在")
        notes = conn.execute(
            "SELECT * FROM study_notes WHERE material_id = ? ORDER BY id DESC",
            (material_id,),
        ).fetchall()
        nodes = conn.execute(
            "SELECT * FROM knowledge_nodes WHERE source_material_id = ? ORDER BY id ASC",
            (material_id,),
        ).fetchall()
    item = dict(row)
    item["outline"] = json.loads(item.pop("outline_json", "[]") or "[]")
    item["tags"] = json.loads(item.pop("tags_json", "[]") or "[]")
    return {
        "item": item,
        "notes": [dict(n) for n in notes],
        "nodes": [dict(nd) for nd in nodes],
    }


@router.post("/materials/upload")
async def upload_material(
    file: UploadFile = File(...),
    subject: str = Form(default="默认专题"),
    title: str = Form(default=""),
) -> dict:
    """上传 PDF / Word(.docx) / Obsidian Markdown(.md) / TXT / Obsidian .zip 学习资料。"""
    settings = get_settings()
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="上传文件不能为空")

    file_name = file.filename or "untitled.txt"
    suffix = Path(file_name).suffix.lower()
    now = utc_now_iso()

    # 若上传的是 Obsidian 压缩包，批量解包并建立双链关联
    if suffix == ".zip":
        notes = iter_obsidian_zip(raw_bytes)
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
                    (title, file_name, file_type, file_path, file_size, content_text, outline_json, tags_json, source_type, created_at, updated_at)
                    VALUES (?, ?, 'md', ?, ?, ?, ?, ?, 'obsidian', ?, ?)
                    """,
                    (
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
                mat_id = cur.lastrowid
                # 为该笔记本身创建或关联同名知识节点
                existing_node = conn.execute(
                    "SELECT id FROM knowledge_nodes WHERE title = ? LIMIT 1", (note["title"],)
                ).fetchone()
                if existing_node:
                    node_id = existing_node["id"]
                    conn.execute(
                        "UPDATE knowledge_nodes SET source_material_id = COALESCE(source_material_id, ?), source_obsidian_file = ? WHERE id = ?",
                        (mat_id, note["file_name"], node_id),
                    )
                else:
                    n_cur = conn.execute(
                        """
                        INSERT INTO knowledge_nodes
                        (parent_id, subject, title, summary, mastery, source_material_id, source_obsidian_file, tags_json, created_at, updated_at)
                        VALUES (NULL, ?, ?, '', 0, ?, ?, ?, ?, ?)
                        """,
                        (
                            subject,
                            note["title"],
                            mat_id,
                            note["file_name"],
                            json.dumps(note["tags"], ensure_ascii=False),
                            now,
                            now,
                        ),
                    )
                    node_id = n_cur.lastrowid

                total_links += _ensure_wikilink_nodes(
                    conn,
                    source_type="node",
                    source_id=node_id,
                    subject=subject,
                    wikilinks=note["wikilinks"],
                    now=now,
                )
                imported_materials.append({"id": mat_id, "title": note["title"]})

        return {
            "imported_count": len(imported_materials),
            "links_created": total_links,
            "items": imported_materials,
        }

    # 单文件解析
    file_type, text_content, meta = extract_text_from_file(raw_bytes, file_name)
    final_title = title.strip() or str(meta.get("title") or Path(file_name).stem)
    save_name = f"{uuid.uuid4().hex}{suffix or '.txt'}"
    (settings.materials_dir / save_name).write_bytes(raw_bytes)

    tags = meta.get("tags", [])
    outline = meta.get("outline", [])
    wikilinks = meta.get("wikilinks", [])
    source_type = "obsidian" if file_type == "md" else "upload"

    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO materials
            (title, file_name, file_type, file_path, file_size, content_text, outline_json, tags_json, source_type, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                final_title,
                file_name,
                file_type,
                save_name,
                len(raw_bytes),
                text_content,
                json.dumps(outline, ensure_ascii=False),
                json.dumps(tags, ensure_ascii=False),
                source_type,
                now,
                now,
            ),
        )
        mat_id = cur.lastrowid
        links_created = 0
        if wikilinks:
            links_created = _ensure_wikilink_nodes(
                conn,
                source_type="material",
                source_id=mat_id,
                subject=subject,
                wikilinks=wikilinks,
                now=now,
            )

    return {
        "imported_count": 1,
        "links_created": links_created,
        "item": {"id": mat_id, "title": final_title, "file_type": file_type},
    }


@router.post("/materials/scan-external")
def scan_external_materials(subject: str = Query(default="NAS资料库")) -> dict:
    """扫描挂载目录 data/external_materials 中的新文件并入库（不复制大文件，不破坏原目录）。"""
    settings = get_settings()
    ext_dir = settings.external_materials_dir
    if not ext_dir.exists():
        return {"scanned_count": 0, "imported_count": 0, "links_created": 0}

    supported = {".pdf", ".docx", ".md", ".markdown", ".txt"}
    now = utc_now_iso()
    scanned = 0
    imported = 0
    total_links = 0

    with get_db() as conn:
        existing_paths = {
            r["file_path"]
            for r in conn.execute(
                "SELECT file_path FROM materials WHERE source_type = 'external'"
            ).fetchall()
        }

        for fpath in sorted(ext_dir.rglob("*")):
            if not fpath.is_file() or fpath.suffix.lower() not in supported:
                continue
            rel = fpath.relative_to(ext_dir).as_posix()
            scanned += 1
            if rel in existing_paths:
                continue

            raw_bytes = fpath.read_bytes()
            file_type, text_content, meta = extract_text_from_file(raw_bytes, fpath.name)
            final_title = str(meta.get("title") or fpath.stem)
            tags = meta.get("tags", [])
            outline = meta.get("outline", [])
            wikilinks = meta.get("wikilinks", [])

            cur = conn.execute(
                """
                INSERT INTO materials
                (title, file_name, file_type, file_path, file_size, content_text, outline_json, tags_json, source_type, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'external', ?, ?)
                """,
                (
                    final_title,
                    fpath.name,
                    file_type,
                    rel,
                    len(raw_bytes),
                    text_content,
                    json.dumps(outline, ensure_ascii=False),
                    json.dumps(tags, ensure_ascii=False),
                    now,
                    now,
                ),
            )
            mat_id = cur.lastrowid
            if wikilinks:
                total_links += _ensure_wikilink_nodes(
                    conn,
                    source_type="material",
                    source_id=mat_id,
                    subject=subject,
                    wikilinks=wikilinks,
                    now=now,
                )
            imported += 1

    return {
        "scanned_count": scanned,
        "imported_count": imported,
        "links_created": total_links,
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
        conn.execute("DELETE FROM materials WHERE id = ?", (material_id,))
    if rel_path and src_type != "external":
        target = (settings.materials_dir / rel_path).resolve()
        if target.exists() and settings.materials_dir.resolve() in target.parents:
            target.unlink(missing_ok=True)
    return {"ok": True}


@router.post("/materials/{material_id}/ai-outline")
async def generate_material_outline(
    material_id: int,
    subject: str = Query(default="默认专题"),
    save_to_tree: bool = Query(default=True),
) -> dict:
    """调用 AI 从学习资料正文提炼知识大纲，并可选直接写入知识树节点。"""
    with get_db() as conn:
        mat = conn.execute("SELECT * FROM materials WHERE id = ?", (material_id,)).fetchone()
    if not mat:
        raise HTTPException(status_code=404, detail="资料不存在")
    if not mat["content_text"].strip():
        raise HTTPException(status_code=400, detail="该资料正文为空，无法拆解大纲")

    try:
        nodes_tree = await ai_outline_material(mat["title"], mat["content_text"])
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI 拆解大纲失败：{exc}") from exc

    created_ids: list[int] = []
    if save_to_tree:
        now = utc_now_iso()
        with get_db() as conn:
            for item in nodes_tree:
                p_cur = conn.execute(
                    """
                    INSERT INTO knowledge_nodes
                    (parent_id, subject, title, summary, mastery, source_material_id, tags_json, created_at, updated_at)
                    VALUES (NULL, ?, ?, ?, 0, ?, ?, ?, ?)
                    """,
                    (
                        subject,
                        str(item.get("title", "未命名考点"))[:120],
                        str(item.get("summary", "")),
                        material_id,
                        json.dumps(item.get("tags", []), ensure_ascii=False),
                        now,
                        now,
                    ),
                )
                parent_id = p_cur.lastrowid
                created_ids.append(parent_id)
                for child in item.get("children", []) or []:
                    c_cur = conn.execute(
                        """
                        INSERT INTO knowledge_nodes
                        (parent_id, subject, title, summary, mastery, source_material_id, tags_json, created_at, updated_at)
                        VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)
                        """,
                        (
                            parent_id,
                            subject,
                            str(child.get("title", "子考点"))[:120],
                            str(child.get("summary", "")),
                            material_id,
                            json.dumps(child.get("tags", []), ensure_ascii=False),
                            now,
                            now,
                        ),
                    )
                    created_ids.append(c_cur.lastrowid)

    return {"outline": nodes_tree, "created_node_ids": created_ids}


@router.post("/notes")
def create_note(body: NoteCreate) -> dict:
    now = utc_now_iso()
    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO study_notes(material_id, node_id, title, content_md, page_ref, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (body.material_id, body.node_id, body.title.strip(), body.content_md, body.page_ref, now, now),
        )
        row = conn.execute("SELECT * FROM study_notes WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {"item": dict(row)}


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
                "SELECT * FROM knowledge_nodes WHERE subject = ? ORDER BY COALESCE(parent_id, 0), id ASC",
                (subject.strip(),),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM knowledge_nodes ORDER BY subject ASC, COALESCE(parent_id, 0), id ASC"
            ).fetchall()
    items = []
    for r in rows:
        d = dict(r)
        d["tags"] = json.loads(d.pop("tags_json", "[]") or "[]")
        items.append(d)
    return {"items": items}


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
    """返回「资料 - 知识节点 - 题库统计」关系图谱，供前端渲染知识网络。"""
    with get_db() as conn:
        if subject.strip():
            kn_rows = conn.execute(
                "SELECT * FROM knowledge_nodes WHERE subject = ?", (subject.strip(),)
            ).fetchall()
        else:
            kn_rows = conn.execute("SELECT * FROM knowledge_nodes").fetchall()
        mat_rows = conn.execute("SELECT id, title, file_type FROM materials").fetchall()
        link_rows = conn.execute("SELECT * FROM knowledge_links").fetchall()
        q_counts = conn.execute(
            "SELECT node_id, COUNT(*) AS cnt, SUM(wrong_count) AS wrongs FROM questions WHERE node_id IS NOT NULL GROUP BY node_id"
        ).fetchall()

    q_map = {r["node_id"]: {"q_count": r["cnt"], "wrong_count": r["wrongs"] or 0} for r in q_counts}
    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    kn_ids = {r["id"] for r in kn_rows}

    for r in kn_rows:
        stats = q_map.get(r["id"], {"q_count": 0, "wrong_count": 0})
        nodes.append(
            {
                "id": f"node:{r['id']}",
                "raw_id": r["id"],
                "kind": "node",
                "label": r["title"],
                "subject": r["subject"],
                "mastery": r["mastery"],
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
        if r["source_material_id"]:
            edges.append(
                {
                    "source": f"material:{r['source_material_id']}",
                    "target": f"node:{r['id']}",
                    "relation": "derived",
                }
            )

    used_mat_ids = {r["source_material_id"] for r in kn_rows if r["source_material_id"]}
    for lk in link_rows:
        if lk["target_node_id"] not in kn_ids:
            continue
        if lk["source_type"] == "material":
            used_mat_ids.add(lk["source_id"])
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
        if not subject.strip() or m["id"] in used_mat_ids:
            nodes.append(
                {
                    "id": f"material:{m['id']}",
                    "raw_id": m["id"],
                    "kind": "material",
                    "label": m["title"],
                    "file_type": m["file_type"],
                }
            )

    return {"nodes": nodes, "edges": edges}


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
