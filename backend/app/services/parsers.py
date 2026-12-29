from __future__ import annotations

import io
import re
import zipfile
from pathlib import Path
from typing import Any

import pymupdf
import openpyxl
import yaml
from docx import Document

WIKILINK_RE = re.compile(r"\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$", re.MULTILINE)
CALLOUT_RE = re.compile(r"^>\s*\[!([a-zA-Z0-9_-]+)\][+-]?\s*(.*)$", re.MULTILINE)


def parse_obsidian_markdown(raw_md: str, fallback_title: str = "未命名笔记") -> dict[str, Any]:
    """解析 Obsidian Markdown 的 Frontmatter、双链、标题树与标签。"""
    frontmatter: dict[str, Any] = {}
    body = raw_md

    if raw_md.startswith("---"):
        parts = raw_md.split("---", 2)
        if len(parts) == 3:
            try:
                loaded = yaml.safe_load(parts[1]) or {}
                if isinstance(loaded, dict):
                    frontmatter = loaded
                body = parts[2].lstrip("\r\n")
            except yaml.YAMLError:
                body = raw_md

    tags: list[str] = []
    raw_tags = frontmatter.get("tags") or frontmatter.get("tag")
    if isinstance(raw_tags, list):
        tags.extend(str(t).strip().lstrip("#") for t in raw_tags if str(t).strip())
    elif isinstance(raw_tags, str):
        tags.extend(t.strip().lstrip("#") for t in re.split(r"[,\s]+", raw_tags) if t.strip())

    # 行内标签（忽略代码块内的 #）
    inline_tags = re.findall(r"(?<!\S)#([A-Za-z0-9_\-\u4e00-\u9fa5/]+)", body)
    for t in inline_tags:
        if t not in tags:
            tags.append(t)

    wikilinks = []
    for match in WIKILINK_RE.finditer(body):
        target = match.group(1).strip()
        if target and target not in wikilinks:
            wikilinks.append(target)

    headings = []
    for match in HEADING_RE.finditer(body):
        headings.append({"level": len(match.group(1)), "title": match.group(2).strip()})

    title = str(frontmatter.get("title") or "").strip()
    if not title and headings:
        title = headings[0]["title"]
    if not title:
        title = fallback_title

    return {
        "title": title,
        "frontmatter": frontmatter,
        "tags": tags,
        "wikilinks": wikilinks,
        "headings": headings,
        "body": body,
    }


def extract_text_from_file(file_bytes: bytes, file_name: str) -> tuple[str, str, dict[str, Any]]:
    """根据扩展名提取文本内容，返回 (file_type, text, extra_meta)。"""
    suffix = Path(file_name).suffix.lower()

    if suffix == ".pdf":
        doc = pymupdf.open(stream=file_bytes, filetype="pdf")
        pages: list[str] = []
        toc_items = []
        try:
            for item in doc.get_toc():
                toc_items.append({"level": item[0], "title": item[1], "page": item[2]})
            for idx, page in enumerate(doc, start=1):
                txt = page.get_text("text").strip()
                if txt:
                    pages.append(f"## 第 {idx} 页\n\n{txt}")
        finally:
            doc.close()
        return "pdf", "\n\n---\n\n".join(pages), {"outline": toc_items}

    if suffix == ".docx":
        document = Document(io.BytesIO(file_bytes))
        blocks: list[str] = []
        outline: list[dict[str, Any]] = []
        for para in document.paragraphs:
            txt = para.text.strip()
            if not txt:
                continue
            style_name = (para.style.name or "").lower()
            if "heading" in style_name or "标题" in style_name:
                outline.append({"level": 1, "title": txt})
                blocks.append(f"## {txt}")
            else:
                blocks.append(txt)
        for tbl in document.tables:
            for row in tbl.rows:
                cells = [c.text.strip().replace("\n", " ") for c in row.cells]
                if any(cells):
                    blocks.append(" | ".join(cells))
        return "docx", "\n\n".join(blocks), {"outline": outline}

    if suffix in (".md", ".markdown"):
        raw = file_bytes.decode("utf-8", errors="replace")
        parsed = parse_obsidian_markdown(raw, fallback_title=Path(file_name).stem)
        return "md", parsed["body"], {
            "title": parsed["title"],
            "tags": parsed["tags"],
            "wikilinks": parsed["wikilinks"],
            "outline": parsed["headings"],
        }

    # 默认当作纯文本
    raw = file_bytes.decode("utf-8", errors="replace")
    return "txt", raw, {"outline": []}


