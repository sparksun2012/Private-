from __future__ import annotations

import mimetypes
import uuid
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from app.core.config import get_settings
from app.core.database import get_db, utc_now_iso
from app.core.security import require_auth

router = APIRouter(prefix="/api/music", tags=["music"], dependencies=[Depends(require_auth)])

ALLOWED_AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aac", ".webm"}


class PlaylistCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    description: str = ""
    is_focus_default: bool = False
    is_rest_default: bool = False


class PlaylistRoleUpdate(BaseModel):
    role: str = Field(..., pattern="^(focus|rest)$")


class StreamTrackCreate(BaseModel):
    playlist_id: int
    title: str = Field(..., min_length=1, max_length=120)
    artist: str = ""
    stream_url: str = Field(..., min_length=5, max_length=1000)


@router.get("/playlists")
def list_playlists() -> dict:
    with get_db() as conn:
        pls = conn.execute(
            "SELECT * FROM playlists ORDER BY is_focus_default DESC, is_rest_default DESC, id ASC"
        ).fetchall()
        tracks = conn.execute("SELECT * FROM tracks ORDER BY sort_order ASC, id ASC").fetchall()
    by_pl: dict[int, list[dict]] = {}
    for t in tracks:
        d = dict(t)
        by_pl.setdefault(d["playlist_id"], []).append(d)
    items = []
    for p in pls:
        pd = dict(p)
        pd["is_focus_default"] = bool(pd.get("is_focus_default", 0))
        pd["is_rest_default"] = bool(pd["is_rest_default"])
        pd["tracks"] = by_pl.get(pd["id"], [])
        items.append(pd)
    return {"items": items}


