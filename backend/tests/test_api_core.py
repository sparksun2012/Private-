from __future__ import annotations

import io
import sqlite3
import zipfile
from pathlib import Path

import openpyxl
import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.main import create_app
from app.services.ai_router import extract_json_block, format_llm_error
from app.services.backup_service import prune_old_backups
from app.services.grader import grade_objective_question
import httpx


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("APP_PASSWORD", raising=False)
    monkeypatch.delenv("JWT_SECRET", raising=False)
    get_settings.cache_clear()
    app = create_app()
    with TestClient(app) as c:
        yield c
    get_settings.cache_clear()


def _auth_headers(client: TestClient) -> dict[str, str]:
    status_res = client.get("/api/auth/status")
    assert status_res.status_code == 200
    assert status_res.json()["initialized"] is False

    setup_res = client.post("/api/auth/setup", json={"password": "test-pass-123"})
    assert setup_res.status_code == 200
    token = setup_res.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_auth_and_protection(client: TestClient):
    assert client.get("/api/health").json()["status"] == "ok"
    assert client.get("/api/dashboard/overview").status_code == 401

    headers = _auth_headers(client)
    assert client.get("/api/auth/status", headers=headers).json()["authenticated"] is True
    assert client.post("/api/auth/login", json={"password": "wrong"}).status_code == 401
    assert client.post("/api/auth/login", json={"password": "test-pass-123"}).status_code == 200
    assert client.get("/api/dashboard/overview", headers=headers).status_code == 200


def test_materials_obsidian_wikilinks_and_export(client: TestClient):
    headers = _auth_headers(client)
    md_content = (
        "---\n"
        "title: 考研政治马原辩证法\n"
        "tags: [考研政治, 马原]\n"
        "---\n\n"
        "# 对立统一规律\n\n"
        "联系核心概念 [[矛盾的普遍性与特殊性]] 与 [[质量互变规律]]。\n"
    ).encode("utf-8")

    up_res = client.post(
        "/api/materials/upload",
        headers=headers,
        data={"subject": "考研政治"},
        files={"file": ("dialectics.md", md_content, "text/markdown")},
    )
    assert up_res.status_code == 200
    payload = up_res.json()
    assert payload["imported_count"] == 1
    assert payload["links_created"] == 2
    mat_id = payload["item"]["id"]

    graph_res = client.get("/api/knowledge/graph?subject=考研政治", headers=headers)
    assert graph_res.status_code == 200
    labels = {n["label"] for n in graph_res.json()["nodes"]}
    assert "矛盾的普遍性与特殊性" in labels
    assert "质量互变规律" in labels

    note_res = client.post(
        "/api/notes",
        headers=headers,
        json={"material_id": mat_id, "title": "重点摘录", "content_md": "具体问题具体分析是活的灵魂", "page_ref": "P1"},
    )
    assert note_res.status_code == 200

    export_res = client.get(f"/api/obsidian/export/material/{mat_id}", headers=headers)
    assert export_res.status_code == 200
    assert "[[矛盾的普遍性与特殊性]]" in export_res.text
    assert "具体问题具体分析是活的灵魂" in export_res.text


