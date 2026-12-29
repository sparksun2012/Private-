from __future__ import annotations

import json
from typing import Any

from urllib.parse import quote

from app.core.database import get_db, utc_now_iso


def build_markdown_download_headers(filename: str, fallback: str = "export.md") -> dict[str, str]:
    """生成符合 RFC 5987 的中文文件名响应头，避免 Starlette latin-1 编码异常。"""
    encoded = quote(filename, safe="")
    return {
        "Content-Disposition": f'attachment; filename="{fallback}"; filename*=UTF-8\'\'{encoded}'
    }


def export_material_obsidian_card(material_id: int, base_web_url: str = "") -> tuple[str, str]:
    """为单份学习资料生成标准的 Obsidian 索引与关联知识卡（含双链与直达链接）。"""
    with get_db() as conn:
        mat = conn.execute("SELECT * FROM materials WHERE id = ?", (material_id,)).fetchone()
        if not mat:
            raise ValueError("学习资料不存在")

        nodes = conn.execute(
            """
            SELECT DISTINCT n.*
            FROM knowledge_nodes n
            WHERE n.source_material_id = ?
               OR n.id IN (
                   SELECT target_node_id FROM knowledge_links
                   WHERE source_type = 'material' AND source_id = ?
               )
            ORDER BY n.id ASC
            """,
            (material_id, material_id),
        ).fetchall()
        notes = conn.execute(
            "SELECT * FROM study_notes WHERE material_id = ? ORDER BY id ASC",
            (material_id,),
        ).fetchall()

    tags = json.loads(mat["tags_json"] or "[]")
    outline = json.loads(mat["outline_json"] or "[]")
    tag_lines = "\n".join(f"  - {t}" for t in (tags or ["学习资料", mat["file_type"]]))

    portal_link = f"{base_web_url.rstrip('/')}/library?material={material_id}" if base_web_url else f"/library?material={material_id}"
    lines = [
        "---",
        f"title: {mat['title']}",
        f"source_type: {mat['file_type']}",
        f"jixiu_material_id: {material_id}",
        f"exported_at: {utc_now_iso()}",
        "tags:",
        tag_lines,
        "---",
        "",
        f"# {mat['title']}",
        "",
        "> [!info] 霁岫 E-Learning 工作台索引",
        f"> - 原文件名：`{mat['file_name']}`",
        f"> - 在线阅读直达：[打开工作台原文]({portal_link})",
        "",
    ]

    if nodes:
        lines.append("## 关联知识树节点（双链）")
        lines.append("")
        for n in nodes:
            lines.append(f"- [[{n['title']}]] （专题：`{n['subject']}` · 掌握度：{n['mastery']}%）")
            if n["summary"]:
                lines.append(f"  - 要点：{n['summary']}")
        lines.append("")

    if outline:
        lines.append("## 资料结构大纲")
        lines.append("")
        for item in outline:
            lvl = max(1, min(6, int(item.get("level", 1))))
            indent = "  " * (lvl - 1)
            lines.append(f"{indent}- {item.get('title', '')}")
        lines.append("")

    if notes:
        lines.append("## 学习摘录与笔记")
        lines.append("")
        for note in notes:
            ref = f"（定位：{note['page_ref']}）" if note["page_ref"] else ""
            lines.append(f"### {note['title']} {ref}".strip())
            lines.append("")
            lines.append(note["content_md"])
            lines.append("")

    filename = f"{mat['title']}-索引卡.md".replace("/", "_").replace("\\", "_")
    return filename, "\n".join(lines)


def export_wrong_questions_markdown(subject: str = "") -> tuple[str, str]:
    """导出错题复盘集为 Obsidian 标准 Callout + 双链格式 Markdown。"""
    with get_db() as conn:
        if subject:
            rows = conn.execute(
                """
                SELECT q.*, n.title AS node_title
                FROM questions q
                LEFT JOIN knowledge_nodes n ON q.node_id = n.id
                WHERE q.wrong_count > 0 AND q.subject = ?
                ORDER BY q.wrong_count DESC, q.updated_at DESC
                """,
                (subject,),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT q.*, n.title AS node_title
                FROM questions q
                LEFT JOIN knowledge_nodes n ON q.node_id = n.id
                WHERE q.wrong_count > 0
                ORDER BY q.wrong_count DESC, q.updated_at DESC
                """
            ).fetchall()

    title_name = f"{subject or '全科'}错题复盘集"
    lines = [
        "---",
        f"title: {title_name}",
        f"exported_at: {utc_now_iso()}",
        "tags:",
        "  - 错题本",
        "  - 霁岫工作台",
        "---",
        "",
        f"# {title_name}",
        "",
    ]

    if not rows:
        lines.append("> [!success] 当前筛选范围内暂无错题记录。")
        return f"{title_name}.md", "\n".join(lines)

    for idx, q in enumerate(rows, start=1):
        opts = json.loads(q["options_json"] or "[]")
        ans = json.loads(q["answer_json"] or "[]")
        ans_str = "、".join(str(a) for a in ans) if isinstance(ans, list) else str(ans)
        node_link = f"[[{q['node_title']}]]" if q["node_title"] else "未归类"

        lines.append(f"## 第 {idx} 题（错 {q['wrong_count']} 次 · {q['subject']}）")
        lines.append(f"- 关联知识点：{node_link}")
        lines.append(f"- 题型：`{q['q_type']}` | 来源：{q['source']}")
        lines.append("")
        lines.append(q["stem"])
        lines.append("")
        for o in opts:
            lines.append(f"- **{o.get('key', '')}.** {o.get('text', '')}")
        if opts:
            lines.append("")

        lines.append("> [!warning]- 查看标准答案与解析")
        lines.append(f"> **参考答案**：{ans_str}")
        if q["analysis"]:
            for ana_line in q["analysis"].splitlines():
                lines.append(f"> {ana_line}")
        lines.append("")

    return f"{title_name}.md", "\n".join(lines)


def export_knowledge_subject_markdown(subject: str) -> tuple[str, str]:
    """导出整个专题的知识树为 Obsidian 汇总 MOC（Map of Content）笔记。"""
    with get_db() as conn:
        nodes = conn.execute(
            "SELECT * FROM knowledge_nodes WHERE subject = ? ORDER BY COALESCE(parent_id, 0), id ASC",
            (subject,),
        ).fetchall()

    lines = [
        "---",
        f"title: {subject}-知识体系MOC",
        f"exported_at: {utc_now_iso()}",
        "tags:",
        f"  - {subject}",
        "  - 知识图谱",
        "---",
        "",
        f"# {subject} 个人知识体系",
        "",
    ]
    by_parent: dict[Any, list[Any]] = {}
    for n in nodes:
        by_parent.setdefault(n["parent_id"], []).append(n)

    def render_branch(parent_id: Any, depth: int) -> None:
        for node in by_parent.get(parent_id, []):
            prefix = "  " * depth
            lines.append(f"{prefix}- [[{node['title']}]] `掌握度 {node['mastery']}%`")
            if node["summary"]:
                lines.append(f"{prefix}  > {node['summary']}")
            render_branch(node["id"], depth + 1)

    render_branch(None, 0)
    return f"{subject}-知识体系MOC.md", "\n".join(lines)
