from __future__ import annotations

import os
import secrets
from pathlib import Path
from functools import lru_cache
from dotenv import load_dotenv
from pydantic import BaseModel


PROJECT_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_DATA_DIR = PROJECT_ROOT / "data"


class Settings(BaseModel):
    """全局运行配置，全部支持通过环境变量覆盖，不硬编码敏感信息。"""

    host: str = "127.0.0.1"
    port: int = 8000
    data_dir: Path = DEFAULT_DATA_DIR
    app_password_env: str = ""
    jwt_secret: str = ""
    jwt_expire_hours: int = 168
    default_ai_base_url: str = ""
    default_ai_api_key: str = ""
    default_ai_model: str = ""
    frontend_dist_dir: Path = PROJECT_ROOT / "frontend" / "dist"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "jixiu.db"

    @property
    def materials_dir(self) -> Path:
        return self.data_dir / "materials"

    @property
    def external_materials_dir(self) -> Path:
        return self.data_dir / "external_materials"

    @property
    def music_dir(self) -> Path:
        return self.data_dir / "music"

    @property
    def exports_dir(self) -> Path:
        return self.data_dir / "exports"

    def ensure_directories(self) -> None:
        for path in (
            self.data_dir,
            self.materials_dir,
            self.external_materials_dir,
            self.music_dir,
            self.exports_dir,
        ):
            path.mkdir(parents=True, exist_ok=True)


def _load_or_create_jwt_secret(data_dir: Path, env_secret: str) -> str:
    if env_secret.strip():
        return env_secret.strip()
    secret_file = data_dir / ".jwt_secret"
    if secret_file.exists():
        content = secret_file.read_text(encoding="utf-8").strip()
        if content:
            return content
    generated = secrets.token_urlsafe(48)
    secret_file.write_text(generated, encoding="utf-8")
    return generated


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    load_dotenv(PROJECT_ROOT / ".env", override=False)
    data_dir_raw = os.getenv("DATA_DIR", "").strip()
    data_dir = Path(data_dir_raw).resolve() if data_dir_raw else DEFAULT_DATA_DIR
    data_dir.mkdir(parents=True, exist_ok=True)

    frontend_dist_raw = os.getenv("FRONTEND_DIST_DIR", "").strip()
    frontend_dist = (
        Path(frontend_dist_raw).resolve()
        if frontend_dist_raw
        else (PROJECT_ROOT / "frontend" / "dist")
    )

    port_raw = os.getenv("PORT", "8000").strip()
    try:
        port = int(port_raw)
    except ValueError:
        port = 8000

    host = os.getenv("HOST", "127.0.0.1").strip() or "127.0.0.1"
    jwt_secret = _load_or_create_jwt_secret(data_dir, os.getenv("JWT_SECRET", ""))

    settings = Settings(
        host=host,
        port=port,
        data_dir=data_dir,
        app_password_env=os.getenv("APP_PASSWORD", "").strip(),
        jwt_secret=jwt_secret,
        default_ai_base_url=os.getenv("DEFAULT_AI_BASE_URL", "").strip(),
        default_ai_api_key=os.getenv("DEFAULT_AI_API_KEY", "").strip(),
        default_ai_model=os.getenv("DEFAULT_AI_MODEL", "").strip(),
        frontend_dist_dir=frontend_dist,
    )
    settings.ensure_directories()
    return settings
