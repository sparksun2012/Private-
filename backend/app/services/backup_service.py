from __future__ import annotations

import shutil
import sqlite3
import tempfile
import zipfile
from pathlib import Path


def dir_size_bytes(path: Path) -> int:
    """统计目录实际占用字节数。"""
    if not path.exists():
        return 0
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file())


def create_backup_zip(
    data_dir: Path,
    target_zip: Path,
    *,
    include_music: bool = False,
) -> dict:
    """
    执行 SQLite WAL 安全在线热备份并打包全量工作台数据。
    注意：包含 .jwt_secret 以保证迁移至新设备/NAS 后可无损解密已存储的 AI API Key。
    """
    data_dir = data_dir.resolve()
    target_zip.parent.mkdir(parents=True, exist_ok=True)
    db_path = data_dir / "jixiu.db"

    file_count = 0
    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_path = Path(tmp_dir)
        snapshot_db = tmp_path / "jixiu.db"

        if db_path.exists():
            src_conn = sqlite3.connect(str(db_path), timeout=10.0)
            dst_conn = sqlite3.connect(str(snapshot_db))
            try:
                src_conn.backup(dst_conn)
            finally:
                dst_conn.close()
                src_conn.close()

        with zipfile.ZipFile(target_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            if snapshot_db.exists():
                zf.write(snapshot_db, arcname="jixiu.db")
                file_count += 1

            secret_file = data_dir / ".jwt_secret"
            if secret_file.exists() and secret_file.is_file():
                zf.write(secret_file, arcname=".jwt_secret")
                file_count += 1

            subfolders = ["materials", "exports"]
            if include_music:
                subfolders.append("music")

            for folder_name in subfolders:
                folder = data_dir / folder_name
                if not folder.exists():
                    continue
                for item in sorted(folder.rglob("*")):
                    if item.is_file():
                        arc = item.relative_to(data_dir).as_posix()
                        zf.write(item, arcname=arc)
                        file_count += 1

    return {
        "file_count": file_count,
        "size_bytes": target_zip.stat().st_size if target_zip.exists() else 0,
        "included_music": include_music,
    }


def prune_old_backups(backup_dir: Path, keep_last: int = 7, prefix: str = "jixiu_backup_") -> int:
    """按时间倒序保留最近 N 份自动备份，清理超期旧包。"""
    if not backup_dir.exists() or keep_last < 1:
        return 0
    files = sorted(
        (p for p in backup_dir.glob(f"{prefix}*.zip") if p.is_file()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    removed = 0
    for old in files[keep_last:]:
        try:
            old.unlink()
            removed += 1
        except OSError:
            pass
    return removed