def test_excel_import_exam_attempt_grading_and_fsrs(client: TestClient):
    headers = _auth_headers(client)

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["题型", "题干", "A", "B", "C", "D", "答案", "解析", "专题"])
    ws.append(["单选", "实践是检验真理的唯一标准是因为", "主观性", "客观物质性", "直接现实性", "逻辑性", "C", "直接现实性是关键", "考研政治"])
    ws.append(["不定项", "下列属于民事法律行为有效要件的有", "行为人具有相应民事行为能力", "意思表示真实", "不违反法律强制性规定", "必须书面形式", "ABC", "无需全部书面", "法考民法"])
    buf = io.BytesIO()
    wb.save(buf)

    imp_res = client.post(
        "/api/questions/import-file",
        headers=headers,
        data={"subject": "综合"},
        files={"file": ("questions.xlsx", buf.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
    )
    assert imp_res.status_code == 200
    assert imp_res.json()["imported_count"] == 2
    q_ids = imp_res.json()["question_ids"]

    start_res = client.post(
        "/api/exams/quick-start",
        headers=headers,
        json={"title": "综合小测", "mode": "exam", "question_ids": q_ids},
    )
    assert start_res.status_code == 200
    attempt_id = start_res.json()["attempt_id"]

    # 第1题做错(选A)，第2题漏选(选AB得一半分1.0)
    sub_res = client.post(
        f"/api/attempts/{attempt_id}/submit",
        headers=headers,
        json={
            "answers": [
                {"question_id": q_ids[0], "user_answer": ["A"]},
                {"question_id": q_ids[1], "user_answer": ["A", "B"]},
            ],
            "use_ai_for_essay": False,
        },
    )
    assert sub_res.status_code == 200
    sub_data = sub_res.json()
    assert sub_data["obtained_score"] == 1.0

    wrong_export = client.get("/api/obsidian/export/wrong-questions", headers=headers)
    assert wrong_export.status_code == 200
    assert "实践是检验真理的唯一标准是因为" in wrong_export.text


def test_vocab_dict_lookup_review_and_supervision(client: TestClient):
    headers = _auth_headers(client)

    lookup = client.get("/api/vocab/dict/lookup?word=paradigm", headers=headers)
    assert lookup.status_code == 200
    assert lookup.json()["exact"]["word"] == "paradigm"

    add_res = client.post(
        "/api/vocab/words",
        headers=headers,
        json={"word": "paradigm", "source_tag": "考研英语真题"},
    )
    assert add_res.status_code == 200
    word_item = add_res.json()["item"]
    assert "范式" in word_item["meaning"]

    rev_res = client.post(
        f"/api/vocab/words/{word_item['id']}/review",
        headers=headers,
        json={"rating": 4, "is_new_today": True},
    )
    assert rev_res.status_code == 200
    assert rev_res.json()["item"]["reps"] == 1

    stats = client.get("/api/vocab/stats", headers=headers).json()
    assert stats["total_words"] == 1
    assert stats["today"]["new_count"] == 1
    assert stats["streak_days"] >= 1

    # 验证 UTF-8 BOM CSV 词书导入不将表头 word 误当成生词
    tpl = client.get("/api/vocab/template.csv", headers=headers).content
    imp_v = client.post(
        "/api/vocab/import",
        headers=headers,
        data={"source_tag": "BOM测试"},
        files={"file": ("tpl.csv", tpl, "text/csv")},
    )
    assert imp_v.status_code == 200
    assert imp_v.json()["total_parsed"] == 2
    words_now = [w["word"] for w in client.get("/api/vocab/words", headers=headers).json()["items"]]
    assert "word" not in words_now
    assert "scrutiny" in words_now


def test_music_playlist_and_range_streaming(client: TestClient):
    headers = _auth_headers(client)

    pls = client.get("/api/music/playlists", headers=headers).json()["items"]
    assert len(pls) >= 1
    pl_id = pls[0]["id"]

    fake_mp3 = b"ID3" + b"\x00\xff" * 200
    up = client.post(
        "/api/music/tracks/upload",
        headers=headers,
        data={"playlist_id": str(pl_id), "title": "测试轻音乐", "artist": "Tester"},
        files={"file": ("test.mp3", fake_mp3, "audio/mpeg")},
    )
    assert up.status_code == 200
    track_id = up.json()["item"]["id"]

    stream_res = client.get(
        f"/api/music/tracks/{track_id}/stream",
        headers={**headers, "Range": "bytes=0-99"},
    )
    assert stream_res.status_code == 206
    assert stream_res.headers["content-range"].startswith("bytes 0-99/")
    assert len(stream_res.content) == 100

    # 新建第二个歌单并切换专注/休息默认角色
    pl2 = client.post(
        "/api/music/playlists",
        headers=headers,
        json={"name": "华语主打休息歌单"},
    ).json()["item"]
    role_res = client.put(
        f"/api/music/playlists/{pl2['id']}/role",
        headers=headers,
        json={"role": "rest"},
    )
    assert role_res.status_code == 200
    pls_after = client.get("/api/music/playlists", headers=headers).json()["items"]
    by_id = {p["id"]: p for p in pls_after}
    assert by_id[pl2["id"]]["is_rest_default"] is True
    assert by_id[pl_id]["is_rest_default"] is False
    assert by_id[pl_id]["is_focus_default"] is True


def test_ai_provider_masking_and_helpers(client: TestClient):
    headers = _auth_headers(client)

    create_res = client.post(
        "/api/ai/providers",
        headers=headers,
        json={
            "name": "测试免费智谱",
            "provider_type": "openai_compat",
            "base_url": "https://open.bigmodel.cn/api/paas/v4",
            "api_key": "sk-test-secret-1234567890",
            "model_name": "glm-4-flash",
            "scene_tags": ["general", "vocab"],
            "is_default": True,
        },
    )
    assert create_res.status_code == 200
    item = create_res.json()["item"]
    assert item["has_api_key"] is True
    assert "1234567890" not in item["api_key_masked"]
    assert item["api_key_masked"].startswith("sk-t")

    extracted = extract_json_block('思考完毕：\n```json\n{"ok": true, "items": [1, 2]}\n```')
    assert extracted == {"ok": True, "items": [1, 2]}
    assert "请求超时" in format_llm_error(httpx.ReadTimeout(""))

    ok_fill, score_fill = grade_objective_question("fill", ["具体问题具体分析"], " 具体问题 具体分析 ", 2.0)
    assert ok_fill is True and score_fill == 2.0


def test_obsidian_zip_material_group_and_spa_fallback(client: TestClient):
    headers = _auth_headers(client)

    # 验证 Obsidian ZIP 压缩包解包导入与双向关联
    zbuf = io.BytesIO()
    with zipfile.ZipFile(zbuf, "w") as zf:
        zf.writestr(".obsidian/app.json", "{}")
        zf.writestr("英语/长难句拆解.md", "# 英语长难句\n\n重点参考 [[定语从句]] 规则。")
    zres = client.post(
        "/api/materials/upload",
        headers=headers,
        data={"subject": "考研英语"},
        files={"file": ("vault.zip", zbuf.getvalue(), "application/zip")},
    )
    assert zres.status_code == 200
    assert zres.json()["imported_count"] == 1
    assert zres.json()["links_created"] == 1

    # 验证阅读材料题组 + 分屏考场回传 material_text
    grp_res = client.post(
        "/api/question-groups",
        headers=headers,
        json={
            "subject": "考研英语",
            "title": "Text 1",
            "material_text": "Artificial intelligence is reshaping research paradigms.",
        },
    )
    assert grp_res.status_code == 200
    gid = grp_res.json()["item"]["id"]

    q_res = client.post(
        "/api/questions",
        headers=headers,
        json={
            "group_id": gid,
            "subject": "考研英语",
            "q_type": "single",
            "stem": "What is reshaping research paradigms?",
            "options": [{"key": "A", "text": "AI"}, {"key": "B", "text": "Nothing"}],
            "answer": ["A"],
        },
    )
    assert q_res.status_code == 200
    qid = q_res.json()["item"]["id"]

    ex_res = client.post(
        "/api/exams/quick-start",
        headers=headers,
        json={"title": "阅读分屏测试", "mode": "practice", "question_ids": [qid]},
    )
    assert ex_res.status_code == 200
    assert "Artificial intelligence" in ex_res.json()["questions"][0]["group_material_text"]

    # 验证手动补录单词打卡日志
    log_res = client.post(
        "/api/vocab/daily-log",
        headers=headers,
        json={"new_count": 30, "review_count": 50, "notes": "外部词书同步打卡"},
    )
    assert log_res.status_code == 200
    assert log_res.json()["item"]["new_count"] == 30

    # 若存在编译好的前端产物，验证单容器静态托管与 SPA Fallback
    dist_index = get_settings().frontend_dist_dir / "index.html"
    if dist_index.exists():
        home = client.get("/")
        assert home.status_code == 200
        assert "霁岫 E-Learning 工作台" in home.text
        spa = client.get("/library")
        assert spa.status_code == 200
        assert "霁岫 E-Learning 工作台" in spa.text


def test_external_scans_and_templates(client: TestClient):
    headers = _auth_headers(client)
    settings = get_settings()

    # 测试外部挂载资料扫描及删除记录时不误删原文件
    ext_md = settings.external_materials_dir / "nas_note.md"
    ext_md.write_text("# NAS书籍笔记\n\n关联 [[外部挂载节点]]", encoding="utf-8")
    scan_m = client.post("/api/materials/scan-external?subject=NAS书库", headers=headers)
    assert scan_m.status_code == 200
    assert scan_m.json()["imported_count"] == 1
    assert scan_m.json()["links_created"] == 1

    mats = client.get("/api/materials", headers=headers).json()["items"]
    ext_item = next(m for m in mats if m["source_type"] == "external")
    del_res = client.delete(f"/api/materials/{ext_item['id']}", headers=headers)
    assert del_res.status_code == 200
    assert ext_md.exists()

    # 测试本地/NAS音乐目录扫描
    nas_mp3 = settings.music_dir / "study_lofi.mp3"
    nas_mp3.write_bytes(b"ID3" + b"\x00" * 64)
    scan_music = client.post("/api/music/scan-local", headers=headers)
    assert scan_music.status_code == 200
    assert scan_music.json()["added_count"] == 1

    # 测试下载题库 Excel 模板与词书 CSV 模板
    xlsx_tpl = client.get("/api/questions/template.xlsx", headers=headers)
    assert xlsx_tpl.status_code == 200
    assert len(xlsx_tpl.content) > 500

    csv_tpl = client.get("/api/vocab/template.csv", headers=headers)
    assert csv_tpl.status_code == 200
    assert "paradigm" in csv_tpl.text


def test_backup_info_export_and_prune(client: TestClient, tmp_path: Path):
    assert client.get("/api/backup/export").status_code == 401
    headers = _auth_headers(client)

    client.post(
        "/api/materials/upload",
        headers=headers,
        data={"subject": "备份测试"},
        files={"file": ("note.md", "# 备份验证\n正文内容".encode("utf-8"), "text/markdown")},
    )

    info_res = client.get("/api/backup/info", headers=headers)
    assert info_res.status_code == 200
    assert info_res.json()["db_bytes"] > 0

    exp_res = client.get("/api/backup/export?include_music=false", headers=headers)
    assert exp_res.status_code == 200
    assert exp_res.headers["content-type"] == "application/zip"

    extract_dir = tmp_path / "unzipped"
    with zipfile.ZipFile(io.BytesIO(exp_res.content)) as zf:
        names = zf.namelist()
        assert "jixiu.db" in names
        assert ".jwt_secret" in names
        assert any(n.startswith("materials/") for n in names)
        zf.extractall(extract_dir)

    snap_conn = sqlite3.connect(str(extract_dir / "jixiu.db"))
    try:
        integrity = snap_conn.execute("PRAGMA integrity_check").fetchone()[0]
        assert integrity == "ok"
        mat_count = snap_conn.execute("SELECT COUNT(*) FROM materials").fetchone()[0]
        assert mat_count == 1
    finally:
        snap_conn.close()

    bdir = tmp_path / "bks"
    bdir.mkdir()
    for i in range(5):
        p = bdir / f"jixiu_backup_2026010{i}_000000.zip"
        p.write_bytes(b"zip")
    removed = prune_old_backups(bdir, keep_last=2)
    assert removed == 3
    assert len(list(bdir.glob("*.zip"))) == 2
