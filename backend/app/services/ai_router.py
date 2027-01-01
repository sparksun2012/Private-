from __future__ import annotations

import base64
import json
import re
from typing import Any, Optional

import httpx

from app.core.database import get_db
from app.core.security import decrypt_secret

# 常见免费/高性价比云端及本地 LLM 预设模板（不包含任何密钥）
FREE_PROVIDER_PRESETS = [
    {
        "id": "zhipu_free",
        "name": "智谱开放平台 (GLM-4-Flash 免费)",
        "provider_type": "openai_compat",
        "base_url": "https://open.bigmodel.cn/api/paas/v4",
        "model_name": "glm-4-flash",
        "scene_tags": ["general", "vocab", "exam", "outline"],
        "notes": "国内直连稳定，GLM-4-Flash 长期免费，适合日常刷题解析、单词造句与知识拆解。",
    },
    {
        "id": "siliconflow",
        "name": "硅基流动 SiliconFlow (免费开源模型)",
        "provider_type": "openai_compat",
        "base_url": "https://api.siliconflow.cn/v1",
        "model_name": "Qwen/Qwen2.5-7B-Instruct",
        "scene_tags": ["general", "vocab", "outline"],
        "notes": "国内直连，提供 Qwen2.5-7B / GLM-4-9B 等免费开源模型，也可低成本切换 DeepSeek-V3/R1。",
    },
    {
        "id": "gemini_free",
        "name": "Google Gemini (AI Studio 免费层)",
        "provider_type": "gemini",
        "base_url": "https://generativelanguage.googleapis.com/v1beta",
        "model_name": "gemini-3.5-flash-lite",
        "scene_tags": ["general", "exam", "outline", "vocab"],
        "notes": "官方免费层极速稳定（2s级响应、配额更高），亦可在编辑中切换为 gemini-3.8-flash 或 gemini-flash-latest。",
    },
    {
        "id": "groq_free",
        "name": "Groq (高速免费推理)",
        "provider_type": "openai_compat",
        "base_url": "https://api.groq.com/openai/v1",
        "model_name": "llama-3.3-70b-versatile",
        "scene_tags": ["general", "vocab"],
        "notes": "推理速度极快，适合英语造句批改与实时对话助教（需服务器可访问海外网络）。",
    },
    {
        "id": "ollama_local",
        "name": "本地 / 局域网 Ollama",
        "provider_type": "ollama",
        "base_url": "http://host.docker.internal:11434",
        "model_name": "qwen2.5:7b",
        "scene_tags": ["general", "vocab", "exam", "outline"],
        "notes": "完全离线免费。Docker 内连宿主机 Ollama 可填 http://host.docker.internal:11434，或填局域网 IP。",
    },
]


def extract_json_block(raw_text: str) -> Any:
    """从大模型返回的文本中稳健提取 JSON 对象或数组。"""
    cleaned = raw_text.strip()
    fence_match = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", cleaned, re.IGNORECASE)
    if fence_match:
        cleaned = fence_match.group(1).strip()

    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        pass

    # 尝试定位最外层 { ... } 或 [ ... ]
    first_brace = cleaned.find("{")
    first_bracket = cleaned.find("[")
    candidates = [i for i in (first_brace, first_bracket) if i != -1]
    if not candidates:
        raise ValueError(f"模型未返回有效的 JSON 格式内容：{raw_text[:200]}")

    start = min(candidates)
    open_ch = cleaned[start]
    close_ch = "}" if open_ch == "{" else "]"
    end = cleaned.rfind(close_ch)
    if end <= start:
        raise ValueError(f"无法匹配完整的 JSON 结构：{raw_text[:200]}")
    return json.loads(cleaned[start : end + 1])


def _normalize_base_url(url: str) -> str:
    return url.strip().rstrip("/")