def iter_obsidian_zip(zip_bytes: bytes) -> list[dict[str, Any]]:
    """解包 Obsidian 压缩包内的所有 Markdown 笔记，忽略隐藏配置目录。"""
    notes: list[dict[str, Any]] = []
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            name = info.filename
            # 跳过 .obsidian/ 或 __MACOSX/
            parts = Path(name).parts
            if any(p.startswith(".") or p == "__MACOSX" for p in parts):
                continue
            if Path(name).suffix.lower() not in (".md", ".markdown"):
                continue
            raw = zf.read(info).decode("utf-8", errors="replace")
            parsed = parse_obsidian_markdown(raw, fallback_title=Path(name).stem)
            parsed["file_name"] = name
            notes.append(parsed)
    return notes


def parse_excel_questions(file_bytes: bytes, default_subject: str = "综合") -> list[dict[str, Any]]:
    """解析 Excel (.xlsx) 题库模板或常规题库表格。"""
    wb = openpyxl.load_workbook(io.BytesIO(file_bytes), read_only=True, data_only=True)
    ws = wb.active
    rows = list(ws.iter_rows(values_only=True))
    wb.close()

    if len(rows) < 2:
        return []

    headers = [str(h or "").strip().lower() for h in rows[0]]
    col_map: dict[str, int] = {}
    aliases = {
        "q_type": ("题型", "类型", "type", "q_type"),
        "stem": ("题干", "题目", "问题", "stem", "question"),
        "opt_a": ("a", "选项a", "option_a"),
        "opt_b": ("b", "选项b", "option_b"),
        "opt_c": ("c", "选项c", "option_c"),
        "opt_d": ("d", "选项d", "option_d"),
        "opt_e": ("e", "选项e", "option_e"),
        "answer": ("答案", "正确答案", "answer"),
        "analysis": ("解析", "答案解析", "analysis", "explanation"),
        "subject": ("专题", "学科", "科目", "subject"),
        "difficulty": ("难度", "difficulty"),
        "group_title": ("材料标题", "材料", "group_title"),
        "material_text": ("材料正文", "阅读材料", "material_text"),
    }
    for key, names in aliases.items():
        for idx, h in enumerate(headers):
            if h in names:
                col_map[key] = idx
                break

    if "stem" not in col_map:
        raise ValueError("Excel 表格第一行必须包含「题干」或「题目」列")

    type_alias = {
        "单选": "single",
        "单选题": "single",
        "single": "single",
        "多选": "multiple",
        "多选题": "multiple",
        "multiple": "multiple",
        "不定项": "indefinite",
        "不定项选择": "indefinite",
        "indefinite": "indefinite",
        "判断": "judge",
        "判断题": "judge",
        "judge": "judge",
        "填空": "fill",
        "填空题": "fill",
        "fill": "fill",
        "简答": "essay",
        "简答题": "essay",
        "论述": "essay",
        "论述题": "essay",
        "翻译": "essay",
        "写作": "essay",
        "essay": "essay",
    }

    def cell(r: tuple[Any, ...], k: str) -> str:
        idx = col_map.get(k)
        if idx is None or idx >= len(r) or r[idx] is None:
            return ""
        return str(r[idx]).strip()

    questions: list[dict[str, Any]] = []
    for r in rows[1:]:
        stem = cell(r, "stem")
        if not stem:
            continue
        raw_type = cell(r, "q_type").lower()
        q_type = type_alias.get(raw_type, "single")

        options = []
        for letter, key in (("A", "opt_a"), ("B", "opt_b"), ("C", "opt_c"), ("D", "opt_d"), ("E", "opt_e")):
            val = cell(r, key)
            if val:
                options.append({"key": letter, "text": val})

        if q_type == "judge" and not options:
            options = [{"key": "A", "text": "正确"}, {"key": "B", "text": "错误"}]

        raw_ans = cell(r, "answer")
        if q_type in ("single", "multiple", "indefinite", "judge"):
            if q_type == "judge" and raw_ans in ("对", "正确", "T", "True", "true", "√"):
                ans_list = ["A"]
            elif q_type == "judge" and raw_ans in ("错", "错误", "F", "False", "false", "×"):
                ans_list = ["B"]
            else:
                ans_list = re.findall(r"[A-F]", raw_ans.upper()) or ([raw_ans] if raw_ans else [])
        else:
            ans_list = [raw_ans] if raw_ans else []

        diff_raw = cell(r, "difficulty")
        try:
            difficulty = max(1, min(5, int(diff_raw))) if diff_raw else 2
        except ValueError:
            difficulty = 2

        questions.append(
            {
                "q_type": q_type,
                "stem": stem,
                "options": options,
                "answer": ans_list,
                "analysis": cell(r, "analysis"),
                "subject": cell(r, "subject") or default_subject,
                "difficulty": difficulty,
                "group_title": cell(r, "group_title"),
                "material_text": cell(r, "material_text"),
                "rubric": [],
            }
        )
    return questions


