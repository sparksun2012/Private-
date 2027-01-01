from __future__ import annotations

import json
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.core.database import get_db, utc_now_iso
from app.core.security import decrypt_secret, encrypt_secret, mask_secret, require_auth
from app.services.ai_router import (
    FREE_PROVIDER_PRESETS,
    call_raw_llm,
    chat_with_router,
    format_llm_error,
)

router = APIRouter(prefix="/api/ai", tags=["ai"], dependencies=[Depends(require_auth)])


class ProviderCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    provider_type: str = Field(..., pattern="^(openai_compat|gemini|ollama)$")
    base_url: str = Field(..., min_length=1)
    api_key: str = ""
    model_name: str = Field(..., min_length=1)
    scene_tags: list[str] = Field(default_factory=lambda: ["general"])
    is_default: bool = False


class ProviderUpdate(BaseModel):
    name: Optional[str] = None
    provider_type: Optional[str] = Field(default=None, pattern="^(openai_compat|gemini|ollama)$")
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    model_name: Optional[str] = None
    scene_tags: Optional[list[str]] = None
    is_default: Optional[bool] = None


class TutorMessage(BaseModel):
    role: str = Field(..., pattern="^(user|assistant)$")
    content: str = Field(..., min_length=1)


class TutorRequest(BaseModel):
    messages: list[TutorMessage]
    context_title: str = ""
    context_text: str = ""
    session_key: str = "global"
    provider_id: Optional[int] = None


def _serialize_provider(row: dict) -> dict:
    raw_key = decrypt_secret(row.get("api_key_enc") or "")
    try:
        tags = json.loads(row.get("scene_tags") or "[]")
    except json.JSONDecodeError:
        tags = ["general"]
    return {
        "id": row["id"],
        "name": row["name"],
        "provider_type": row["provider_type"],
        "base_url": row["base_url"],
        "api_key_masked": mask_secret(raw_key),
        "has_api_key": bool(raw_key),
        "model_name": row["model_name"],
        "scene_tags": tags,
        "is_default": bool(row["is_default"]),
        "last_test_ok": None if row["last_test_ok"] is None else bool(row["last_test_ok"]),
        "last_test_msg": row["last_test_msg"],
        "updated_at": row["updated_at"],
    }


@router.get("/presets")
def list_presets() -> dict:
    """获取内置免费云端 API 与本地 Ollama 预设模板（无预设密钥）。"""
    return {"presets": FREE_PROVIDER_PRESETS}


@router.get("/providers")
def list_providers() -> dict:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM ai_providers ORDER BY is_default DESC, id ASC"
        ).fetchall()
    return {"items": [_serialize_provider(dict(r)) for r in rows]}


@router.post("/providers")
def create_provider(body: ProviderCreate) -> dict:
    now = utc_now_iso()
    with get_db() as conn:
        if body.is_default:
            conn.execute("UPDATE ai_providers SET is_default = 0")
        cur = conn.execute(
            """
            INSERT INTO ai_providers
            (name, provider_type, base_url, api_key_enc, model_name, scene_tags, is_default, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                body.name.strip(),
                body.provider_type,
                body.base_url.strip(),
                encrypt_secret(body.api_key.strip()),
                body.model_name.strip(),
                json.dumps(body.scene_tags, ensure_ascii=False),
                1 if body.is_default else 0,
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM ai_providers WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {"item": _serialize_provider(dict(row))}


@router.put("/providers/{provider_id}")
def update_provider(provider_id: int, body: ProviderUpdate) -> dict:
    now = utc_now_iso()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM ai_providers WHERE id = ?", (provider_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="模型配置不存在")

        existing = dict(row)
        if body.is_default:
            conn.execute("UPDATE ai_providers SET is_default = 0")

        new_key_enc = existing["api_key_enc"]
        if body.api_key is not None and body.api_key.strip():
            new_key_enc = encrypt_secret(body.api_key.strip())

        new_tags = (
            json.dumps(body.scene_tags, ensure_ascii=False)
            if body.scene_tags is not None
            else existing["scene_tags"]
        )
        conn.execute(
            """
            UPDATE ai_providers SET
                name = ?, provider_type = ?, base_url = ?, api_key_enc = ?,
                model_name = ?, scene_tags = ?, is_default = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                body.name.strip() if body.name is not None else existing["name"],
                body.provider_type or existing["provider_type"],
                body.base_url.strip() if body.base_url is not None else existing["base_url"],
                new_key_enc,
                body.model_name.strip() if body.model_name is not None else existing["model_name"],
                new_tags,
                (1 if body.is_default else 0) if body.is_default is not None else existing["is_default"],
                now,
                provider_id,
            ),
        )
        updated = conn.execute("SELECT * FROM ai_providers WHERE id = ?", (provider_id,)).fetchone()
    return {"item": _serialize_provider(dict(updated))}


