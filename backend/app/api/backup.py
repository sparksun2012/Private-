from __future__ import annotations

import shutil
import tempfile
from datetime import datetime
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, Query
from fastapi.responses import FileResponse

from app.core.config import get_settings
from app.core.security import require_auth
from app.services.backup_service import create_backup_zip, dir_size_bytes

router = APIRouter(prefix="/api/backup", tags=["backup"], dependencies=[Depends(require_auth)])


@router.get("/info")
def get_backup_info() -> dict:
    """返回各数据目录当前磁盘占用，供下载全量备份前参考。"""
    settings = get_settings()
    db_size = settings.db_path.stat().st_size if settings.db_path.exists() else 0
    materials_size = dir_size_bytes(settings.materials_dir)
    music_size = dir_size_bytes(settings.music_dir)
    return {
        "db_bytes": db_size,
        "materials_bytes": materials_size,
        "music_bytes": music_size,
        "total_core_bytes": db_size + materials_size,
    }


@router.get("/export")
def export_backup_archive(
    background_tasks: BackgroundTasks,
    include_music: bool = Query(default=False),
):
    """生成 SQLite 一致性热备份与资料全量压缩包并提供下载。"""
    settings = get_settings()
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    tmp_dir = Path(tempfile.mkdtemp(prefix="jixiu_export_"))
    zip_name = f"霁岫工作台备份_{stamp}.zip"
    zip_path = tmp_dir / "backup.zip"

    create_backup_zip(settings.data_dir, zip_path, include_music=include_music)
    background_tasks.add_task(shutil.rmtree, tmp_dir, True)

    encoded = quote(zip_name, safe="")
    return FileResponse(
        path=zip_path,
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="jixiu-backup-{stamp}.zip"; filename*=UTF-8\'\'{encoded}'
        },
    )
