from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Iterator

from app.core.config import get_settings
from app.core.security import encrypt_secret, hash_password


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def get_connection() -> sqlite3.Connection:
    settings = get_settings()
    conn = sqlite3.connect(str(settings.db_path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    conn.execute("PRAGMA busy_timeout=5000;")
    return conn


@contextmanager
def get_db() -> Iterator[sqlite3.Connection]:
    conn = get_connection()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_providers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    provider_type TEXT NOT NULL, -- openai_compat | gemini | ollama
    base_url TEXT NOT NULL DEFAULT '',
    api_key_enc TEXT NOT NULL DEFAULT '',
    model_name TEXT NOT NULL,
    scene_tags TEXT NOT NULL DEFAULT '["general"]',
    is_default INTEGER NOT NULL DEFAULT 0,
    last_test_ok INTEGER,
    last_test_msg TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS materials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject TEXT NOT NULL DEFAULT '默认专题',
    title TEXT NOT NULL,
    file_name TEXT NOT NULL,
    file_type TEXT NOT NULL, -- pdf | docx | pptx | xlsx | md | txt
    file_path TEXT NOT NULL DEFAULT '',
    file_size INTEGER NOT NULL DEFAULT 0,
    content_text TEXT NOT NULL DEFAULT '',
    outline_json TEXT NOT NULL DEFAULT '[]',
    tags_json TEXT NOT NULL DEFAULT '[]',
    source_type TEXT NOT NULL DEFAULT 'upload', -- upload | obsidian | external
    is_scanned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_nodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_id INTEGER REFERENCES knowledge_nodes(id) ON DELETE SET NULL,
    subject TEXT NOT NULL DEFAULT '默认专题',
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    mastery INTEGER NOT NULL DEFAULT 0,
    source_material_id INTEGER REFERENCES materials(id) ON DELETE SET NULL,
    source_obsidian_file TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_type TEXT NOT NULL, -- material | node
    source_id INTEGER NOT NULL,
    target_node_id INTEGER NOT NULL REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
    relation TEXT NOT NULL DEFAULT 'wikilink', -- wikilink | derived | related
    label TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS study_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    material_id INTEGER REFERENCES materials(id) ON DELETE CASCADE,
    node_id INTEGER REFERENCES knowledge_nodes(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    content_md TEXT NOT NULL DEFAULT '',
    page_ref TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vocab_dict (
    word TEXT PRIMARY KEY,
    phonetic TEXT NOT NULL DEFAULT '',
    meaning TEXT NOT NULL,
    tag TEXT NOT NULL DEFAULT '',
    collins INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_vocab_dict_tag ON vocab_dict(tag);

CREATE TABLE IF NOT EXISTS vocab_words (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    word TEXT NOT NULL UNIQUE,
    phonetic TEXT NOT NULL DEFAULT '',
    meaning TEXT NOT NULL DEFAULT '',
    example_en TEXT NOT NULL DEFAULT '',
    example_zh TEXT NOT NULL DEFAULT '',
    source_tag TEXT NOT NULL DEFAULT '手动添加',
    material_id INTEGER REFERENCES materials(id) ON DELETE SET NULL,
    mastery_level TEXT NOT NULL DEFAULT 'new', -- new | learning | review | mastered
    fsrs_state TEXT NOT NULL DEFAULT '',
    due_at TEXT NOT NULL DEFAULT '',
    reps INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_vocab_words_due ON vocab_words(due_at);

CREATE TABLE IF NOT EXISTS vocab_daily_logs (
    log_date TEXT PRIMARY KEY,
    new_count INTEGER NOT NULL DEFAULT 0,
    review_count INTEGER NOT NULL DEFAULT 0,
    practice_count INTEGER NOT NULL DEFAULT 0,
    target_new INTEGER NOT NULL DEFAULT 20,
    target_review INTEGER DEFAULT 40,
    notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS vocab_practice_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    words_json TEXT NOT NULL DEFAULT '[]',
    prompt_text TEXT NOT NULL,
    user_answer TEXT NOT NULL DEFAULT '',
    ai_feedback TEXT NOT NULL DEFAULT '',
    score INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS question_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject TEXT NOT NULL DEFAULT '综合',
    title TEXT NOT NULL,
    material_text TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    node_id INTEGER REFERENCES knowledge_nodes(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER REFERENCES question_groups(id) ON DELETE SET NULL,
    subject TEXT NOT NULL DEFAULT '综合',
    q_type TEXT NOT NULL, -- single | multiple | indefinite | judge | fill | essay
    stem TEXT NOT NULL,
    options_json TEXT NOT NULL DEFAULT '[]',
    answer_json TEXT NOT NULL DEFAULT '[]',
    analysis TEXT NOT NULL DEFAULT '',
    rubric_json TEXT NOT NULL DEFAULT '[]',
    difficulty INTEGER NOT NULL DEFAULT 2,
    source TEXT NOT NULL DEFAULT '手动录入',
    source_material_id INTEGER REFERENCES materials(id) ON DELETE SET NULL,
    node_id INTEGER REFERENCES knowledge_nodes(id) ON DELETE SET NULL,
    fsrs_state TEXT NOT NULL DEFAULT '',
    due_at TEXT NOT NULL DEFAULT '',
    attempt_count INTEGER NOT NULL DEFAULT 0,
    wrong_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_questions_subject ON questions(subject);
CREATE INDEX IF NOT EXISTS idx_questions_node ON questions(node_id);
CREATE INDEX IF NOT EXISTS idx_questions_due ON questions(due_at);

CREATE TABLE IF NOT EXISTS exams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '综合',
    mode TEXT NOT NULL DEFAULT 'exam', -- memorize | practice | exam
    duration_sec INTEGER NOT NULL DEFAULT 3600,
    question_ids_json TEXT NOT NULL DEFAULT '[]',
    total_score REAL NOT NULL DEFAULT 100.0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exam_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    exam_id INTEGER REFERENCES exams(id) ON DELETE SET NULL,
    title TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'practice',
    status TEXT NOT NULL DEFAULT 'in_progress', -- in_progress | submitted
    started_at TEXT NOT NULL,
    submitted_at TEXT NOT NULL DEFAULT '',
    total_score REAL NOT NULL DEFAULT 0.0,
    obtained_score REAL NOT NULL DEFAULT 0.0,
    ai_summary TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS attempt_answers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    attempt_id INTEGER NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
    question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    user_answer_json TEXT NOT NULL DEFAULT '""',
    is_correct INTEGER,
    score REAL NOT NULL DEFAULT 0.0,
    max_score REAL NOT NULL DEFAULT 1.0,
    ai_feedback TEXT NOT NULL DEFAULT '',
    user_note TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS fsrs_review_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_type TEXT NOT NULL, -- question | vocab
    target_id INTEGER NOT NULL,
    rating INTEGER NOT NULL, -- 1=Again, 2=Hard, 3=Good, 4=Easy
    reviewed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS study_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_type TEXT NOT NULL, -- pomodoro | vocab | exam | reading | review
    duration_sec INTEGER NOT NULL DEFAULT 0,
    subject TEXT NOT NULL DEFAULT '',
    ref_type TEXT NOT NULL DEFAULT '', -- material | node | exam | vocab
    ref_id INTEGER,
    summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_study_sessions_created ON study_sessions(created_at);

CREATE TABLE IF NOT EXISTS tutor_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_key TEXT NOT NULL DEFAULT 'global',
    role TEXT NOT NULL, -- user | assistant
    content TEXT NOT NULL,
    model_used TEXT NOT NULL DEFAULT '',
    context_title TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tutor_messages_session ON tutor_messages(session_key);

CREATE TABLE IF NOT EXISTS playlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    is_focus_default INTEGER NOT NULL DEFAULT 0,
    is_rest_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tracks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    artist TEXT NOT NULL DEFAULT '',
    source_type TEXT NOT NULL DEFAULT 'local', -- local | stream_url | builtin_noise
    file_path TEXT NOT NULL DEFAULT '',
    stream_url TEXT NOT NULL DEFAULT '',
    duration_sec INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
"""


def init_db() -> None:
    """初始化数据库结构及默认安全/基础预设数据（幂等）。"""
    settings = get_settings()
    settings.ensure_directories()
    now = utc_now_iso()

    with get_db() as conn:
        conn.executescript(SCHEMA_SQL)

        # 向后兼容升级：为已有旧库 playlists / materials / questions 表补充新列
        pl_cols = {r["name"] for r in conn.execute("PRAGMA table_info(playlists)").fetchall()}
        if "is_focus_default" not in pl_cols:
            conn.execute(
                "ALTER TABLE playlists ADD COLUMN is_focus_default INTEGER NOT NULL DEFAULT 0"
            )
        mat_cols = {r["name"] for r in conn.execute("PRAGMA table_info(materials)").fetchall()}
        if "subject" not in mat_cols:
            conn.execute(
                "ALTER TABLE materials ADD COLUMN subject TEXT NOT NULL DEFAULT '默认专题'"
            )
        if "is_scanned" not in mat_cols:
            conn.execute(
                "ALTER TABLE materials ADD COLUMN is_scanned INTEGER NOT NULL DEFAULT 0"
            )
        q_cols = {r["name"] for r in conn.execute("PRAGMA table_info(questions)").fetchall()}
        if "source_material_id" not in q_cols:
            conn.execute(
                "ALTER TABLE questions ADD COLUMN source_material_id INTEGER REFERENCES materials(id) ON DELETE SET NULL"
            )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_materials_subject ON materials(subject)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_questions_material ON questions(source_material_id)"
        )
        has_focus = conn.execute(
            "SELECT COUNT(*) AS c FROM playlists WHERE is_focus_default = 1"
        ).fetchone()["c"]
        if has_focus == 0:
            first_pl = conn.execute("SELECT id FROM playlists ORDER BY id ASC LIMIT 1").fetchone()
            if first_pl:
                conn.execute(
                    "UPDATE playlists SET is_focus_default = 1 WHERE id = ?",
                    (first_pl["id"],),
                )

        # 若通过环境变量提供了 APP_PASSWORD 且数据库尚未初始化口令，则写入初始哈希
        if settings.app_password_env:
            row = conn.execute(
                "SELECT value FROM app_settings WHERE key = 'password_hash'"
            ).fetchone()
            if not row:
                conn.execute(
                    "INSERT INTO app_settings(key, value, updated_at) VALUES (?, ?, ?)",
                    ("password_hash", hash_password(settings.app_password_env), now),
                )

        # 初始化默认每日单词与学习督促目标
        defaults = {
            "vocab_target_new": "20",
            "vocab_target_review": "40",
            "pomodoro_focus_min": "25",
            "pomodoro_break_min": "5",
            "daily_focus_target_min": "50",
            "daily_question_target": "10",
            "goal_title": "个人自主学习与备考冲刺",
            "goal_deadline": "",
        }
        for k, v in defaults.items():
            conn.execute(
                "INSERT OR IGNORE INTO app_settings(key, value, updated_at) VALUES (?, ?, ?)",
                (k, v, now),
            )

        # 若通过环境变量预配置了默认 AI，首次初始化写入 ai_providers
        if settings.default_ai_model and settings.default_ai_base_url:
            existing_ai = conn.execute("SELECT COUNT(*) AS c FROM ai_providers").fetchone()["c"]
            if existing_ai == 0:
                conn.execute(
                    """
                    INSERT INTO ai_providers
                    (name, provider_type, base_url, api_key_enc, model_name, scene_tags, is_default, created_at, updated_at)
                    VALUES (?, 'openai_compat', ?, ?, ?, ?, 1, ?, ?)
                    """,
                    (
                        "默认环境变量模型",
                        settings.default_ai_base_url,
                        encrypt_secret(settings.default_ai_api_key),
                        settings.default_ai_model,
                        json.dumps(["general", "exam", "vocab", "outline"]),
                        now,
                        now,
                    ),
                )

        # 初始化默认休息歌单与零体积白噪音曲目
        existing_pl = conn.execute("SELECT COUNT(*) AS c FROM playlists").fetchone()["c"]
        if existing_pl == 0:
            cur = conn.execute(
                "INSERT INTO playlists(name, description, is_focus_default, is_rest_default, created_at) VALUES (?, ?, 1, 1, ?)",
                ("专注与休息默认歌单", "含纯代码生成白噪音，支持上传本地 MP3/M4A 或添加合法在线音频流", now),
            )
            pl_id = cur.lastrowid
            builtin_tracks = [
                ("轻柔雨声（内置白噪音）", "Web Audio", "builtin_noise", "", "noise://rain", 0, 1),
                ("粉红噪声（深度屏蔽干扰）", "Web Audio", "builtin_noise", "", "noise://pink", 0, 2),
                ("暖流风声（休憩舒缓）", "Web Audio", "builtin_noise", "", "noise://breeze", 0, 3),
            ]
            for title, artist, s_type, f_path, s_url, dur, order in builtin_tracks:
                conn.execute(
                    """
                    INSERT INTO tracks
                    (playlist_id, title, artist, source_type, file_path, stream_url, duration_sec, sort_order, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (pl_id, title, artist, s_type, f_path, s_url, dur, order, now),
                )
