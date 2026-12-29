#!/usr/bin/env python3
"""
霁岫 E-Learning 工作台 — 跨平台一致性热备份脚本
用法示例：
  python deploy/backup_data.py --output-dir D:/Backups/Jixiu --keep 7
"""

from __future__ import annotations

import argparse
import sys
from datetime import datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services.backup_service import create_backup_zip, prune_old_backups


def main() -> int:
    parser = argparse.ArgumentParser(description="霁岫 E-Learning 工作台 SQLite 一致性热备份工具")
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=PROJECT_ROOT / "data",
        help="工作台 data 数据目录路径（默认：项目根目录/data）",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=PROJECT_ROOT / "backups",
        help="备份压缩包输出目录（建议设为另一块硬盘或网盘同步目录）",
    )
    parser.add_argument(
        "--keep",
        type=int,
        default=7,
        help="自动滚动保留最近 N 份备份（默认 7 份，设为 0 则不清理）",
    )
    parser.add_argument(
        "--include-music",
        action="store_true",
        help="是否将 data/music 中的本地音频文件一并打包",
    )
    args = parser.parse_args()

    if not args.data_dir.exists():
        print(f"[错误] 数据目录不存在：{args.data_dir}", file=sys.stderr)
        return 1

    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    target_zip = args.output_dir.resolve() / f"jixiu_backup_{stamp}.zip"

    result = create_backup_zip(
        args.data_dir,
        target_zip,
        include_music=args.include_music,
    )
    removed = prune_old_backups(args.output_dir.resolve(), keep_last=args.keep) if args.keep > 0 else 0

    size_mb = result["size_bytes"] / (1024 * 1024)
    print(
        f"[备份成功] {target_zip} | 包含文件 {result['file_count']} 个 | 体积 {size_mb:.2f} MB | 清理旧备份 {removed} 份"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