async def call_raw_llm(
    *,
    provider_type: str,
    base_url: str,
    api_key: str,
    model_name: str,
    messages: list[dict[str, str]],
    temperature: float = 0.3,
    timeout_sec: float = 90.0,
    images: Optional[list[tuple[str, bytes]]] = None,
) -> str:
    """统一执行 OpenAI 兼容 / Gemini 原生 / Ollama 接口调用（可选附带多模态图像字节）。"""
    norm_url = _normalize_base_url(base_url)
    clean_model = re.split(r"[（(]", model_name)[0].strip()

    async with httpx.AsyncClient(timeout=timeout_sec) as client:
        if provider_type == "openai_compat":
            endpoint = f"{norm_url}/chat/completions"
            headers = {"Content-Type": "application/json"}
            if api_key:
                headers["Authorization"] = f"Bearer {api_key}"
            oa_messages: list[dict[str, Any]] = [dict(m) for m in messages]
            if images and oa_messages:
                last_msg = oa_messages[-1]
                parts: list[dict[str, Any]] = [{"type": "text", "text": str(last_msg.get("content", ""))}]
                for mime, raw_img in images:
                    b64 = base64.b64encode(raw_img).decode("ascii")
                    parts.append({"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}})
                oa_messages[-1] = {"role": last_msg["role"], "content": parts}
            payload = {
                "model": clean_model,
                "messages": oa_messages,
                "temperature": temperature,
            }
            resp = await client.post(endpoint, headers=headers, json=payload)
            if resp.status_code >= 400:
                raise RuntimeError(f"AI 接口返回 HTTP {resp.status_code}: {resp.text[:400]}")
            data = resp.json()
            return str(data["choices"][0]["message"]["content"]).strip()

        if provider_type == "ollama":
            endpoint = f"{norm_url}/api/chat"
            ol_messages: list[dict[str, Any]] = [dict(m) for m in messages]
            if images and ol_messages:
                ol_messages[-1]["images"] = [base64.b64encode(raw_img).decode("ascii") for _, raw_img in images]
            payload = {
                "model": clean_model,
                "messages": ol_messages,
                "stream": False,
                "options": {"temperature": temperature},
            }
            resp = await client.post(endpoint, json=payload)
            if resp.status_code >= 400:
                raise RuntimeError(f"Ollama 返回 HTTP {resp.status_code}: {resp.text[:400]}")
            data = resp.json()
            return str(data["message"]["content"]).strip()

        if provider_type == "gemini":
            endpoint = f"{norm_url}/models/{clean_model}:generateContent"
            system_parts = [m["content"] for m in messages if m["role"] == "system"]
            contents: list[dict[str, Any]] = []
            for m in messages:
                if m["role"] == "system":
                    continue
                role = "model" if m["role"] == "assistant" else "user"
                contents.append({"role": role, "parts": [{"text": m["content"]}]})
            if images and contents:
                for mime, raw_img in images:
                    b64 = base64.b64encode(raw_img).decode("ascii")
                    contents[-1]["parts"].append({"inlineData": {"mimeType": mime, "data": b64}})

            payload: dict[str, Any] = {
                "contents": contents,
                "generationConfig": {"temperature": temperature},
            }
            if system_parts:
                payload["systemInstruction"] = {
                    "parts": [{"text": "\n\n".join(system_parts)}]
                }
            headers = {"Content-Type": "application/json"}
            if api_key:
                headers["x-goog-api-key"] = api_key
            resp = await client.post(endpoint, headers=headers, json=payload)
            if resp.status_code >= 400:
                raise RuntimeError(f"Gemini 返回 HTTP {resp.status_code}: {resp.text[:400]}")
            data = resp.json()
            candidates = data.get("candidates", [])
            if not candidates:
                raise RuntimeError(f"Gemini 未返回候选内容: {str(data)[:300]}")
            parts = candidates[0].get("content", {}).get("parts", [])
            return "".join(str(p.get("text", "")) for p in parts).strip()

        raise ValueError(f"不支持的 AI 协议类型: {provider_type}")


def pick_provider(scene: str = "general", provider_id: Optional[int] = None) -> dict[str, Any]:
    """根据任务场景或指定 ID 挑选最合适的已配置模型。"""
    with get_db() as conn:
        if provider_id is not None:
            row = conn.execute(
                "SELECT * FROM ai_providers WHERE id = ?", (provider_id,)
            ).fetchone()
            if not row:
                raise RuntimeError("指定的 AI 模型配置不存在")
            return dict(row)

        rows = conn.execute(
            "SELECT * FROM ai_providers ORDER BY is_default DESC, COALESCE(last_test_ok, 1) DESC, id ASC"
        ).fetchall()

    if not rows:
        raise RuntimeError("尚未配置任何 AI 模型，请先前往「设置与媒体中心」添加免费云端 API 或 Ollama")

    candidates = [dict(r) for r in rows]
    for item in candidates:
        try:
            tags = json.loads(item.get("scene_tags") or "[]")
        except json.JSONDecodeError:
            tags = []
        if scene in tags and item.get("last_test_ok") != 0:
            return item

    for item in candidates:
        if item.get("is_default") == 1:
            return item
    return candidates[0]


def format_llm_error(exc: Exception) -> str:
    """将 httpx 超时或空错误文本转换为可读的中文错误说明。"""
    detail = str(exc).strip()
    if detail:
        return detail[:240]
    name = type(exc).__name__
    if "Timeout" in name:
        return f"{name}: 请求超时（当前模型可能高负载或网络较慢，可稍后重试或切换 gemini-3.5-flash-lite / 国内直连模型）"
    return f"{name}: 网络连接异常"


async def chat_with_router(
    messages: list[dict[str, str]],
    *,
    scene: str = "general",
    provider_id: Optional[int] = None,
    temperature: float = 0.3,
    images: Optional[list[tuple[str, bytes]]] = None,
    timeout_sec: float = 90.0,
) -> tuple[str, str]:
    """按场景路由模型并在多模型配置时自动兜底重试，返回 (回答正文, 使用的模型名称)。"""
    primary = pick_provider(scene=scene, provider_id=provider_id)
    if provider_id is not None:
        candidates = [primary]
    else:
        with get_db() as conn:
            all_rows = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM ai_providers ORDER BY is_default DESC, COALESCE(last_test_ok, 1) DESC, id ASC"
                ).fetchall()
            ]
        candidates = [primary] + [r for r in all_rows if r["id"] != primary["id"]]

    last_exc: Optional[Exception] = None
    for provider in candidates:
        api_key = decrypt_secret(provider.get("api_key_enc", ""))
        try:
            reply = await call_raw_llm(
                provider_type=provider["provider_type"],
                base_url=provider["base_url"],
                api_key=api_key,
                model_name=provider["model_name"],
                messages=messages,
                temperature=temperature,
                timeout_sec=timeout_sec,
                images=images,
            )
            return reply, f"{provider['name']} ({provider['model_name']})"
        except Exception as exc:
            last_exc = exc
            continue

    assert last_exc is not None
    raise RuntimeError(format_llm_error(last_exc)) from last_exc