def parse_text_questions_heuristic(raw_text: str, default_subject: str = "综合") -> list[dict[str, Any]]:
    """正则启发式解析规整文本题库（如 1. 题干 / A. 选项 / 答案：A / 解析：...）。"""
    blocks = re.split(r"(?m)(?=^\s*(?:\d+[\.\、\)]|【第?\d+题】))", raw_text.strip())
    parsed: list[dict[str, Any]] = []

    for blk in blocks:
        blk = blk.strip()
        if not blk or len(blk) < 6:
            continue
        # 分离答案和解析
        ans_match = re.search(r"(?:参考答案|正确答案|答案)\s*[:：]\s*(.+)", blk)
        ana_match = re.search(r"(?:答案解析|解析)\s*[:：]\s*([\s\S]+)$", blk)

        answer_str = ans_match.group(1).strip() if ans_match else ""
        analysis_str = ana_match.group(1).strip() if ana_match else ""

        core = blk
        if ans_match:
            core = core[: ans_match.start()].strip()
        elif ana_match:
            core = core[: ana_match.start()].strip()

        opt_matches = list(re.finditer(r"(?m)^\s*([A-E])[\.\、\)\s]\s*(.+)$", core))
        if opt_matches:
            stem = core[: opt_matches[0].start()].strip()
            stem = re.sub(r"^\s*\d+[\.\、\)]\s*", "", stem)
            options = [{"key": m.group(1), "text": m.group(2).strip()} for m in opt_matches]
            ans_letters = re.findall(r"[A-E]", answer_str.upper())
            q_type = "multiple" if len(ans_letters) > 1 else "single"
            parsed.append(
                {
                    "q_type": q_type,
                    "stem": stem,
                    "options": options,
                    "answer": ans_letters or ([answer_str] if answer_str else []),
                    "analysis": analysis_str,
                    "subject": default_subject,
                    "difficulty": 2,
                    "rubric": [],
                }
            )
        else:
            stem = re.sub(r"^\s*\d+[\.\、\)]\s*", "", core)
            if len(stem) >= 8:
                parsed.append(
                    {
                        "q_type": "essay",
                        "stem": stem,
                        "options": [],
                        "answer": [answer_str] if answer_str else [],
                        "analysis": analysis_str,
                        "subject": default_subject,
                        "difficulty": 2,
                        "rubric": [],
                    }
                )
    return parsed
