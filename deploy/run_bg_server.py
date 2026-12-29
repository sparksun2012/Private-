"""
霁岫 E-Learning 工作台 — Windows 后台无窗口守护启动脚本
专门用于配合 pythonw.exe 开机静默运行，重定向日志至 data/server.log，避免无控制台时 sys.stdout 为 None 导致崩溃。
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
DATA_DIR = Path(os.getenv("DATA_DIR", str(PROJECT_ROOT / "data"))).resolve()
DATA_DIR.mkdir(parents=True, exist_ok=True)

log_path = DATA_DIR / "server.log"
log_file = open(log_path, "a", encoding="utf-8", buffering=1)
sys.stdout = log_file
sys.stderr = log_file

os.environ.setdefault("HOST", "0.0.0.0")
os.environ.setdefault("PORT", "8000")
os.environ.setdefault("DATA_DIR", str(DATA_DIR))
os.environ.setdefault("FRONTEND_DIST_DIR", str(PROJECT_ROOT / "frontend" / "dist"))

if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import uvicorn

if __name__ == "__main__":
    host = os.getenv("HOST", "0.0.0.0").strip() or "0.0.0.0"
    port = int(os.getenv("PORT", "8000"))
    uvicorn.run(
        "app.main:app",
        host=host,
        port=port,
        use_colors=False,
        log_level="info",
    )
