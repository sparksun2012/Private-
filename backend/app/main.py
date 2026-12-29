from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.api import ai, auth, backup, dashboard, exams, materials, music, vocab
from app.core.config import get_settings
from app.core.database import init_db
from app.services.vocab_seed import seed_vocab_dict


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    seed_vocab_dict()
    yield


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="霁岫 E-Learning 工作台",
        version="1.0.0",
        description="个人自主学习、仿真考试、单词监督与 Obsidian 知识体系一体化工作台",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(auth.router)
    app.include_router(ai.router)
    app.include_router(materials.router)
    app.include_router(vocab.router)
    app.include_router(exams.router)
    app.include_router(music.router)
    app.include_router(dashboard.router)
    app.include_router(backup.router)

    @app.get("/api/health")
    def health() -> dict:
        return {"status": "ok", "service": "jixiu-elearning"}

    # 单容器一体化托管编译后的 React 静态资源
    dist_dir: Path = settings.frontend_dist_dir
    if dist_dir.exists() and (dist_dir / "index.html").exists():
        assets_dir = dist_dir / "assets"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        @app.get("/{full_path:path}")
        def spa_fallback(full_path: str):
            if full_path.startswith("api/"):
                raise HTTPException(status_code=404, detail="API endpoint not found")
            candidate = (dist_dir / full_path).resolve()
            if full_path and dist_dir.resolve() in candidate.parents and candidate.is_file():
                return FileResponse(candidate)
            return FileResponse(dist_dir / "index.html")

    return app


app = create_app()