@router.post("/playlists")
def create_playlist(body: PlaylistCreate) -> dict:
    now = utc_now_iso()
    with get_db() as conn:
        if body.is_focus_default:
            conn.execute("UPDATE playlists SET is_focus_default = 0")
        if body.is_rest_default:
            conn.execute("UPDATE playlists SET is_rest_default = 0")
        cur = conn.execute(
            "INSERT INTO playlists(name, description, is_focus_default, is_rest_default, created_at) VALUES (?, ?, ?, ?, ?)",
            (
                body.name.strip(),
                body.description,
                1 if body.is_focus_default else 0,
                1 if body.is_rest_default else 0,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM playlists WHERE id = ?", (cur.lastrowid,)).fetchone()
    d = dict(row)
    d["is_focus_default"] = bool(d.get("is_focus_default", 0))
    d["is_rest_default"] = bool(d["is_rest_default"])
    d["tracks"] = []
    return {"item": d}


@router.put("/playlists/{playlist_id}/role")
def set_playlist_role(playlist_id: int, body: PlaylistRoleUpdate) -> dict:
    """将指定歌单设为专注默认或休息默认歌单。"""
    col = "is_focus_default" if body.role == "focus" else "is_rest_default"
    with get_db() as conn:
        exists = conn.execute("SELECT id FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="歌单不存在")
        conn.execute(f"UPDATE playlists SET {col} = 0")
        conn.execute(f"UPDATE playlists SET {col} = 1 WHERE id = ?", (playlist_id,))
    return {"ok": True, "playlist_id": playlist_id, "role": body.role}


@router.delete("/playlists/{playlist_id}")
def delete_playlist(playlist_id: int) -> dict:
    settings = get_settings()
    with get_db() as conn:
        local_tracks = conn.execute(
            "SELECT file_path FROM tracks WHERE playlist_id = ? AND source_type = 'local'",
            (playlist_id,),
        ).fetchall()
        res = conn.execute("DELETE FROM playlists WHERE id = ?", (playlist_id,))
        if res.rowcount == 0:
            raise HTTPException(status_code=404, detail="歌单不存在")
    for t in local_tracks:
        if t["file_path"]:
            p = (settings.music_dir / t["file_path"]).resolve()
            if p.exists() and settings.music_dir.resolve() in p.parents:
                p.unlink(missing_ok=True)
    return {"ok": True}


@router.post("/tracks/upload")
async def upload_audio_track(
    playlist_id: int = Form(...),
    title: str = Form(default=""),
    artist: str = Form(default="本地上传"),
    file: UploadFile = File(...),
) -> dict:
    settings = get_settings()
    fname = file.filename or "audio.mp3"
    ext = Path(fname).suffix.lower()
    if ext not in ALLOWED_AUDIO_EXTS:
        raise HTTPException(status_code=400, detail=f"不支持的音频格式：{ext}")

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="音频文件不能为空")

    with get_db() as conn:
        pl = conn.execute("SELECT id FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if not pl:
            raise HTTPException(status_code=404, detail="歌单不存在")

    save_name = f"{uuid.uuid4().hex}{ext}"
    (settings.music_dir / save_name).write_bytes(raw)
    final_title = title.strip() or Path(fname).stem

    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO tracks
            (playlist_id, title, artist, source_type, file_path, stream_url, duration_sec, sort_order, created_at)
            VALUES (?, ?, ?, 'local', ?, '', 0, 100, ?)
            """,
            (playlist_id, final_title, artist.strip(), save_name, utc_now_iso()),
        )
        row = conn.execute("SELECT * FROM tracks WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {"item": dict(row)}


@router.post("/tracks/stream")
def add_stream_track(body: StreamTrackCreate) -> dict:
    """添加合法在线音频流或公开播客直链 URL 到自建歌单。"""
    url = body.stream_url.strip()
    if not (url.startswith("https://") or url.startswith("http://")):
        raise HTTPException(status_code=400, detail="音频流链接必须以 http:// 或 https:// 开头")

    with get_db() as conn:
        pl = conn.execute("SELECT id FROM playlists WHERE id = ?", (body.playlist_id,)).fetchone()
        if not pl:
            raise HTTPException(status_code=404, detail="歌单不存在")
        cur = conn.execute(
            """
            INSERT INTO tracks
            (playlist_id, title, artist, source_type, file_path, stream_url, duration_sec, sort_order, created_at)
            VALUES (?, ?, ?, 'stream_url', '', ?, 0, 100, ?)
            """,
            (body.playlist_id, body.title.strip(), body.artist.strip() or "在线流", url, utc_now_iso()),
        )
        row = conn.execute("SELECT * FROM tracks WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {"item": dict(row)}


@router.post("/scan-local")
def scan_local_music(playlist_id: Optional[int] = None) -> dict:
    """扫描挂载或放置于 data/music 目录下的音频文件并自动加入歌单（跳过已收录）。"""
    settings = get_settings()
    music_dir = settings.music_dir
    if not music_dir.exists():
        return {"scanned_count": 0, "added_count": 0}

    now = utc_now_iso()
    scanned = 0
    added = 0

    with get_db() as conn:
        target_pl_id = playlist_id
        if target_pl_id is None:
            def_pl = conn.execute(
                "SELECT id FROM playlists ORDER BY is_rest_default DESC, id ASC LIMIT 1"
            ).fetchone()
            if not def_pl:
                raise HTTPException(status_code=400, detail="请先创建一个歌单")
            target_pl_id = def_pl["id"]

        existing_paths = {
            r["file_path"]
            for r in conn.execute(
                "SELECT file_path FROM tracks WHERE source_type = 'local' AND file_path != ''"
            ).fetchall()
        }

        for fpath in sorted(music_dir.rglob("*")):
            if not fpath.is_file() or fpath.suffix.lower() not in ALLOWED_AUDIO_EXTS:
                continue
            rel = fpath.relative_to(music_dir).as_posix()
            scanned += 1
            if rel in existing_paths:
                continue
            conn.execute(
                """
                INSERT INTO tracks
                (playlist_id, title, artist, source_type, file_path, stream_url, duration_sec, sort_order, created_at)
                VALUES (?, ?, 'NAS/本地音乐', 'local', ?, 'scanned://local', 0, 100, ?)
                """,
                (target_pl_id, fpath.stem, rel, now),
            )
            added += 1

    return {"scanned_count": scanned, "added_count": added}


@router.delete("/tracks/{track_id}")
def delete_track(track_id: int) -> dict:
    settings = get_settings()
    with get_db() as conn:
        row = conn.execute(
            "SELECT source_type, file_path, stream_url FROM tracks WHERE id = ?", (track_id,)
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="曲目不存在")
        conn.execute("DELETE FROM tracks WHERE id = ?", (track_id,))
    # 仅清理网页手动上传的音频文件，保护扫描挂载的 NAS 原音频文件
    if row["source_type"] == "local" and row["file_path"] and row["stream_url"] != "scanned://local":
        target = (settings.music_dir / row["file_path"]).resolve()
        if target.exists() and settings.music_dir.resolve() in target.parents:
            target.unlink(missing_ok=True)
    return {"ok": True}


@router.get("/tracks/{track_id}/stream")
def stream_local_track(track_id: int, request: Request):
    """支持 HTTP Range 字节范围拖动的本地音频流接口。"""
    settings = get_settings()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if not row or row["source_type"] != "local" or not row["file_path"]:
        raise HTTPException(status_code=404, detail="本地音频曲目不存在")

    target = (settings.music_dir / row["file_path"]).resolve()
    if settings.music_dir.resolve() not in target.parents or not target.exists():
        raise HTTPException(status_code=404, detail="音频文件缺失")

    file_size = target.stat().st_size
    mime_type, _ = mimetypes.guess_type(str(target))
    media_type = mime_type or "audio/mpeg"

    range_header: Optional[str] = request.headers.get("range")
    if not range_header or not range_header.startswith("bytes="):
        return FileResponse(path=target, media_type=media_type, headers={"Accept-Ranges": "bytes"})

    byte_range = range_header.replace("bytes=", "").split("-", 1)
    start = int(byte_range[0]) if byte_range[0] else 0
    end = int(byte_range[1]) if len(byte_range) > 1 and byte_range[1] else file_size - 1
    end = min(end, file_size - 1)
    if start > end or start >= file_size:
        raise HTTPException(status_code=416, detail="请求的字节范围越界")

    chunk_size = end - start + 1

    def file_iterator():
        with open(target, "rb") as f:
            f.seek(start)
            remaining = chunk_size
            while remaining > 0:
                buf = f.read(min(65536, remaining))
                if not buf:
                    break
                remaining -= len(buf)
                yield buf

    headers = {
        "Content-Range": f"bytes {start}-{end}/{file_size}",
        "Accept-Ranges": "bytes",
        "Content-Length": str(chunk_size),
    }
    return StreamingResponse(file_iterator(), status_code=206, media_type=media_type, headers=headers)