async def ai_ocr_pdf_pages(title: str, page_images: list[tuple[int, bytes]]) -> tuple[str, str]:
    """利用已配置的多模态视觉模型（如 Gemini）按页精准识别扫描版 PDF 为结构化 Markdown。"""
    page_nums = ", ".join(str(pno) for pno, _ in page_images)
    messages = [
        {
            "role": "system",
            "content": (
                "你是精准的学术文档 OCR 排版助手。请逐页准确转录上传图片中的全部文字、标题层级、表格与数学公式（LaTeX）。"
                "每页开头使用 `## 第 N 页` 作为标题，页间用 `---` 分隔。严禁编造图片中不存在的内容，只输出整理好的 Markdown 正文。"
            ),
        },
        {
            "role": "user",
            "content": f"文档标题：{title}\n本次上传页码依次为：第 {page_nums} 页。请逐页提取清晰文本。",
        },
    ]
    imgs = [("image/png", raw) for _, raw in page_images]
    return await chat_with_router(messages, scene="outline", temperature=0.1, images=imgs, timeout_sec=120.0)


async def ai_outline_material(title: str, text: str) -> list[dict[str, Any]]:
    """从学习资料抽取多级知识大纲，供一键导入知识树。"""
    excerpt = text[:12000]
    messages = [
        {
            "role": "system",
            "content": (
                "你是资深知识体系整理专家。请将用户提供的学习资料提炼为结构化知识大纲，"
                "严格输出 JSON 数组，每项格式为："
                '{"title": "一级节点名称", "summary": "核心要点一句话", "tags": ["标签"], '
                '"children": [{"title": "二级考点", "summary": "简要解释", "tags": []}]}。'
                "不要输出任何多余解释。"
            ),
        },
        {
            "role": "user",
            "content": f"资料标题：{title}\n\n资料正文节选：\n{excerpt}",
        },
    ]
    raw, _ = await chat_with_router(messages, scene="outline", temperature=0.2)
    parsed = extract_json_block(raw)
    if isinstance(parsed, dict) and "nodes" in parsed:
        parsed = parsed["nodes"]
    if not isinstance(parsed, list):
        raise ValueError("AI 未返回结构化知识节点列表")
    return parsed


