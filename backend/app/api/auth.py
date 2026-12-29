from __future__ import annotations

from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

from app.core.database import get_db, utc_now_iso
from app.core.security import (
    create_access_token,
    decode_access_token,
    hash_password,
    require_auth,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])
_opt_bearer = HTTPBearer(auto_error=False)


class SetupRequest(BaseModel):
    password: str = Field(..., min_length=6, max_length=128)


class LoginRequest(BaseModel):
    password: str = Field(..., min_length=1, max_length=128)


class ChangePasswordRequest(BaseModel):
    old_password: str = Field(..., min_length=1)
    new_password: str = Field(..., min_length=6, max_length=128)


@router.get("/status")
def auth_status(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_opt_bearer),
) -> dict:
    """检查系统是否已初始化登录口令及当前 Token 是否有效。"""
    with get_db() as conn:
        row = conn.execute(
            "SELECT value FROM app_settings WHERE key = 'password_hash'"
        ).fetchone()
    initialized = bool(row and row["value"])

    authenticated = False
    if credentials and credentials.credentials:
        try:
            decode_access_token(credentials.credentials)
            authenticated = True
        except HTTPException:
            authenticated = False

    return {"initialized": initialized, "authenticated": authenticated}


@router.post("/setup")
def setup_password(body: SetupRequest) -> dict:
    """首次访问设置单用户登录口令，并直接签发 JWT。"""
    with get_db() as conn:
        existing = conn.execute(
            "SELECT value FROM app_settings WHERE key = 'password_hash'"
        ).fetchone()
        if existing and existing["value"]:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="系统已完成初始化口令设置，请直接登录",
            )
        conn.execute(
            "INSERT OR REPLACE INTO app_settings(key, value, updated_at) VALUES (?, ?, ?)",
            ("password_hash", hash_password(body.password), utc_now_iso()),
        )
    token = create_access_token()
    return {"access_token": token, "token_type": "bearer"}


@router.post("/login")
def login(body: LoginRequest) -> dict:
    """校验个人口令并签发访问令牌。"""
    with get_db() as conn:
        row = conn.execute(
            "SELECT value FROM app_settings WHERE key = 'password_hash'"
        ).fetchone()
    if not row or not row["value"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="系统尚未设置初始密码，请先完成初始化",
        )
    if not verify_password(body.password, row["value"]):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="密码不正确",
        )
    return {"access_token": create_access_token(), "token_type": "bearer"}


@router.post("/change-password")
def change_password(
    body: ChangePasswordRequest,
    _user: str = Depends(require_auth),
) -> dict:
    """修改单用户登录口令。"""
    with get_db() as conn:
        row = conn.execute(
            "SELECT value FROM app_settings WHERE key = 'password_hash'"
        ).fetchone()
        if not row or not verify_password(body.old_password, row["value"]):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="原密码不正确",
            )
        conn.execute(
            "UPDATE app_settings SET value = ?, updated_at = ? WHERE key = 'password_hash'",
            (hash_password(body.new_password), utc_now_iso()),
        )
    return {"ok": True, "message": "密码修改成功"}