@router.delete("/providers/{provider_id}")
def delete_provider(provider_id: int) -> dict:
    with get_db() as conn:
        res = conn.execute("DELETE FROM ai_providers WHERE id = ?", (provider_id,))
        if res.rowcount == 0:
            raise HTTPException(status_code=404, detail="模型配置不存在")
    return {"ok": True}


@router.post("/providers/{provider_id}/test")
async def test_provider(provider_id: int) -> dict:
    """真实发送轻量请求检测云端 API 或本地 Ollama 是否畅通。"""
    with get_db() as conn:
        row = conn.execute("SELECT * FROM ai_providers WHERE id = ?", (provider_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="模型配置不存在")

    item = dict(row)
    api_key = decrypt_secret(item.get("api_key_enc") or "")
    ok = False
    msg = ""
    try:
        reply = await call_raw_llm(
            provider_type=item["provider_type"],
            base_url=item["base_url"],
            api_key=api_key,
            model_name=item["model_name"],
            messages=[{"role": "user", "content": "请仅回复两个字：连通"}],
            temperature=0.0,
            timeout_sec=25.0,
        )
        ok = True
        msg = f"连通成功，模型回复：{reply[:60]}"
    except Exception as exc:
        ok = False
        msg = format_llm_error(exc)

    with get_db() as conn:
        conn.execute(
            "UPDATE ai_providers SET last_test_ok = ?, last_test_msg = ?, updated_at = ? WHERE id = ?",
            (1 if ok else 0, msg, utc_now_iso(), provider_id),
        )
    return {"ok": ok, "message": msg}


@router.get("/tutor/history")
def get_tutor_history(session_key: str = "global", limit: int = 50) -> dict:
    """加载指定上下文会话的持久化 AI 助教历史消息。"""
    key = session_key.strip() or "global"
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT id, session_key, role, content, model_used, context_title, created_at
            FROM tutor_messages
            WHERE session_key = ?
            ORDER BY id DESC
            LIMIT ?
            """,
            (key, min(max(limit, 1), 200)),
        ).fetchall()
    return {"items": [dict(r) for r in reversed(rows)]}


@router.delete("/tutor/history")
def clear_tutor_history(session_key: str = "global") -> dict:
    key = session_key.strip() or "global"
    with get_db() as conn:
        conn.execute("DELETE FROM tutor_messages WHERE session_key = ?", (key,))
    return {"ok": True}


@router.post("/tutor")
async def ai_tutor_chat(body: TutorRequest) -> dict:
    """随身 AI 助教对话接口，自动携带当前学习资料、题目或单词上下文并持久化对话记录。"""
    system_prompt = (
        "你是「霁岫 E-Learning 工作台」的专属 AI 学习助教。请用简洁清晰的简体中文辅导用户，"
        "擅长苏格拉底式启发、考研英语/政治/专业课与法考逻辑拆解、以及结合 Obsidian 知识网络建立关联。"
    )
    if body.context_text.strip():
        ctx = body.context_text[:6000]
        system_prompt += f"\n\n【当前上下文：{body.context_title or '学习内容'}】\n{ctx}"

    msgs = [{"role": "system", "content": system_prompt}] + [
        {"role": m.role, "content": m.content} for m in body.messages
    ]
    try:
        reply, model_used = await chat_with_router(
            msgs, scene="general", provider_id=body.provider_id, temperature=0.4
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI 助教调用失败：{format_llm_error(exc)}") from exc

    # 持久化本轮最新提问与回复，刷新页面不丢失
    now = utc_now_iso()
    skey = body.session_key.strip() or "global"
    last_user = next((m.content for m in reversed(body.messages) if m.role == "user"), "")
    with get_db() as conn:
        if last_user:
            conn.execute(
                """
                INSERT INTO tutor_messages(session_key, role, content, model_used, context_title, created_at)
                VALUES (?, 'user', ?, '', ?, ?)
                """,
                (skey, last_user, body.context_title, now),
            )
        conn.execute(
            """
            INSERT INTO tutor_messages(session_key, role, content, model_used, context_title, created_at)
            VALUES (?, 'assistant', ?, ?, ?, ?)
            """,
            (skey, reply, model_used, body.context_title, now),
        )
    return {"reply": reply, "model_used": model_used}