async def ai_generate_questions(
    *,
    source_text: str,
    subject: str,
    q_types: list[str],
    count: int = 5,
    include_group: bool = False,
    available_nodes: Optional[list[dict[str, Any]]] = None,
) -> dict[str, Any]:
    """根据资料或知识点文本智能生成多题型或材料分屏题组，并自动绑定对应知识节点 ID。"""
    excerpt = source_text[:10000]
    q_types_str = ", ".join(q_types)
    group_hint = (
        "若 include_group 为 true，请尽量生成 1 个包含长阅读/案例材料的 group_material 和挂在其下的多道小题；"
        if include_group
        else ""
    )
    node_hint = ""
    node_context = ""
    if available_nodes:
        node_lines = "\n".join(f"- id={n['id']}: {n['title']}" for n in available_nodes[:25])
        node_hint = '每题请从提供的知识节点清单中挑选最匹配的一个，写入整数 "node_id"（不匹配可填 null）；'
        node_context = f"\n\n可选知识节点清单（请为每道题匹配最相关的 node_id）：\n{node_lines}"

    messages = [
        {
            "role": "system",
            "content": (
                "你是严谨的考研及职业资格考试命题专家。请根据给定材料生成高质量考题。"
                f"{group_hint}{node_hint}"
                "严格输出 JSON 对象，结构如下：\n"
                '{"group_title": "材料题标题(无材料可为空字符串)", "material_text": "长材料正文(无则空)", '
                '"questions": [{"q_type": "single|multiple|indefinite|judge|fill|essay", '
                '"stem": "题干(支持Markdown与LaTeX)", '
                '"options": [{"key": "A", "text": "选项内容"}], '
                '"answer": ["A"], '
                '"analysis": "详细解析与易错辨析", '
                '"rubric": ["采分点1(主观题必填)", "采分点2"], '
                '"node_id": null, '
                '"difficulty": 2}]}\n'
                "说明：判断题 options 给 A正确 / B错误，answer 给 [\"A\"] 或 [\"B\"]；"
                "填空题和简答论述题 options 为 []，answer 给 [\"标准参考答案\"]。只输出 JSON。"
            ),
        },
        {
            "role": "user",
            "content": (
                f"学科专题：{subject}\n要求题型：{q_types_str}\n题目数量：{count}\n"
                f"是否材料题组：{include_group}{node_context}\n\n参考知识材料：\n{excerpt}"
            ),
        },
    ]
    raw, model_used = await chat_with_router(messages, scene="exam", temperature=0.35)
    parsed = extract_json_block(raw)
    if isinstance(parsed, list):
        parsed = {"group_title": "", "material_text": "", "questions": parsed}
    if not isinstance(parsed, dict) or "questions" not in parsed:
        raise ValueError("AI 出题返回格式不符合预期")
    parsed["model_used"] = model_used
    return parsed


async def ai_parse_raw_exam_text(raw_text: str, subject: str) -> list[dict[str, Any]]:
    """使用 AI 从凌乱的文本/PDF/Word 试卷片段中结构化提取题目。"""
    excerpt = raw_text[:12000]
    messages = [
        {
            "role": "system",
            "content": (
                "请从杂乱的真题试卷文本中逐题提取结构化题目，严格输出 JSON 数组。"
                '每题格式：{"q_type": "single|multiple|indefinite|judge|fill|essay", '
                '"stem": "题干", "options": [{"key": "A", "text": "..."}], '
                '"answer": ["A"], "analysis": "原解析或补充解析", "rubric": [], "difficulty": 2}。'
                "若原文未附答案，请结合学识给出参考答案并在 analysis 注明。只输出 JSON 数组。"
            ),
        },
        {"role": "user", "content": f"所属专题：{subject}\n\n待提取文本：\n{excerpt}"},
    ]
    raw, _ = await chat_with_router(messages, scene="exam", temperature=0.1)
    parsed = extract_json_block(raw)
    if isinstance(parsed, dict) and "questions" in parsed:
        parsed = parsed["questions"]
    if not isinstance(parsed, list):
        raise ValueError("AI 未返回有效的题目数组")
    return parsed


