from __future__ import annotations

import io
import re
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any, Optional

import openpyxl
import pymupdf
import yaml
from docx import Document

WIKILINK_RE = re.compile(r"\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$", re.MULTILINE)
CALLOUT_RE = re.compile(r"^>\s*\[!([a-zA-Z0-9_-]+)\][+-]?\s*(.*)$", re.MULTILINE)

SUPPORTED_MATERIAL_EXTS = {".pdf", ".docx", ".pptx", ".xlsx", ".md", ".markdown", ".txt"}


def decode_text_bytes(raw: bytes) -> str:
    """按常见中文/Unicode 编码阶梯解码纯文本，避免 GBK/GB18030/UTF-16 变乱码。"""
    if not raw:
        return ""
    # BOM 快速检测
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return raw.decode("utf-16")
        except UnicodeDecodeError:
            pass
    for enc in ("utf-8-sig", "utf-8", "gb18030", "utf-16"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def detect_binary_magic(raw: bytes) -> Optional[str]:
    """检测常见二进制文件魔数，防止二进制流被当成纯文本入库污染数据库。"""
    if not raw:
        return None
    if raw.startswith(b"PK\x03\x04"):
        return "zip_or_office"
    if raw.startswith(b"%PDF-"):
        return "pdf"
    if raw.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
        return "ole_legacy"
    if raw.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff", b"GIF87a", b"GIF89a", b"BM")):
        return "image"
    if raw.startswith((b"ID3", b"\xff\xfb", b"fLaC", b"OggS", b"RIFF")):
        return "media"
    return None


def is_binary_bytes(raw: bytes) -> bool:
    """判断字节流是否为二进制文件（排除纯 UTF-16 文本）。"""
    if not raw:
        return False
    if detect_binary_magic(raw) is not None:
        return True
    # 若带 UTF-16 BOM 且能顺利解码，不当二进制
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            raw[:4096].decode("utf-16")
            return False
        except UnicodeDecodeError:
            return True
    sample = raw[:4096]
    if b"\x00" in sample:
        return True
    ctrl_count = sum(1 for b in sample if b < 32 and b not in (9, 10, 12, 13))
    return (ctrl_count / max(1, len(sample))) > 0.05


def _decode_zip_member_name(info: zipfile.ZipInfo) -> str:
    """修复 Windows 压缩工具生成的不带 UTF-8 标记的中文 ZIP 路径乱码。"""
    name = info.filename
    if not (info.flag_bits & 0x800):
        try:
            name = name.encode("cp437").decode("gb18030")
        except Exception:
            try:
                name = name.encode("cp437").decode("utf-8")
            except Exception:
                pass
    return name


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

    # 剥离 fenced code block 后再提取行内标签，避免误提取代码中的 #注释
    body_no_code = re.sub(r"```[\s\S]*?```", "", body)
    inline_tags = re.findall(r"(?<!\S)#([A-Za-z0-9_\-\u4e00-\u9fa5/]+)", body_no_code)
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


def _extract_xml_paragraphs(xml_bytes: bytes) -> list[str]:
    """从 PowerPoint slide/notes XML 中提取每一段落的纯文本。"""
    root = ET.fromstring(xml_bytes)
    paragraphs: list[str] = []
    for elem in root.iter():
        if elem.tag.endswith("}p") or elem.tag == "p":
            texts: list[str] = []
            for child in elem.iter():
                if child.tag.endswith("}t") and child.text:
                    texts.append(child.text)
            line = "".join(texts).strip()
            if line:
                paragraphs.append(line)
    return paragraphs


def extract_pptx_text(file_bytes: bytes) -> tuple[str, list[dict[str, Any]]]:
    """零第三方依赖解析 .pptx 课件每页正文与演讲者备注。"""
    magic = detect_binary_magic(file_bytes)
    if magic == "ole_legacy":
        raise ValueError("检测到旧版 .ppt 二进制格式，请在 PowerPoint / WPS 中「另存为 .pptx」或导出 PDF 后上传")
    try:
        zf = zipfile.ZipFile(io.BytesIO(file_bytes))
    except zipfile.BadZipFile as exc:
        raise ValueError("PPTX 文件已损坏或不是标准 .pptx 格式，请重新导出后再试") from exc

    with zf:
        slide_entries: list[tuple[int, str]] = []
        for name in zf.namelist():
            m = re.match(r"^ppt/slides/slide(\d+)\.xml$", name)
            if m:
                slide_entries.append((int(m.group(1)), name))
        slide_entries.sort(key=lambda x: x[0])

        if not slide_entries:
            raise ValueError("PPTX 文件中未找到任何幻灯片内容，请确认文件完整")

        pages: list[str] = []
        outline: list[dict[str, Any]] = []
        for slide_no, slide_path in slide_entries:
            paras = _extract_xml_paragraphs(zf.read(slide_path))
            # 尝试提取对应页演讲者备注
            notes_path = f"ppt/notesSlides/notesSlide{slide_no}.xml"
            note_paras: list[str] = []
            if notes_path in zf.namelist():
                try:
                    raw_notes = _extract_xml_paragraphs(zf.read(notes_path))
                    # 过滤纯页码备注
                    note_paras = [p for p in raw_notes if not p.isdigit()]
                except Exception:
                    note_paras = []

            if not paras and not note_paras:
                continue

            slide_title = paras[0][:60] if paras else f"第 {slide_no} 页"
            outline.append({"level": 1, "title": f"P{slide_no} {slide_title}", "page": slide_no})
            body_lines = [f"## 第 {slide_no} 页：{slide_title}"]
            if len(paras) > 1:
                body_lines.extend(f"- {p}" for p in paras[1:])
            if note_paras:
                body_lines.append("")
                body_lines.append("> **演讲备注**：" + " ".join(note_paras))
            pages.append("\n".join(body_lines))

    return "\n\n---\n\n".join(pages), outline


def extract_xlsx_text(file_bytes: bytes) -> tuple[str, list[dict[str, Any]]]:
    """将 Excel (.xlsx) 学习表格转为结构化 Markdown 表格。"""
    magic = detect_binary_magic(file_bytes)
    if magic == "ole_legacy":
        raise ValueError("检测到旧版 .xls 格式，请先另存为 .xlsx 后再上传")
    try:
        wb = openpyxl.load_workbook(io.BytesIO(file_bytes), read_only=True, data_only=True)
    except Exception as exc:
        raise ValueError(f"Excel 文件解析失败，请确认是有效的 .xlsx 文件：{exc}") from exc

    sections: list[str] = []
    outline: list[dict[str, Any]] = []
    try:
        for sheet_name in wb.sheetnames:
            ws = wb[sheet_name]
            rows = []
            for row in ws.iter_rows(values_only=True):
                cells = [str(c).strip().replace("\n", " ").replace("|", "\\|") if c is not None else "" for c in row]
                if any(cells):
                    rows.append(cells)
                if len(rows) >= 500:
                    break
            if not rows:
                continue
            outline.append({"level": 1, "title": sheet_name})
            col_cnt = max(len(r) for r in rows)
            norm_rows = [r + [""] * (col_cnt - len(r)) for r in rows]
            md_lines = [f"## 工作表：{sheet_name}", ""]
            md_lines.append("| " + " | ".join(norm_rows[0]) + " |")
            md_lines.append("| " + " | ".join(["---"] * col_cnt) + " |")
            for r in norm_rows[1:]:
                md_lines.append("| " + " | ".join(r) + " |")
            sections.append("\n".join(md_lines))
    finally:
        wb.close()

    return "\n\n".join(sections), outline


def render_pdf_pages_png(
    file_bytes: bytes, *, start_page: int = 1, max_pages: int = 5, scale: float = 1.6
) -> list[tuple[int, bytes]]:
    """将指定页码范围的 PDF 渲染为 PNG 字节流，供多模态视觉 AI 识别扫描件文字。"""
    try:
        doc = pymupdf.open(stream=file_bytes, filetype="pdf")
    except Exception as exc:
        raise ValueError(f"无法打开 PDF 文件：{exc}") from exc

    images: list[tuple[int, bytes]] = []
    try:
        if doc.is_encrypted and not doc.authenticate(""):
            raise ValueError("该 PDF 已加密保护，请先解除密码后再提取文字")
        total = len(doc)
        first = max(1, start_page)
        last = min(total, first + max(1, max_pages) - 1)
        mat = pymupdf.Matrix(scale, scale)
        for pno in range(first, last + 1):
            pix = doc[pno - 1].get_pixmap(matrix=mat, alpha=False)
            images.append((pno, pix.tobytes("png")))
    finally:
        doc.close()
    return images


def extract_text_from_file(file_bytes: bytes, file_name: str) -> tuple[str, str, dict[str, Any]]:
    """根据扩展名与魔数安全提取文本内容，返回 (file_type, text, extra_meta)。"""
    suffix = Path(file_name).suffix.lower()
    magic = detect_binary_magic(file_bytes)

    if suffix == ".pdf":
        if magic not in (None, "pdf"):
            raise ValueError("文件内容与 .pdf 扩展名不匹配，请检查文件是否损坏")
        try:
            doc = pymupdf.open(stream=file_bytes, filetype="pdf")
        except Exception as exc:
            raise ValueError(f"PDF 文件损坏或无法读取：{exc}") from exc
        pages: list[str] = []
        toc_items = []
        page_count = 0
        try:
            if doc.is_encrypted and not doc.authenticate(""):
                raise ValueError("该 PDF 受密码保护，请先解除密码后再上传")
            page_count = len(doc)
            for item in doc.get_toc():
                toc_items.append({"level": item[0], "title": item[1], "page": item[2]})
            for idx, page in enumerate(doc, start=1):
                txt = page.get_text("text").strip()
                if txt:
                    pages.append(f"## 第 {idx} 页\n\n{txt}")
        finally:
            doc.close()
        joined = "\n\n---\n\n".join(pages)
        is_scanned = page_count > 0 and len(joined.strip()) < 30
        return "pdf", joined, {
            "outline": toc_items,
            "page_count": page_count,
            "is_scanned": is_scanned,
        }

    if suffix == ".docx":
        if magic == "ole_legacy":
            raise ValueError("该文件实际为旧版 .doc 格式，请在 Word/WPS 中「另存为 .docx」或导出 PDF 后上传")
        try:
            document = Document(io.BytesIO(file_bytes))
        except Exception as exc:
            raise ValueError(f"Word (.docx) 文件损坏或格式不规范：{exc}") from exc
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

    if suffix == ".pptx":
        text_md, outline = extract_pptx_text(file_bytes)
        return "pptx", text_md, {"outline": outline}

    if suffix == ".xlsx":
        text_md, outline = extract_xlsx_text(file_bytes)
        return "xlsx", text_md, {"outline": outline}

    if suffix in (".md", ".markdown"):
        if is_binary_bytes(file_bytes):
            raise ValueError("检测到二进制内容而非 Markdown 纯文本，请检查文件是否损坏")
        raw = decode_text_bytes(file_bytes)
        parsed = parse_obsidian_markdown(raw, fallback_title=Path(file_name).stem)
        return "md", parsed["body"], {
            "title": parsed["title"],
            "tags": parsed["tags"],
            "wikilinks": parsed["wikilinks"],
            "outline": parsed["headings"],
        }

    if suffix == ".txt":
        if is_binary_bytes(file_bytes):
            raise ValueError("检测到该 .txt 文件实际包含二进制内容，请上传标准纯文本文件")
        raw = decode_text_bytes(file_bytes)
        return "txt", raw, {"outline": []}

    if suffix in (".doc", ".ppt", ".xls"):
        modern = suffix + "x"
        raise ValueError(
            f"暂不支持旧版二进制 {suffix} 格式，请先在 Office / WPS 中另存为 {modern} 或 PDF 后再上传"
        )

    raise ValueError(
        f"不支持的文件格式「{suffix or '无扩展名'}」。当前支持：PDF、Word(.docx)、PPT(.pptx)、Excel(.xlsx)、Obsidian Markdown(.md/.zip)、TXT"
    )


def iter_obsidian_zip(zip_bytes: bytes) -> list[dict[str, Any]]:
    """解包 Obsidian 压缩包内的所有 Markdown 笔记，兼容 Windows GBK 中文文件名与隐藏目录过滤。"""
    try:
        zf = zipfile.ZipFile(io.BytesIO(zip_bytes))
    except zipfile.BadZipFile as exc:
        raise ValueError("压缩包已损坏或不是有效的 .zip 文件") from exc

    notes: list[dict[str, Any]] = []
    with zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            name = _decode_zip_member_name(info)
            parts = Path(name).parts
            if any(p.startswith(".") or p == "__MACOSX" for p in parts):
                continue
            if Path(name).suffix.lower() not in (".md", ".markdown"):
                continue
            raw_bytes = zf.read(info)
            if is_binary_bytes(raw_bytes):
                continue
            raw = decode_text_bytes(raw_bytes)
            parsed = parse_obsidian_markdown(raw, fallback_title=Path(name).stem)
            parsed["file_name"] = name
            notes.append(parsed)
    return notes


def parse_excel_questions(file_bytes: bytes, default_subject: str = "综合") -> list[dict[str, Any]]:
    """解析 Excel (.xlsx) 题库模板或常规题库表格。"""
    try:
        wb = openpyxl.load_workbook(io.BytesIO(file_bytes), read_only=True, data_only=True)
    except Exception as exc:
        raise ValueError(f"Excel 试卷文件损坏或非标准 .xlsx：{exc}") from exc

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