async def ai_grade_essay(
    *,
    stem: str,
    standard_answer: str,
    rubric: list[str],
    user_answer: str,
    max_score: float = 10.0,
) -> dict[str, Any]:
    """按采分点批改简答、论述、翻译或写作题。"""
    rubric_text = "\n".join(f"- {r}" for r in rubric) if rubric else "未单列采分点，请对照标准答案提炼核心得分点"
    messages = [
        {
            "role": "system",
            "content": (
                "你是严格且善导的阅卷老师（适配考研政治/英语/专业课/法考主观题评分）。"
                f"本题满分 {max_score} 分。请逐点核对考生作答并返回 JSON："
                '{"score": 7.5, "hit_points": ["已答出点1"], "missing_points": ["遗漏得分点2"], '
                '"feedback": "详细评价与高分改写建议"}。只输出 JSON。'
            ),
        },
        {
            "role": "user",
            "content": (
                f"【题目】\n{stem}\n\n【参考答案】\n{standard_answer}\n\n"
                f"【评分采分点】\n{rubric_text}\n\n【考生作答】\n{user_answer}"
            ),
        },
    ]
    raw, model_used = await chat_with_router(messages, scene="exam", temperature=0.2)
    parsed = extract_json_block(raw)
    score = float(parsed.get("score", 0.0))
    score = max(0.0, min(max_score, score))
    return {
        "score": round(score, 1),
        "hit_points": parsed.get("hit_points", []),
        "missing_points": parsed.get("missing_points", []),
        "feedback": str(parsed.get("feedback", "")),
        "model_used": model_used,
    }


async def ai_vocab_practice_generate(words: list[dict[str, str]]) -> dict[str, Any]:
    """围绕当日所学或薄弱英语单词生成语境应用练习（微阅读 + 造句要求）。"""
    word_lines = "\n".join(f"- {w['word']}: {w.get('meaning', '')}" for w in words[:12])
    messages = [
        {
            "role": "system",
            "content": (
                "你是考研英语与学术写作导师。请利用给定的目标单词列表，设计一份「今日单词实战应用」任务，"
                "包含：1) 一段约 120 词、自然嵌入上述词汇的考研难度英文微阅读（并附中文对照翻译）；"
                "2) 要求学生用其中 3~5 个核心词完成 1~2 句英文造句或汉译英挑战。"
                '严格返回 JSON：{"passage_en": "...", "passage_zh": "...", '
                '"target_words": ["word1", "word2"], "challenge_prompt": "请用 ... 写一句话或翻译：..."}。'
            ),
        },
        {"role": "user", "content": f"今日核心词汇：\n{word_lines}"},
    ]
    raw, model_used = await chat_with_router(messages, scene="vocab", temperature=0.45)
    parsed = extract_json_block(raw)
    parsed["model_used"] = model_used
    return parsed


async def ai_vocab_practice_grade(
    target_words: list[str], prompt_text: str, user_answer: str
) -> dict[str, Any]:
    """批改用户的英语单词造句/应用作答。"""
    messages = [
        {
            "role": "system",
            "content": (
                "你是英语应用批改老师。请检查学生是否在语境中准确使用了目标单词（词性、搭配、时态、语义）。"
                '返回 JSON：{"score": 85, "used_correctly": ["word1"], "grammar_issues": ["问题说明"], '
                '"better_version": "地道润色表达", "feedback": "鼓励与改进点评"}。'
            ),
        },
        {
            "role": "user",
            "content": (
                f"目标单词：{', '.join(target_words)}\n题目要求：{prompt_text}\n学生作答：{user_answer}"
            ),
        },
    ]
    raw, model_used = await chat_with_router(messages, scene="vocab", temperature=0.25)
    parsed = extract_json_block(raw)
    parsed["score"] = max(0, min(100, int(parsed.get("score", 60))))
    parsed["model_used"] = model_used
    return parsed


async def ai_generate_daily_review(snapshot: dict[str, Any]) -> dict[str, Any]:
    """根据今日学习进度、专注时长、错题与薄弱知识点生成每日 AI 督导简报。"""
    messages = [
        {
            "role": "system",
            "content": (
                "你是温柔但笃定、注重实效的个人学习督导教练。请基于用户的今日真实学习数据，"
                "给出客观鼓励、直指薄弱环节的督促建议与明日可执行计划。"
                "严格返回 JSON："
                '{"headline": "一句话今日定调", "completion_comment": "今日达成点评", '
                '"weak_advice": ["针对薄弱点或未完成项的具体建议1", "建议2"], '
                '"tomorrow_steps": ["明日第1步（含预计耗时）", "明日第2步", "明日第3步"]}'
            ),
        },
        {
            "role": "user",
            "content": f"今日学习真实数据快照：\n{json.dumps(snapshot, ensure_ascii=False)}",
        },
    ]
    raw, model_used = await chat_with_router(messages, scene="general", temperature=0.35)
    parsed = extract_json_block(raw)
    if not isinstance(parsed, dict):
        raise ValueError("AI 未返回有效的督导简报结构")
    parsed["model_used"] = model_used
    return parsed
