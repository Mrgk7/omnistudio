#!/usr/bin/env python3
"""
OmniStudy Studio 2 — Unified Local Hub Server (Port 8105)
Serves OmniStudy_Studio_2.html, GazBoard (/gazboard/), and Course Studios (/studios/dbb3114/, /studios/dbb3117/) with:
- Automatic 6-Subject x Week_01..Week_14 + _Inbox + _backups + _exports under ./Study_Vault
- SQLite index (Study_Vault/omnistudy.db) for notes, pinned stickies, boards, media bookmarks, flashcards & search
- Atomic disk writes for GazBoard (.gazboard JSON + .png thumbnails), notes, and daily backups
- Real-time folder scanning (/api/vault/scan) with *.meta.json sidecar support
- HTTP Range requests (206 Partial Content) for smooth MP4/MP3 seeking
"""

from __future__ import annotations

import base64
import json
import mimetypes
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import threading
import time
import urllib.parse
import zipfile
from datetime import date, datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import gdrive_online_sync

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
VAULT_DIR = os.path.join(BASE_DIR, "Study_Vault")
DB_PATH = os.path.join(VAULT_DIR, "omnistudy.db")
INBOX_DIR = os.path.join(VAULT_DIR, "_Inbox")
BACKUPS_DIR = os.path.join(VAULT_DIR, "_backups")
EXPORTS_DIR = os.path.join(VAULT_DIR, "_exports")

GAZBOARD_DIR = os.path.join(BASE_DIR, "gazboard_src", "src")
DBB3111_STANDALONE = os.path.join(BASE_DIR, "dbb3111-learning-studio.html")
DBB3114_DIR = os.environ.get("OMNISTUDY_EXTRA_STUDIO_DIR", os.path.join(BASE_DIR, "extra-studios", "studio-1"))
DBB3114_STANDALONE = os.environ.get("OMNISTUDY_EXTRA_STANDALONE_1", os.path.join(BASE_DIR, "extra-studios", "studio-1.html"))
DBB3117_STANDALONE = os.environ.get("OMNISTUDY_EXTRA_STANDALONE_2", os.path.join(BASE_DIR, "extra-studios", "studio-2.html"))

PORT = int(os.environ.get("OMNISTUDY_PORT", "8105"))
SERVER_START_TIME = time.time()
SUBJECTS_JSON_PATH = os.path.join(VAULT_DIR, "subjects.json")
FTS5_ENABLED = False

SUBJECT_FOLDERS = [
    ("sub_pom", "01_DBB3111_Production_Operations"),
    ("sub_entrepreneurship", "02_DBB3114_Entrepreneurship"),
    ("sub_sbm", "03_DBB3115_Small_Business_Management"),
    ("sub_consumer_behaviour", "04_DBB3112_Consumer_Behaviour"),
    ("sub_ecommerce", "05_DBB3113_E_Commerce"),
    ("sub_business_strategy", "06_DBB2201_Business_Strategy"),
    ("sub_daily_packs", "07_Daily_Printable_Packs"),
]
ID_TO_FOLDER = dict(SUBJECT_FOLDERS)
FOLDER_TO_ID = {v: k for k, v in SUBJECT_FOLDERS}

GDRIVE_VAULT_DIR = r"G:\My Drive\BBA Study Guides (4-Day Cycle)"
GDRIVE_SUBJECT_FOLDERS = [
    ("sub_pom", "DBB3111 - Modern Production & Operations Management"),
    ("sub_entrepreneurship", "DBB3114 - BBA Entrepreneurship"),
    ("sub_sbm", "DBB3115 - Small Business Management"),
    ("sub_consumer_behaviour", "DBB3101 - Consumer Behaviour"),
    ("sub_ecommerce", "DBB3113 - E-Commerce"),
    ("sub_business_strategy", "DBB2201 - Business Strategy"),
    ("sub_daily_packs", "MUJ_BBA_Daily_Printable_Packs"),
]

AUDIO_EXTS = {"mp3", "wav", "m4a", "aac", "ogg", "opus", "flac", "webm", "wma", "aiff", "amr", "mid", "midi"}
VIDEO_EXTS = {"mp4", "mkv", "mov", "avi", "m4v", "ogv", "3gp", "flv", "wmv"}
SLIDE_EXTS = {"pptx", "ppt", "odp", "key", "ppsx"}
HTML_EXTS = {"html", "htm"}
IMG_EXTS = {"png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "avif", "ico"}
DOC_EXTS = {"docx", "doc", "txt", "md", "markdown", "csv", "json", "rtf", "xml", "py", "js", "ts", "css", "sql", "log", "xlsx", "xls"}

DB_LOCK = threading.Lock()


def atomic_write_bytes(target: str | Path, data: bytes) -> None:
    target_path = Path(target)
    target_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".tmp_", dir=str(target_path.parent))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_name, target_path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def ensure_vault_structure():
    for d in (VAULT_DIR, INBOX_DIR, BACKUPS_DIR, EXPORTS_DIR):
        os.makedirs(d, exist_ok=True)
    for _, sub_dir in SUBJECT_FOLDERS:
        sub_path = os.path.join(VAULT_DIR, sub_dir)
        os.makedirs(sub_path, exist_ok=True)
        os.makedirs(os.path.join(sub_path, "boards"), exist_ok=True)
        for w in range(1, 15):
            os.makedirs(os.path.join(sub_path, f"Week_{w:02d}"), exist_ok=True)


def get_db() -> sqlite3.Connection:
    ensure_vault_structure()
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    conn.execute("PRAGMA temp_store=MEMORY;")
    return conn


def init_db():
    with DB_LOCK:
        conn = get_db()
        try:
            conn.executescript(
                """
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS items (
                    id TEXT PRIMARY KEY,
                    subject_id TEXT NOT NULL,
                    week_or_unit TEXT NOT NULL,
                    source_type TEXT NOT NULL,
                    origin TEXT DEFAULT 'manual',
                    title TEXT NOT NULL,
                    rel_path TEXT NOT NULL,
                    tags_json TEXT DEFAULT '[]',
                    duration_sec REAL DEFAULT 0,
                    resume_sec REAL DEFAULT 0,
                    transcript_text TEXT DEFAULT '',
                    thumb_path TEXT DEFAULT '',
                    created_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS notes (
                    id TEXT PRIMARY KEY,
                    context_key TEXT NOT NULL,
                    subject_id TEXT NOT NULL,
                    unit_or_item_id TEXT DEFAULT '',
                    title TEXT NOT NULL,
                    body TEXT NOT NULL,
                    tags_json TEXT DEFAULT '[]',
                    is_pinned INTEGER DEFAULT 0,
                    pin_color TEXT DEFAULT 'yellow',
                    pin_order INTEGER DEFAULT 0,
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS boards (
                    id TEXT PRIMARY KEY,
                    context_key TEXT NOT NULL,
                    subject_id TEXT NOT NULL,
                    rel_path TEXT NOT NULL,
                    thumb_path TEXT DEFAULT '',
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS media_bookmarks (
                    id TEXT PRIMARY KEY,
                    item_id TEXT NOT NULL,
                    context_key TEXT NOT NULL,
                    time_sec REAL NOT NULL,
                    label TEXT NOT NULL,
                    note_id TEXT DEFAULT '',
                    board_id TEXT DEFAULT '',
                    created_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS flashcards (
                    id TEXT PRIMARY KEY,
                    subject_id TEXT NOT NULL,
                    context_key TEXT NOT NULL,
                    front TEXT NOT NULL,
                    back TEXT NOT NULL,
                    source_note_id TEXT DEFAULT '',
                    media_url TEXT DEFAULT '',
                    media_type TEXT DEFAULT '',
                    time_sec REAL DEFAULT 0,
                    created_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS notebooklm_links (
                    subject_id TEXT PRIMARY KEY,
                    notebook_url TEXT NOT NULL,
                    prompt_template TEXT DEFAULT '',
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS resource_meta (
                    resource_id TEXT PRIMARY KEY,
                    subject_id TEXT NOT NULL,
                    week_id TEXT DEFAULT '',
                    kind TEXT NOT NULL DEFAULT 'pdf',
                    last_page INTEGER DEFAULT 1,
                    total_pages INTEGER DEFAULT 0,
                    zoom REAL DEFAULT 1.15,
                    confidence TEXT DEFAULT 'amber',
                    last_reviewed TEXT DEFAULT '',
                    cycle_mask INTEGER DEFAULT 0,
                    tags_json TEXT DEFAULT '[]',
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS mistake_bank (
                    id TEXT PRIMARY KEY,
                    subject_id TEXT NOT NULL,
                    week_id TEXT DEFAULT '',
                    source_type TEXT NOT NULL,
                    source_id TEXT DEFAULT '',
                    page_ref INTEGER DEFAULT 0,
                    prompt TEXT NOT NULL,
                    missed_point TEXT NOT NULL,
                    resolved INTEGER DEFAULT 0,
                    lapses INTEGER DEFAULT 1,
                    created_at TEXT NOT NULL,
                    last_seen_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS study_sessions (
                    id TEXT PRIMARY KEY,
                    subject_id TEXT DEFAULT '',
                    week_id TEXT DEFAULT '',
                    mode TEXT NOT NULL,
                    minutes INTEGER NOT NULL,
                    started_at TEXT NOT NULL,
                    date_key TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS mastery_runs (
                    id TEXT PRIMARY KEY,
                    subject_id TEXT NOT NULL,
                    week_id TEXT DEFAULT '',
                    run_type TEXT NOT NULL,
                    score_pct REAL DEFAULT 0,
                    duration_sec INTEGER DEFAULT 0,
                    payload_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                """
            )
            global FTS5_ENABLED
            try:
                fts_flag = conn.execute("SELECT sqlite_compileoption_used('ENABLE_FTS5')").fetchone()[0]
                if fts_flag:
                    conn.execute(
                        """
                        CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
                            entity_id UNINDEXED,
                            entity_type UNINDEXED,
                            subject_id UNINDEXED,
                            week_id UNINDEXED,
                            title,
                            body,
                            tags,
                            tokenize = 'porter unicode61'
                        );
                        """
                    )
                    FTS5_ENABLED = True
            except Exception:
                FTS5_ENABLED = False
            for col_sql in (
                "ALTER TABLE flashcards ADD COLUMN media_url TEXT DEFAULT ''",
                "ALTER TABLE flashcards ADD COLUMN media_type TEXT DEFAULT ''",
                "ALTER TABLE flashcards ADD COLUMN time_sec REAL DEFAULT 0",
            ):
                try:
                    conn.execute(col_sql)
                except sqlite3.OperationalError:
                    pass
            conn.commit()
        finally:
            conn.close()


def maybe_daily_backup():
    try:
        ensure_vault_structure()
        today = date.today().isoformat()
        snap = os.path.join(BACKUPS_DIR, f"omnistudy-{today}.db")
        if os.path.isfile(DB_PATH) and not os.path.isfile(snap):
            shutil.copy2(DB_PATH, snap)
            create_rolling_zip_backup()
    except Exception:
        pass


def section_id_to_folder(sec_id: str) -> str:
    m = re.match(r"^week_(\d+)$", sec_id or "")
    if m:
        return f"Week_{int(m.group(1)):02d}"
    safe = re.sub(r'[<>:"/\\|?*]', "_", (sec_id or "Week_01")).strip()
    return safe or "Week_01"


def folder_to_section_id(folder_name: str) -> str:
    m = re.match(r"^week[_\s-]*0*(\d+)$", folder_name, re.IGNORECASE)
    if m:
        return f"week_{int(m.group(1))}"
    return folder_name


def classify_ext(ext: str) -> str:
    e = ext.lower()
    if e == "gazboard":
        return "board"
    if e in AUDIO_EXTS:
        return "audio"
    if e in VIDEO_EXTS:
        return "video"
    if e == "pdf":
        return "pdf"
    if e in SLIDE_EXTS:
        return "slides"
    if e in HTML_EXTS:
        return "html"
    if e in IMG_EXTS:
        return "image"
    if e in DOC_EXTS:
        return "doc"
    return "other"


def safe_vault_path(rel_path: str) -> str:
    clean = rel_path.replace("\\", "/").lstrip("/")
    joined = os.path.realpath(os.path.join(VAULT_DIR, clean))
    vault_real = os.path.realpath(VAULT_DIR)
    if not joined.startswith(vault_real + os.sep) and joined != vault_real:
        raise ValueError("Invalid path outside Study_Vault")
    return joined


def sanitize_context_id(ctx: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", ctx or "default").strip("._")
    return (cleaned or "default")[:120]


def subject_from_context(ctx: str) -> str:
    if "::" in (ctx or ""):
        part = ctx.split("::", 1)[0]
        if part in ID_TO_FOLDER:
            return part
    return "sub_entrepreneurship"


def default_subjects_payload():
    def _weeks():
        return [{"id": f"week_{i}", "title": f"Week {i}", "confidence": "amber", "lastReviewed": "", "cycleMask": 0} for i in range(1, 15)]
    def _units():
        return [{"id": f"unit_{i}", "title": f"Unit {i}"} for i in range(1, 7)]
    return {
        "schemaVersion": 2,
        "activeSubjectId": "sub_pom",
        "preferences": {
            "theme": "warm-paper",
            "pdfInvert": False,
            "density": "comfortable",
            "splitRatio": 50,
            "panesSwapped": False
        },
        "templates": [
            {"id": "tpl_university", "name": "University Semester (14 Weeks)", "defaultNoteTemplate": "cornell", "cycleLabels": ["Read", "Notes", "Practice Qs", "Review"]},
            {"id": "tpl_exam_sprint", "name": "Competitive Exam Sprint", "defaultNoteTemplate": "exam-trap", "cycleLabels": ["Read", "Notes", "Practice Qs", "Review"]},
            {"id": "tpl_stem", "name": "STEM Problem-Solving", "defaultNoteTemplate": "formula-defs", "cycleLabels": ["Read", "Notes", "Practice Qs", "Review"]},
            {"id": "tpl_blank", "name": "Self-Study Skill Track (Blank)", "defaultNoteTemplate": "dot-grid", "cycleLabels": ["Read", "Notes", "Practice Qs", "Review"]}
        ],
        "subjects": [
            {"id": "sub_pom", "name": "Production & Operations Management", "code": "DBB3111", "icon": "⚙️", "accent": "#5C7A67", "folder": "01_DBB3111_Production_Operations", "gdriveFolder": "DBB3111 - Modern Production & Operations Management", "weeks": _weeks(), "units": _units(), "weakPoints": []},
            {"id": "sub_entrepreneurship", "name": "Entrepreneurship Development", "code": "DBB3114", "icon": "💡", "accent": "#B87B32", "folder": "02_DBB3114_Entrepreneurship", "gdriveFolder": "DBB3114 - BBA Entrepreneurship", "weeks": _weeks(), "units": _units(), "weakPoints": []},
            {"id": "sub_sbm", "name": "Small Business Management", "code": "DBB3115", "icon": "🏪", "accent": "#3B6E5C", "folder": "03_DBB3115_Small_Business_Management", "gdriveFolder": "DBB3115 - Small Business Management", "weeks": _weeks(), "units": _units(), "weakPoints": []},
            {"id": "sub_consumer_behaviour", "name": "Consumer Behaviour", "code": "DBB3112", "icon": "🛒", "accent": "#7C3AED", "folder": "04_DBB3112_Consumer_Behaviour", "gdriveFolder": "DBB3101 - Consumer Behaviour", "weeks": _weeks(), "units": _units(), "weakPoints": []},
            {"id": "sub_ecommerce", "name": "E-Commerce & Digital Business", "code": "DBB3113", "icon": "🌐", "accent": "#2563EB", "folder": "05_DBB3113_E_Commerce", "gdriveFolder": "DBB3113 - E-Commerce", "weeks": _weeks(), "units": _units(), "weakPoints": []},
            {"id": "sub_business_strategy", "name": "Business Strategy", "code": "DBB2201", "icon": "🎯", "accent": "#D97706", "folder": "06_DBB2201_Business_Strategy", "gdriveFolder": "DBB2201 - Business Strategy", "weeks": _weeks(), "units": _units(), "weakPoints": []},
            {"id": "sub_daily_packs", "name": "Daily Printable Packs (All 6)", "code": "PACKS", "icon": "📦", "accent": "#0F766E", "folder": "07_Daily_Printable_Packs", "gdriveFolder": "MUJ_BBA_Daily_Printable_Packs", "weeks": _weeks(), "units": _units(), "weakPoints": []}
        ]
    }


def load_subjects_json():
    ensure_vault_structure()
    if not os.path.isfile(SUBJECTS_JSON_PATH):
        data = default_subjects_payload()
        atomic_write_bytes(SUBJECTS_JSON_PATH, json.dumps(data, indent=2).encode("utf-8"))
        return data
    try:
        with open(SUBJECTS_JSON_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default_subjects_payload()


def save_subjects_json(data):
    ensure_vault_structure()
    atomic_write_bytes(SUBJECTS_JSON_PATH, json.dumps(data, indent=2).encode("utf-8"))
    # Keep dynamic folder mappings synced
    for s in data.get("subjects", []):
        sid = s.get("id")
        folder = s.get("folder") or re.sub(r"[^A-Za-z0-9_-]", "_", f"{s.get('code','SUB')}_{s.get('name','Subject')}")[:60]
        if sid and folder:
            ID_TO_FOLDER[sid] = folder
            FOLDER_TO_ID[folder] = sid
            os.makedirs(os.path.join(VAULT_DIR, folder), exist_ok=True)
    return data


def create_rolling_zip_backup():
    ensure_vault_structure()
    today = date.today().isoformat()
    zip_name = f"omnistudy-backup-{today}.zip"
    zip_path = os.path.join(BACKUPS_DIR, zip_name)
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        if os.path.isfile(DB_PATH):
            zf.write(DB_PATH, arcname="omnistudy.db")
        if os.path.isfile(SUBJECTS_JSON_PATH):
            zf.write(SUBJECTS_JSON_PATH, arcname="subjects.json")
        for root_dir, _, fnames in os.walk(VAULT_DIR):
            rel_root = os.path.relpath(root_dir, VAULT_DIR)
            if rel_root.startswith("_backups") or rel_root.startswith("_exports"):
                continue
            for fn in fnames:
                if fn.endswith(".meta.json") or fn.endswith(".gazboard"):
                    fp = os.path.join(root_dir, fn)
                    zf.write(fp, arcname=os.path.relpath(fp, VAULT_DIR))
    # Rolling 7-day retention
    zips = sorted([f for f in os.listdir(BACKUPS_DIR) if f.endswith(".zip")])
    while len(zips) > 7:
        old = zips.pop(0)
        try:
            os.remove(os.path.join(BACKUPS_DIR, old))
        except OSError:
            pass
    return zip_name, zips


def run_unified_search(query: str, subject_id: str = "", limit: int = 25):
    q = (query or "").strip().lower()
    if not q:
        return []
    hits = []
    like = f"%{q}%"
    with DB_LOCK:
        conn = get_db()
        try:
            # Notes & stickies
            sql = "SELECT id, subject_id, context_key, title, body, is_pinned FROM notes WHERE (LOWER(title) LIKE ? OR LOWER(body) LIKE ?)"
            params = [like, like]
            if subject_id:
                sql += " AND subject_id = ?"
                params.append(subject_id)
            sql += " LIMIT ?"
            params.append(limit)
            for r in conn.execute(sql, params):
                hits.append({
                    "entityId": r["id"],
                    "entityType": "sticky" if r["is_pinned"] else "note",
                    "title": r["title"] or "Note",
                    "snippet": (r["body"] or "")[:140],
                    "subjectId": r["subject_id"],
                    "weekId": (r["context_key"] or "").split("::")[-1]
                })
            # Flashcards
            sql_fc = "SELECT id, subject_id, context_key, front, back FROM flashcards WHERE (LOWER(front) LIKE ? OR LOWER(back) LIKE ?)"
            p_fc = [like, like]
            if subject_id:
                sql_fc += " AND subject_id = ?"
                p_fc.append(subject_id)
            sql_fc += " LIMIT ?"
            p_fc.append(limit)
            for r in conn.execute(sql_fc, p_fc):
                hits.append({
                    "entityId": r["id"],
                    "entityType": "flashcard",
                    "title": r["front"][:90],
                    "snippet": (r["back"] or "")[:140],
                    "subjectId": r["subject_id"],
                    "weekId": (r["context_key"] or "").split("::")[-1]
                })
            # Mistake Bank
            sql_mb = "SELECT id, subject_id, week_id, prompt, missed_point FROM mistake_bank WHERE resolved = 0 AND (LOWER(prompt) LIKE ? OR LOWER(missed_point) LIKE ?)"
            p_mb = [like, like]
            if subject_id:
                sql_mb += " AND subject_id = ?"
                p_mb.append(subject_id)
            sql_mb += " LIMIT ?"
            p_mb.append(limit)
            for r in conn.execute(sql_mb, p_mb):
                hits.append({
                    "entityId": r["id"],
                    "entityType": "mistake",
                    "title": r["prompt"][:90],
                    "snippet": (r["missed_point"] or "")[:140],
                    "subjectId": r["subject_id"],
                    "weekId": r["week_id"] or ""
                })
        finally:
            conn.close()
    # Also search vault files
    for it in scan_vault():
        if subject_id and it.get("subjectId") != subject_id:
            continue
        if q in (it.get("title", "") + " " + it.get("fileName", "")).lower():
            hits.append({
                "entityId": it["id"],
                "entityType": "file",
                "title": it["title"],
                "snippet": f"{it.get('ext','').upper()} • {it.get('sectionId','')}",
                "subjectId": it["subjectId"],
                "weekId": it["sectionId"],
                "url": it.get("url", "")
            })
    return hits[:limit]


_LAST_GDRIVE_SYNC = 0.0
_GDRIVE_SYNC_LOCK = threading.Lock()


def sync_gdrive_to_vault(force: bool = False):
    """Mirror new/updated files from Google Drive (online API first, G:\\ fallback) into Study_Vault."""
    global _LAST_GDRIVE_SYNC
    now = time.time()
    if not force and (now - _LAST_GDRIVE_SYNC) < 10.0:
        return 0
    if not _GDRIVE_SYNC_LOCK.acquire(blocking=False):
        return 0
    copied = 0
    try:
        _LAST_GDRIVE_SYNC = now
        try:
            used_online, online_copied = gdrive_online_sync.sync_online_to_vault(
                VAULT_DIR, GDRIVE_SUBJECT_FOLDERS, ID_TO_FOLDER
            )
            if used_online:
                return online_copied
        except Exception:
            pass
        if not os.path.isdir(GDRIVE_VAULT_DIR):
            return 0
        for sub_id, g_dir in GDRIVE_SUBJECT_FOLDERS:
            sub_dir = ID_TO_FOLDER.get(sub_id)
            if not sub_dir:
                continue
            g_sub_path = os.path.join(GDRIVE_VAULT_DIR, g_dir)
            if not os.path.isdir(g_sub_path):
                continue
            for root_dir, _, fnames in os.walk(g_sub_path):
                rel_sub = os.path.relpath(root_dir, g_sub_path)
                for fname in sorted(fnames):
                    if fname.startswith(".") or fname.lower() in ("desktop.ini", "thumbs.db") or fname.endswith(".meta.json"):
                        continue
                    src = os.path.join(root_dir, fname)
                    if not os.path.isfile(src):
                        continue
                    hint_text = f"{rel_sub}/{fname}"
                    m = re.search(r"(?:week|unit)[_\s-]*0*(\d+)", hint_text, re.I)
                    wk_num = min(max(int(m.group(1)), 1), 14) if m else 1
                    week_folder = f"Week_{wk_num:02d}"
                    dst_dir = os.path.join(VAULT_DIR, sub_dir, week_folder)
                    os.makedirs(dst_dir, exist_ok=True)
                    dst = os.path.join(dst_dir, fname)
                    try:
                        s_stat = os.stat(src)
                        if os.path.isfile(dst):
                            d_stat = os.stat(dst)
                            # Skip if same size and destination is up-to-date (within 2s)
                            if d_stat.st_size == s_stat.st_size and d_stat.st_mtime >= s_stat.st_mtime - 2.0:
                                continue
                        shutil.copy2(src, dst)
                        copied += 1
                    except OSError:
                        continue
    finally:
        _GDRIVE_SYNC_LOCK.release()
    return copied


def scan_vault():
    ensure_vault_structure()
    sync_gdrive_to_vault()
    items = []
    # Load DB metadata overrides (transcripts, origins, tags, thumbs)
    db_meta = {}
    with DB_LOCK:
        conn = get_db()
        try:
            for row in conn.execute("SELECT * FROM items"):
                db_meta[row["rel_path"]] = dict(row)
        finally:
            conn.close()

    for sub_id, sub_dir in SUBJECT_FOLDERS:
        sub_path = os.path.join(VAULT_DIR, sub_dir)
        if not os.path.isdir(sub_path):
            continue
        for week_name in sorted(os.listdir(sub_path)):
            week_path = os.path.join(sub_path, week_name)
            if not os.path.isdir(week_path) or week_name.startswith("_") or week_name == "boards":
                continue
            sec_id = folder_to_section_id(week_name)
            sec_key = f"{sub_id}::{sec_id}"
            for fname in sorted(os.listdir(week_path)):
                if (
                    fname.startswith(".")
                    or fname.lower() in ("desktop.ini", "thumbs.db")
                    or fname.endswith(".meta.json")
                ):
                    continue
                fpath = os.path.join(week_path, fname)
                if not os.path.isfile(fpath):
                    continue
                stat = os.stat(fpath)
                ext = fname.rsplit(".", 1)[-1].lower() if "." in fname else ""
                cat = classify_ext(ext)
                rel_path = f"{sub_dir}/{week_name}/{fname}"
                url = "/Study_Vault/" + urllib.parse.quote(rel_path)
                title = os.path.splitext(fname)[0].replace("_", " ")

                origin = "manual"
                tags = []
                thumb_url = ""
                meta_path = fpath + ".meta.json"
                if os.path.isfile(meta_path):
                    try:
                        with open(meta_path, "r", encoding="utf-8") as mf:
                            mdata = json.load(mf)
                        origin = mdata.get("origin", origin)
                        tags = mdata.get("tags", tags)
                        if mdata.get("category"):
                            cat = mdata["category"]
                        if mdata.get("title"):
                            title = mdata["title"]
                        if mdata.get("thumbRelPath"):
                            thumb_url = "/Study_Vault/" + urllib.parse.quote(mdata["thumbRelPath"])
                    except Exception:
                        pass

                if rel_path in db_meta:
                    dm = db_meta[rel_path]
                    if origin == "manual" and dm.get("origin"):
                        origin = dm["origin"]
                    if not thumb_url and dm.get("thumb_path"):
                        thumb_url = "/Study_Vault/" + urllib.parse.quote(dm["thumb_path"])

                items.append({
                    "id": "disk::" + rel_path,
                    "sectionKey": sec_key,
                    "subjectId": sub_id,
                    "sectionId": sec_id,
                    "title": title,
                    "fileName": fname,
                    "category": cat,
                    "origin": origin,
                    "tags": tags,
                    "thumbUrl": thumb_url,
                    "ext": ext or cat,
                    "sizeBytes": stat.st_size,
                    "sourceType": "disk",
                    "url": url,
                    "relPath": rel_path,
                    "createdAt": int(stat.st_mtime * 1000),
                    "dateStr": datetime.fromtimestamp(stat.st_mtime).strftime("%b %d"),
                })
    return items


class OmniStudyHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def log_message(self, format, *args):
        pass

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def send_json(self, code: int, payload: dict):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def send_file_direct(self, file_path: str):
        if not os.path.isfile(file_path):
            self.send_error(404, "File not found")
            return
        ctype, _ = mimetypes.guess_type(file_path)
        if file_path.endswith(".js") or file_path.endswith(".mjs"):
            ctype = "application/javascript; charset=utf-8"
        elif file_path.endswith(".css"):
            ctype = "text/css; charset=utf-8"
        elif file_path.endswith(".html"):
            ctype = "text/html; charset=utf-8"
        with open(file_path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def read_json_body(self, max_bytes: int = 32 * 1024 * 1024) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length > max_bytes:
            raise ValueError("Payload too large")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def serve_mounted_dir(self, prefix: str, root_dir: str, rel_subpath: str):
        clean = urllib.parse.unquote(rel_subpath).split("?", 1)[0].lstrip("/")
        if not clean:
            clean = "index.html"
        target = os.path.realpath(os.path.join(root_dir, clean))
        root_real = os.path.realpath(root_dir)
        if not target.startswith(root_real + os.sep) and target != root_real:
            self.send_error(403, "Forbidden")
            return
        if os.path.isdir(target):
            target = os.path.join(target, "index.html")
        self.send_file_direct(target)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)

        # --- Mounted Static Apps ---
        if parsed.path == "/api/health":
            zips = sorted([f for f in os.listdir(BACKUPS_DIR) if f.endswith(".zip")]) if os.path.isdir(BACKUPS_DIR) else []
            self.send_json(200, {
                "ok": True,
                "db": "wal",
                "fts5": FTS5_ENABLED,
                "lastBackup": zips[-1] if zips else "",
                "uptimeSec": int(time.time() - SERVER_START_TIME)
            })
            return

        if parsed.path == "/api/subjects":
            self.send_json(200, {"ok": True, **load_subjects_json()})
            return

        if parsed.path == "/api/drive/status":
            self.send_json(200, {"ok": True, **gdrive_online_sync.get_status(VAULT_DIR)})
            return

        if parsed.path == "/api/drive/oauth/start":
            try:
                auth_url = gdrive_online_sync.build_auth_url(VAULT_DIR, PORT)
                self.send_json(200, {"ok": True, "authUrl": auth_url})
            except Exception as exc:
                self.send_json(400, {"ok": False, "error": str(exc)})
            return

        if parsed.path == "/api/drive/oauth/callback":
            code = qs.get("code", [""])[0]
            state = qs.get("state", [""])[0]
            err = qs.get("error", [""])[0]
            if err or not code:
                html = f"<html><body style='font-family:sans-serif;padding:40px;'><h2>Google Drive Connection Cancelled</h2><p>{err or 'Missing auth code'}</p></body></html>"
                self.send_bytes(400, "text/html; charset=utf-8", html.encode("utf-8"))
                return
            try:
                info = gdrive_online_sync.complete_oauth_callback(VAULT_DIR, PORT, code, state)
                email = info.get("email") or "Google Account"
                html = (
                    "<html><body style='font-family:sans-serif;padding:40px;background:#0f172a;color:#f8fafc;'>"
                    "<h2>&#10004; Google Drive Connected</h2>"
                    f"<p>Signed in as <b>{email}</b>. You can close this tab and return to Omni Study 2.</p>"
                    "<script>setTimeout(()=>window.close(), 1500);</script>"
                    "</body></html>"
                )
                self.send_bytes(200, "text/html; charset=utf-8", html.encode("utf-8"))
            except Exception as exc:
                html = f"<html><body style='font-family:sans-serif;padding:40px;'><h2>OAuth Error</h2><p>{exc}</p></body></html>"
                self.send_bytes(500, "text/html; charset=utf-8", html.encode("utf-8"))
            return

        if parsed.path == "/api/search":
            q = qs.get("q", [""])[0]
            sub_id = qs.get("subjectId", [""])[0]
            limit = int(qs.get("limit", ["25"])[0] or 25)
            self.send_json(200, {"ok": True, "hits": run_unified_search(q, sub_id, limit)})
            return

        if parsed.path == "/api/resources/meta":
            with DB_LOCK:
                conn = get_db()
                try:
                    rows = [dict(r) for r in conn.execute("SELECT * FROM resource_meta")]
                finally:
                    conn.close()
            self.send_json(200, {"ok": True, "meta": {r["resource_id"]: r for r in rows}})
            return

        if parsed.path == "/api/mistakes":
            sub_id = qs.get("subjectId", [""])[0]
            with DB_LOCK:
                conn = get_db()
                try:
                    sql = "SELECT * FROM mistake_bank"
                    params = []
                    if sub_id:
                        sql += " WHERE subject_id = ?"
                        params.append(sub_id)
                    sql += " ORDER BY resolved ASC, lapses DESC, last_seen_at DESC"
                    rows = [dict(r) for r in conn.execute(sql, params)]
                finally:
                    conn.close()
            self.send_json(200, {"ok": True, "mistakes": rows})
            return

        if parsed.path == "/api/sessions":
            sub_id = qs.get("subjectId", [""])[0]
            with DB_LOCK:
                conn = get_db()
                try:
                    sql = "SELECT * FROM study_sessions"
                    params = []
                    if sub_id:
                        sql += " WHERE subject_id = ?"
                        params.append(sub_id)
                    sql += " ORDER BY started_at DESC LIMIT 500"
                    rows = [dict(r) for r in conn.execute(sql, params)]
                finally:
                    conn.close()
            heatmap = {}
            for r in rows:
                dk = r.get("date_key", "")
                heatmap[dk] = heatmap.get(dk, 0) + int(r.get("minutes", 0))
            self.send_json(200, {"ok": True, "sessions": rows, "heatmap": heatmap})
            return

        if parsed.path == "/api/mastery-runs":
            sub_id = qs.get("subjectId", [""])[0]
            with DB_LOCK:
                conn = get_db()
                try:
                    sql = "SELECT * FROM mastery_runs"
                    params = []
                    if sub_id:
                        sql += " WHERE subject_id = ?"
                        params.append(sub_id)
                    sql += " ORDER BY created_at DESC LIMIT 100"
                    rows = [dict(r) for r in conn.execute(sql, params)]
                finally:
                    conn.close()
            self.send_json(200, {"ok": True, "runs": rows})
            return

        if parsed.path == "/api/export/subject-pack":
            sub_id = qs.get("subjectId", ["sub_pom"])[0]
            sub_dir = ID_TO_FOLDER.get(sub_id)
            if not sub_dir:
                self.send_json(404, {"ok": False, "error": "Subject not found"})
                return
            pack_path = os.path.join(EXPORTS_DIR, f"{sub_dir}_pack.zip")
            os.makedirs(EXPORTS_DIR, exist_ok=True)
            sub_root = os.path.join(VAULT_DIR, sub_dir)
            with zipfile.ZipFile(pack_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                if os.path.isdir(sub_root):
                    for r_dir, _, fns in os.walk(sub_root):
                        for fn in fns:
                            fp = os.path.join(r_dir, fn)
                            zf.write(fp, arcname=os.path.relpath(fp, VAULT_DIR))
            self.send_file_direct(pack_path)
            return

        if parsed.path == "/gazboard":
            self.send_response(302)
            self.send_header("Location", "/gazboard/")
            self.end_headers()
            return
        if parsed.path.startswith("/gazboard/"):
            rel = parsed.path[len("/gazboard/"):]
            self.serve_mounted_dir("/gazboard/", GAZBOARD_DIR, rel)
            return

        if parsed.path == "/studios/dbb3111" or parsed.path == "/studios/dbb3111/" or parsed.path == "/studios/dbb3111/index.html":
            self.send_file_direct(DBB3111_STANDALONE)
            return

        if parsed.path == "/studios/dbb3117" or parsed.path == "/studios/dbb3117/" or parsed.path == "/studios/dbb3117/index.html":
            self.send_file_direct(DBB3117_STANDALONE)
            return

        if parsed.path == "/studios/dbb3114":
            self.send_response(302)
            self.send_header("Location", "/studios/dbb3114/")
            self.end_headers()
            return

        # DBB3114 embedded API routes
        if parsed.path == "/studios/dbb3114/api/health":
            state_file = os.path.join(DBB3114_DIR, "sync", "dbb3114-progress.json")
            self.send_json(200, {
                "ok": True,
                "port": PORT,
                "app": "DBB3114 via OmniStudy Hub",
                "stateExists": os.path.isfile(state_file),
            })
            return

        if parsed.path == "/studios/dbb3114/api/state":
            state_file = os.path.join(DBB3114_DIR, "sync", "dbb3114-progress.json")
            if not os.path.isfile(state_file):
                self.send_json(200, {"ok": True, "exists": False, "state": None})
                return
            with open(state_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            self.send_json(200, {"ok": True, "exists": True, "state": data})
            return

        if parsed.path == "/studios/dbb3114/api/audio-list":
            audio_dir = os.path.join(DBB3114_DIR, "sync", "audio")
            os.makedirs(audio_dir, exist_ok=True)
            items = []
            for p in sorted(Path(audio_dir).iterdir(), key=lambda f: f.stat().st_mtime, reverse=True):
                if p.is_file() and p.suffix.lower() in (".webm", ".wav", ".mp3", ".m4a", ".ogg"):
                    st = p.stat()
                    items.append({
                        "filename": p.name,
                        "relPath": f"sync/audio/{p.name}",
                        "url": f"/studios/dbb3114/sync/audio/{p.name}",
                        "sizeBytes": st.st_size,
                        "modifiedAt": int(st.st_mtime * 1000),
                    })
            self.send_json(200, {"ok": True, "items": items})
            return

        if parsed.path == "/studios/dbb3114/standalone.html":
            self.send_file_direct(DBB3114_STANDALONE)
            return

        if parsed.path.startswith("/GDrive_Vault/"):
            rel = urllib.parse.unquote(parsed.path[len("/GDrive_Vault/"):])
            self.serve_mounted_dir("/GDrive_Vault/", GDRIVE_VAULT_DIR, rel)
            return

        if parsed.path.startswith("/studios/dbb3114/"):
            rel = parsed.path[len("/studios/dbb3114/"):]
            self.serve_mounted_dir("/studios/dbb3114/", DBB3114_DIR, rel)
            return

        # --- Studio Discovery ---
        if parsed.path == "/api/studios":
            studios = []
            if os.path.isfile(DBB3111_STANDALONE):
                studios.append({
                    "id": "dbb3111",
                    "code": "DBB3111",
                    "name": "Production & Operations Study Studio (Full Subject)",
                    "subjectId": "sub_pom",
                    "url": "/studios/dbb3111/index.html",
                })
            if os.path.isdir(DBB3114_DIR):
                studios.append({
                    "id": "dbb3114",
                    "code": "DBB3114",
                    "name": "Entrepreneurship Study Studio (14 Units)",
                    "subjectId": "sub_entrepreneurship",
                    "url": "/studios/dbb3114/index.html",
                    "standaloneUrl": "/studios/dbb3114/standalone.html",
                })
            if os.path.isfile(DBB3117_STANDALONE):
                studios.append({
                    "id": "dbb3117",
                    "code": "DBB3117",
                    "name": "e-Commerce Study Studio (14 Units)",
                    "subjectId": "sub_ecommerce",
                    "url": "/studios/dbb3117/index.html",
                })
            self.send_json(200, {"ok": True, "studios": studios})
            return

        # --- Vault APIs ---
        if parsed.path == "/api/vault/status":
            ensure_vault_structure()
            self.send_json(200, {
                "ok": True,
                "vaultDir": VAULT_DIR,
                "gazboardReady": os.path.isfile(os.path.join(GAZBOARD_DIR, "index.html")),
                "subjects": [{"id": k, "dir": v} for k, v in SUBJECT_FOLDERS],
            })
            return

        if parsed.path == "/api/vault/scan":
            items = scan_vault()
            self.send_json(200, {"ok": True, "vaultDir": VAULT_DIR, "items": items})
            return

        # --- GazBoard APIs ---
        if parsed.path == "/api/board":
            ctx = qs.get("id", ["default"])[0]
            safe_id = sanitize_context_id(ctx)
            sub_id = subject_from_context(ctx)
            sub_dir = ID_TO_FOLDER.get(sub_id, SUBJECT_FOLDERS[1][1])
            board_rel = f"{sub_dir}/boards/{safe_id}.gazboard"
            board_path = os.path.join(VAULT_DIR, board_rel)
            if not os.path.isfile(board_path):
                self.send_json(200, {"ok": True, "exists": False, "id": safe_id, "contextKey": ctx, "data": None})
                return
            with open(board_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            thumb_rel = f"{sub_dir}/boards/{safe_id}.png"
            thumb_url = f"/Study_Vault/{urllib.parse.quote(thumb_rel)}" if os.path.isfile(os.path.join(VAULT_DIR, thumb_rel)) else ""
            self.send_json(200, {"ok": True, "exists": True, "id": safe_id, "contextKey": ctx, "data": data, "thumbUrl": thumb_url})
            return

        # --- Notes & Pinned Sticky Notes APIs ---
        if parsed.path == "/api/notes":
            ctx = qs.get("context_key", [None])[0]
            pinned_only = qs.get("pinned", [None])[0]
            with DB_LOCK:
                conn = get_db()
                try:
                    sql = "SELECT * FROM notes WHERE 1=1"
                    params = []
                    if ctx:
                        sql += " AND context_key = ?"
                        params.append(ctx)
                    if pinned_only in ("1", "true"):
                        sql += " AND is_pinned = 1"
                    sql += " ORDER BY is_pinned DESC, pin_order ASC, updated_at DESC"
                    rows = [dict(r) for r in conn.execute(sql, params)]
                finally:
                    conn.close()
            for r in rows:
                r["tags"] = json.loads(r.pop("tags_json", "[]") or "[]")
            self.send_json(200, {"ok": True, "notes": rows})
            return

        # --- Spinning Wheel Unified Feed ---
        if parsed.path == "/api/wheel":
            ctx = qs.get("context_key", [None])[0]
            sub = qs.get("subject_id", [None])[0]
            flt = qs.get("filter", ["all"])[0]
            cards = []
            with DB_LOCK:
                conn = get_db()
                try:
                    if flt in ("all", "notes", "pinned"):
                        sql = "SELECT * FROM notes WHERE 1=1"
                        params = []
                        if flt == "pinned":
                            sql += " AND is_pinned = 1"
                        if ctx:
                            sql += " AND context_key = ?"
                            params.append(ctx)
                        elif sub:
                            sql += " AND subject_id = ?"
                            params.append(sub)
                        sql += " ORDER BY updated_at DESC LIMIT 80"
                        for r in conn.execute(sql, params):
                            cards.append({
                                "id": r["id"],
                                "kind": "sticky" if r["is_pinned"] else "note",
                                "title": r["title"],
                                "body": r["body"],
                                "contextKey": r["context_key"],
                                "subjectId": r["subject_id"],
                                "color": r["pin_color"],
                                "isPinned": bool(r["is_pinned"]),
                                "tags": json.loads(r["tags_json"] or "[]"),
                                "updatedAt": r["updated_at"],
                            })

                    if flt in ("all", "boards"):
                        sql = "SELECT * FROM boards WHERE 1=1"
                        params = []
                        if ctx:
                            sql += " AND context_key = ?"
                            params.append(ctx)
                        elif sub:
                            sql += " AND subject_id = ?"
                            params.append(sub)
                        sql += " ORDER BY updated_at DESC LIMIT 40"
                        for r in conn.execute(sql, params):
                            cards.append({
                                "id": "board::" + r["id"],
                                "kind": "board",
                                "title": "Whiteboard: " + r["context_key"],
                                "body": "GazBoard infinite canvas snapshot",
                                "contextKey": r["context_key"],
                                "subjectId": r["subject_id"],
                                "thumbUrl": "/Study_Vault/" + urllib.parse.quote(r["thumb_path"]) if r["thumb_path"] else "",
                                "updatedAt": r["updated_at"],
                            })

                    if flt in ("all", "bookmarks"):
                        for r in conn.execute("SELECT * FROM media_bookmarks ORDER BY created_at DESC LIMIT 40"):
                            cards.append({
                                "id": r["id"],
                                "kind": "bookmark",
                                "title": r["label"],
                                "body": f"Timestamp {int(r['time_sec'] // 60):02d}:{int(r['time_sec'] % 60):02d}",
                                "contextKey": r["context_key"],
                                "itemId": r["item_id"],
                                "timeSec": r["time_sec"],
                                "updatedAt": r["created_at"],
                            })
                finally:
                    conn.close()
            self.send_json(200, {"ok": True, "cards": cards})
            return

        # --- Unified Search ---
        if parsed.path == "/api/search":
            q = (qs.get("q", [""])[0] or "").strip().lower()
            results = []
            if q:
                with DB_LOCK:
                    conn = get_db()
                    try:
                        like = f"%{q}%"
                        for r in conn.execute(
                            "SELECT id, context_key, subject_id, title, body, is_pinned FROM notes WHERE lower(title) LIKE ? OR lower(body) LIKE ? OR lower(tags_json) LIKE ? LIMIT 40",
                            (like, like, like),
                        ):
                            results.append({
                                "kind": "sticky" if r["is_pinned"] else "note",
                                "id": r["id"],
                                "title": r["title"],
                                "snippet": r["body"][:160],
                                "contextKey": r["context_key"],
                                "subjectId": r["subject_id"],
                            })
                        for r in conn.execute(
                            "SELECT id, subject_id, week_or_unit, title, rel_path, transcript_text FROM items WHERE lower(title) LIKE ? OR lower(transcript_text) LIKE ? OR lower(tags_json) LIKE ? LIMIT 40",
                            (like, like, like),
                        ):
                            results.append({
                                "kind": "item",
                                "id": r["id"],
                                "title": r["title"],
                                "snippet": (r["transcript_text"] or r["rel_path"])[:160],
                                "contextKey": f"{r['subject_id']}::{r['week_or_unit']}",
                                "subjectId": r["subject_id"],
                            })
                    finally:
                        conn.close()
                # Also match live vault filenames not yet in items table
                seen_titles = {x["title"].lower() for x in results}
                for it in scan_vault():
                    if q in it["title"].lower() or q in it["fileName"].lower():
                        if it["title"].lower() not in seen_titles:
                            results.append({
                                "kind": it["category"],
                                "id": it["id"],
                                "title": it["title"],
                                "snippet": it["relPath"],
                                "contextKey": it["sectionKey"],
                                "subjectId": it["subjectId"],
                                "url": it["url"],
                            })
            self.send_json(200, {"ok": True, "query": q, "results": results})
            return

        if parsed.path == "/api/bookmarks":
            item_id = qs.get("item_id", [None])[0]
            with DB_LOCK:
                conn = get_db()
                try:
                    if item_id:
                        rows = [dict(r) for r in conn.execute("SELECT * FROM media_bookmarks WHERE item_id = ? ORDER BY time_sec ASC", (item_id,))]
                    else:
                        rows = [dict(r) for r in conn.execute("SELECT * FROM media_bookmarks ORDER BY created_at DESC LIMIT 100")]
                finally:
                    conn.close()
            self.send_json(200, {"ok": True, "bookmarks": rows})
            return

        if parsed.path == "/api/notebooklm":
            sub_id = qs.get("subject_id", [None])[0]
            with DB_LOCK:
                conn = get_db()
                try:
                    if sub_id:
                        row = conn.execute("SELECT * FROM notebooklm_links WHERE subject_id=?", (sub_id,)).fetchone()
                        self.send_json(200, {"ok": True, "link": dict(row) if row else None})
                    else:
                        rows = [dict(r) for r in conn.execute("SELECT * FROM notebooklm_links ORDER BY subject_id ASC")]
                        self.send_json(200, {"ok": True, "links": rows})
                finally:
                    conn.close()
            return

        if parsed.path == "/api/flashcards":
            sub_id = qs.get("subject_id", [None])[0]
            ctx = qs.get("context_key", [None])[0]
            with DB_LOCK:
                conn = get_db()
                try:
                    sql = "SELECT * FROM flashcards WHERE 1=1"
                    params = []
                    if sub_id:
                        sql += " AND subject_id=?"
                        params.append(sub_id)
                    if ctx:
                        sql += " AND context_key=?"
                        params.append(ctx)
                    sql += " ORDER BY created_at DESC"
                    rows = [dict(r) for r in conn.execute(sql, params)]
                finally:
                    conn.close()
            self.send_json(200, {"ok": True, "flashcards": rows})
            return

        if parsed.path == "/api/backups":
            ensure_vault_structure()
            files = []
            for fname in sorted(os.listdir(BACKUPS_DIR), reverse=True):
                fpath = os.path.join(BACKUPS_DIR, fname)
                if os.path.isfile(fpath) and fname.endswith(".db"):
                    st = os.stat(fpath)
                    files.append({
                        "filename": fname,
                        "sizeBytes": st.st_size,
                        "modifiedAt": int(st.st_mtime * 1000),
                    })
            self.send_json(200, {"ok": True, "backups": files})
            return

        # Support Range requests for smooth MP4/MP3 seeking
        range_header = self.headers.get("Range")
        if range_header and (parsed.path.startswith("/Study_Vault/") or parsed.path.endswith((".mp4", ".webm", ".mp3", ".wav", ".m4a"))):
            local_path = self.translate_path(parsed.path)
            if os.path.isfile(local_path):
                self.serve_range_file(local_path, range_header)
                return

        super().do_GET()

    def serve_range_file(self, local_path: str, range_header: str):
        file_size = os.path.getsize(local_path)
        m = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
        if not m:
            return super().do_GET()
        start = int(m.group(1)) if m.group(1) else 0
        end = int(m.group(2)) if m.group(2) else file_size - 1
        end = min(end, file_size - 1)
        if start > end or start >= file_size:
            self.send_error(416, "Requested Range Not Satisfiable")
            return

        ctype, _ = mimetypes.guess_type(local_path)
        length = end - start + 1
        self.send_response(206)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.send_header("Content-Length", str(length))
        self.end_headers()

        with open(local_path, "rb") as f:
            f.seek(start)
            remaining = length
            while remaining > 0:
                chunk = f.read(min(65536, remaining))
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    break
                remaining -= len(chunk)

    def do_PUT(self):
        self.do_POST()

    def do_PATCH(self):
        self.do_POST()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        try:
            # --- DBB3114 embedded state sync ---
            if parsed.path == "/studios/dbb3114/api/state":
                body = self.read_json_body()
                state_obj = body.get("state") if isinstance(body, dict) and "state" in body and len(body) <= 3 else body
                encoded = json.dumps(state_obj, ensure_ascii=False, indent=2).encode("utf-8")
                sync_dir = Path(DBB3114_DIR) / "sync"
                atomic_write_bytes(sync_dir / "dbb3114-progress.json", encoded)
                today = date.today().isoformat()
                atomic_write_bytes(sync_dir / "backups" / f"dbb3114-{today}.json", encoded)
                # Mirror to Study_Vault
                vault_sync = Path(VAULT_DIR) / "02_DBB3114_Entrepreneurship" / "_studio_sync"
                atomic_write_bytes(vault_sync / "dbb3114-progress.json", encoded)
                self.send_json(200, {"ok": True, "bytes": len(encoded), "backupDate": today})
                return

            # --- GazBoard Save ---
            if parsed.path == "/api/board":
                ctx = qs.get("id", ["default"])[0]
                body = self.read_json_body()
                ctx = body.get("contextKey") or ctx
                safe_id = sanitize_context_id(ctx)
                sub_id = body.get("subjectId") or subject_from_context(ctx)
                sub_dir = ID_TO_FOLDER.get(sub_id, SUBJECT_FOLDERS[1][1])
                board_rel = f"{sub_dir}/boards/{safe_id}.gazboard"
                board_path = os.path.join(VAULT_DIR, board_rel)
                board_data = body.get("data") if "data" in body else body
                atomic_write_bytes(board_path, json.dumps(board_data, ensure_ascii=False).encode("utf-8"))

                thumb_rel = ""
                thumb_b64 = body.get("thumbPng") or ""
                if thumb_b64.startswith("data:image/png;base64,"):
                    raw_png = base64.b64decode(thumb_b64.split(",", 1)[1])
                    thumb_rel = f"{sub_dir}/boards/{safe_id}.png"
                    atomic_write_bytes(os.path.join(VAULT_DIR, thumb_rel), raw_png)

                now_ms = int(time.time() * 1000)
                with DB_LOCK:
                    conn = get_db()
                    try:
                        conn.execute(
                            """
                            INSERT INTO boards (id, context_key, subject_id, rel_path, thumb_path, updated_at)
                            VALUES (?, ?, ?, ?, ?, ?)
                            ON CONFLICT(id) DO UPDATE SET
                                context_key=excluded.context_key,
                                subject_id=excluded.subject_id,
                                rel_path=excluded.rel_path,
                                thumb_path=CASE WHEN excluded.thumb_path != '' THEN excluded.thumb_path ELSE boards.thumb_path END,
                                updated_at=excluded.updated_at
                            """,
                            (safe_id, ctx, sub_id, board_rel, thumb_rel, now_ms),
                        )
                        conn.commit()
                    finally:
                        conn.close()
                maybe_daily_backup()
                self.send_json(200, {"ok": True, "id": safe_id, "relPath": board_rel, "thumbUrl": f"/Study_Vault/{urllib.parse.quote(thumb_rel)}" if thumb_rel else ""})
                return

            # --- Notes Upsert / Pin / Delete ---
            if parsed.path == "/api/notes":
                body = self.read_json_body()
                now_ms = int(time.time() * 1000)
                nid = body.get("id") or f"note_{now_ms}"
                ctx = body.get("context_key") or body.get("contextKey") or "sub_entrepreneurship::week_1"
                sub_id = body.get("subject_id") or body.get("subjectId") or subject_from_context(ctx)
                unit_item = body.get("unit_or_item_id") or ""
                title = (body.get("title") or "Untitled Note").strip()
                text = body.get("body") or ""
                tags_json = json.dumps(body.get("tags") or [])
                is_pinned = 1 if body.get("is_pinned") else 0
                pin_color = body.get("pin_color") or "yellow"
                pin_order = int(body.get("pin_order") or 0)

                with DB_LOCK:
                    conn = get_db()
                    try:
                        conn.execute(
                            """
                            INSERT INTO notes (id, context_key, subject_id, unit_or_item_id, title, body, tags_json, is_pinned, pin_color, pin_order, updated_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            ON CONFLICT(id) DO UPDATE SET
                                context_key=excluded.context_key,
                                subject_id=excluded.subject_id,
                                title=excluded.title,
                                body=excluded.body,
                                tags_json=excluded.tags_json,
                                is_pinned=excluded.is_pinned,
                                pin_color=excluded.pin_color,
                                pin_order=excluded.pin_order,
                                updated_at=excluded.updated_at
                            """,
                            (nid, ctx, sub_id, unit_item, title, text, tags_json, is_pinned, pin_color, pin_order, now_ms),
                        )
                        conn.commit()
                    finally:
                        conn.close()
                maybe_daily_backup()
                self.send_json(200, {"ok": True, "id": nid, "updated_at": now_ms})
                return

            if parsed.path == "/api/notes/pin":
                body = self.read_json_body()
                nid = body.get("id")
                if not nid:
                    self.send_json(400, {"ok": False, "error": "Missing note id"})
                    return
                is_pinned = 1 if body.get("is_pinned", True) else 0
                pin_color = body.get("pin_color") or "yellow"
                now_ms = int(time.time() * 1000)
                with DB_LOCK:
                    conn = get_db()
                    try:
                        conn.execute(
                            "UPDATE notes SET is_pinned=?, pin_color=?, updated_at=? WHERE id=?",
                            (is_pinned, pin_color, now_ms, nid),
                        )
                        conn.commit()
                    finally:
                        conn.close()
                self.send_json(200, {"ok": True, "id": nid, "is_pinned": is_pinned})
                return

            if parsed.path == "/api/notes/delete":
                body = self.read_json_body()
                nid = body.get("id")
                with DB_LOCK:
                    conn = get_db()
                    try:
                        conn.execute("DELETE FROM notes WHERE id=?", (nid,))
                        conn.commit()
                    finally:
                        conn.close()
                self.send_json(200, {"ok": True})
                return

            # --- Media Bookmarks ---
            if parsed.path == "/api/bookmarks":
                body = self.read_json_body()
                now_ms = int(time.time() * 1000)
                bid = body.get("id") or f"bm_{now_ms}"
                with DB_LOCK:
                    conn = get_db()
                    try:
                        conn.execute(
                            "INSERT OR REPLACE INTO media_bookmarks (id, item_id, context_key, time_sec, label, note_id, board_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                            (
                                bid,
                                body.get("item_id", ""),
                                body.get("context_key", ""),
                                float(body.get("time_sec", 0)),
                                body.get("label", "Bookmark"),
                                body.get("note_id", ""),
                                body.get("board_id", ""),
                                now_ms,
                            ),
                        )
                        conn.commit()
                    finally:
                        conn.close()
                self.send_json(200, {"ok": True, "id": bid})
                return

            # --- NotebookLM Persistent Subject Links ---
            if parsed.path == "/api/notebooklm":
                body = self.read_json_body()
                sub_id = body.get("subject_id") or "sub_entrepreneurship"
                url = (body.get("notebook_url") or "").strip()
                tmpl = (body.get("prompt_template") or "").strip()
                now_ms = int(time.time() * 1000)
                with DB_LOCK:
                    conn = get_db()
                    try:
                        conn.execute(
                            """
                            INSERT INTO notebooklm_links (subject_id, notebook_url, prompt_template, updated_at)
                            VALUES (?, ?, ?, ?)
                            ON CONFLICT(subject_id) DO UPDATE SET
                                notebook_url=excluded.notebook_url,
                                prompt_template=excluded.prompt_template,
                                updated_at=excluded.updated_at
                            """,
                            (sub_id, url, tmpl, now_ms),
                        )
                        conn.commit()
                    finally:
                        conn.close()
                self.send_json(200, {"ok": True, "subject_id": sub_id, "notebook_url": url})
                return

            # --- Flashcards (Supports Video/Audio Timestamp Clips) ---
            if parsed.path == "/api/flashcards":
                body = self.read_json_body()
                now_ms = int(time.time() * 1000)
                fid = body.get("id") or f"fc_{now_ms}"
                with DB_LOCK:
                    conn = get_db()
                    try:
                        conn.execute(
                            """
                            INSERT OR REPLACE INTO flashcards
                            (id, subject_id, context_key, front, back, source_note_id, media_url, media_type, time_sec, created_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                fid,
                                body.get("subject_id", "sub_entrepreneurship"),
                                body.get("context_key", ""),
                                body.get("front", ""),
                                body.get("back", ""),
                                body.get("source_note_id", ""),
                                body.get("media_url", ""),
                                body.get("media_type", ""),
                                float(body.get("time_sec") or 0),
                                now_ms,
                            ),
                        )
                        conn.commit()
                    finally:
                        conn.close()
                self.send_json(200, {"ok": True, "id": fid})
                return

            if parsed.path == "/api/flashcards/delete":
                body = self.read_json_body()
                fid = body.get("id")
                with DB_LOCK:
                    conn = get_db()
                    try:
                        conn.execute("DELETE FROM flashcards WHERE id=?", (fid,))
                        conn.commit()
                    finally:
                        conn.close()
                self.send_json(200, {"ok": True})
                return

            # --- Restore Backup ---
            if parsed.path == "/api/backups/restore":
                body = self.read_json_body()
                fname = os.path.basename(body.get("filename", ""))
                src = os.path.join(BACKUPS_DIR, fname)
                if not os.path.isfile(src):
                    self.send_json(404, {"ok": False, "error": "Backup file not found"})
                    return
                with DB_LOCK:
                    shutil.copy2(src, DB_PATH)
                self.send_json(200, {"ok": True, "restored": fname})
                return

            # --- Export Revision Packet ---
            if parsed.path == "/api/export-revision":
                body = self.read_json_body()
                sub_filter = body.get("subject_id")
                with DB_LOCK:
                    conn = get_db()
                    try:
                        if sub_filter:
                            notes = [dict(r) for r in conn.execute("SELECT * FROM notes WHERE subject_id=? ORDER BY is_pinned DESC, updated_at DESC", (sub_filter,))]
                            boards = [dict(r) for r in conn.execute("SELECT * FROM boards WHERE subject_id=? ORDER BY updated_at DESC", (sub_filter,))]
                        else:
                            notes = [dict(r) for r in conn.execute("SELECT * FROM notes ORDER BY is_pinned DESC, updated_at DESC")]
                            boards = [dict(r) for r in conn.execute("SELECT * FROM boards ORDER BY updated_at DESC")]
                    finally:
                        conn.close()
                stamp = datetime.now().strftime("%Y-%m-%d_%H%M")
                md_lines = [f"# OmniStudy 2.0 Revision Packet ({stamp})\n"]
                for n in notes:
                    pin_tag = " [PINNED]" if n["is_pinned"] else ""
                    md_lines.append(f"## {n['title']}{pin_tag}\n*Context: {n['context_key']}*\n\n{n['body']}\n\n---\n")
                for b in boards:
                    md_lines.append(f"### Whiteboard: {b['context_key']}\nFile: `{b['rel_path']}`\n\n")
                md_name = f"Revision_Packet_{stamp}.md"
                atomic_write_bytes(os.path.join(EXPORTS_DIR, md_name), "\n".join(md_lines).encode("utf-8"))
                self.send_json(200, {"ok": True, "filename": md_name, "url": f"/Study_Vault/_exports/{md_name}", "noteCount": len(notes), "boardCount": len(boards)})
                return

            # --- Existing Vault Endpoints ---
            if parsed.path == "/api/vault/open-folder":
                body = self.read_json_body()
                sub_id = body.get("subjectId", "sub_pom")
                sec_id = body.get("sectionId", "week_1")
                sub_dir = ID_TO_FOLDER.get(sub_id)
                if sub_dir:
                    target = os.path.join(VAULT_DIR, sub_dir, section_id_to_folder(sec_id))
                else:
                    target = VAULT_DIR
                os.makedirs(target, exist_ok=True)
                if sys.platform.startswith("win"):
                    os.startfile(target)
                self.send_json(200, {"ok": True, "opened": target})
                return

            if parsed.path == "/api/vault/upload":
                sub_id = qs.get("subjectId", ["sub_pom"])[0]
                sec_id = qs.get("sectionId", ["week_1"])[0]
                origin = qs.get("origin", ["manual"])[0]
                raw_name = qs.get("filename", ["file.bin"])[0]
                fname = os.path.basename(raw_name.replace("\\", "/")) or "file.bin"
                fname = re.sub(r'[<>:"/\\|?*]', "_", fname)
                sub_dir = ID_TO_FOLDER.get(sub_id, SUBJECT_FOLDERS[0][1])
                week_dir = section_id_to_folder(sec_id)
                dest_dir = os.path.join(VAULT_DIR, sub_dir, week_dir)
                os.makedirs(dest_dir, exist_ok=True)
                dest_path = os.path.join(dest_dir, fname)

                length = int(self.headers.get("Content-Length", "0") or "0")
                with open(dest_path, "wb") as f:
                    remaining = length
                    while remaining > 0:
                        chunk = self.rfile.read(min(65536, remaining))
                        if not chunk:
                            break
                        f.write(chunk)
                        remaining -= len(chunk)

                if origin != "manual":
                    meta = {"origin": origin, "uploadedAt": int(time.time() * 1000)}
                    atomic_write_bytes(dest_path + ".meta.json", json.dumps(meta).encode("utf-8"))

                self.send_json(200, {"ok": True, "relPath": f"{sub_dir}/{week_dir}/{fname}"})
                return

            if parsed.path == "/api/vault/move":
                body = self.read_json_body()
                src = safe_vault_path(body.get("relPath", ""))
                if not os.path.isfile(src):
                    self.send_json(404, {"ok": False, "error": "Source file not found"})
                    return
                sub_dir = ID_TO_FOLDER.get(body.get("targetSubjectId", "sub_pom"), SUBJECT_FOLDERS[0][1])
                week_dir = section_id_to_folder(body.get("targetSectionId", "week_1"))
                dest_dir = os.path.join(VAULT_DIR, sub_dir, week_dir)
                os.makedirs(dest_dir, exist_ok=True)
                dest = os.path.join(dest_dir, os.path.basename(src))
                shutil.move(src, dest)
                if os.path.isfile(src + ".meta.json"):
                    shutil.move(src + ".meta.json", dest + ".meta.json")
                self.send_json(200, {"ok": True, "relPath": f"{sub_dir}/{week_dir}/{os.path.basename(src)}"})
                return

            if parsed.path == "/api/vault/delete":
                body = self.read_json_body()
                target = safe_vault_path(body.get("relPath", ""))
                if os.path.isfile(target):
                    os.remove(target)
                if os.path.isfile(target + ".meta.json"):
                    os.remove(target + ".meta.json")
                self.send_json(200, {"ok": True})
                return

            if parsed.path == "/api/subjects":
                body = self.read_json_body()
                saved = save_subjects_json(body)
                self.send_json(200, {"ok": True, **saved})
                return

            if parsed.path == "/api/drive/client":
                body = self.read_json_body()
                try:
                    res = gdrive_online_sync.save_client_config(VAULT_DIR, str(body.get("json") or ""))
                    self.send_json(200, {"ok": True, **res})
                except Exception as exc:
                    self.send_json(400, {"ok": False, "error": str(exc)})
                return

            if parsed.path == "/api/drive/disconnect":
                gdrive_online_sync.disconnect(VAULT_DIR)
                self.send_json(200, {"ok": True})
                return

            if parsed.path == "/api/vault/sync-drive":
                st = gdrive_online_sync.get_status(VAULT_DIR)
                added = sync_gdrive_to_vault(force=True)
                items = scan_vault()
                needs_auth = (not st.get("connected")) and (not os.path.isdir(GDRIVE_VAULT_DIR))
                self.send_json(200, {"ok": True, "added": added, "items": items, "needsAuth": needs_auth, "driveStatus": st})
                return

            if parsed.path == "/api/backup/zip":
                zip_name, zips = create_rolling_zip_backup()
                self.send_json(200, {"ok": True, "file": zip_name, "backups": zips})
                return

            if parsed.path == "/api/open-in-browser":
                body = self.read_json_body()
                target_url = str(body.get("url") or f"http://127.0.0.1:{PORT}/OmniStudy_Studio_2.html").strip()
                if not (target_url.startswith(f"http://127.0.0.1:{PORT}/") or target_url.startswith("https://notebooklm.google.com/")):
                    self.send_json(400, {"ok": False, "error": "URL not allowed"})
                    return
                edge_candidates = [
                    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                    shutil.which("msedge") or "",
                ]
                edge_exe = next((p for p in edge_candidates if p and os.path.exists(p)), None)
                if edge_exe:
                    subprocess.Popen([edge_exe, "--new-window", target_url], close_fds=True)
                else:
                    import webbrowser
                    webbrowser.open(target_url, new=2)
                self.send_json(200, {"ok": True, "browser": "edge" if edge_exe else "default", "url": target_url})
                return

            if parsed.path == "/api/resources/meta" or (parsed.path.startswith("/api/resources/") and parsed.path.endswith("/meta")):
                body = self.read_json_body()
                rid = body.get("resourceId") or body.get("resource_id")
                if not rid and parsed.path.startswith("/api/resources/"):
                    rid = urllib.parse.unquote(parsed.path[len("/api/resources/"):-len("/meta")])
                now_iso = datetime.utcnow().isoformat() + "Z"
                with DB_LOCK:
                    conn = get_db()
                    try:
                        cur = conn.execute("SELECT * FROM resource_meta WHERE resource_id = ?", (rid,)).fetchone()
                        existing = dict(cur) if cur else {}
                        row = {
                            "resource_id": rid,
                            "subject_id": body.get("subjectId", existing.get("subject_id", "sub_pom")),
                            "week_id": body.get("weekId", existing.get("week_id", "")),
                            "kind": body.get("kind", existing.get("kind", "pdf")),
                            "last_page": int(body.get("lastPage", existing.get("last_page", 1))),
                            "total_pages": int(body.get("totalPages", existing.get("total_pages", 0))),
                            "zoom": float(body.get("zoom", existing.get("zoom", 1.15))),
                            "confidence": body.get("confidence", existing.get("confidence", "amber")),
                            "last_reviewed": body.get("lastReviewed", existing.get("last_reviewed", now_iso)),
                            "cycle_mask": int(body.get("cycleMask", existing.get("cycle_mask", 0))),
                            "tags_json": json.dumps(body.get("tags", json.loads(existing.get("tags_json", "[]") or "[]"))),
                            "updated_at": now_iso,
                        }
                        conn.execute(
                            """INSERT INTO resource_meta (resource_id, subject_id, week_id, kind, last_page, total_pages, zoom, confidence, last_reviewed, cycle_mask, tags_json, updated_at)
                               VALUES (:resource_id, :subject_id, :week_id, :kind, :last_page, :total_pages, :zoom, :confidence, :last_reviewed, :cycle_mask, :tags_json, :updated_at)
                               ON CONFLICT(resource_id) DO UPDATE SET
                                 subject_id=excluded.subject_id, week_id=excluded.week_id, kind=excluded.kind,
                                 last_page=excluded.last_page, total_pages=excluded.total_pages, zoom=excluded.zoom,
                                 confidence=excluded.confidence, last_reviewed=excluded.last_reviewed,
                                 cycle_mask=excluded.cycle_mask, tags_json=excluded.tags_json, updated_at=excluded.updated_at""",
                            row
                        )
                        conn.commit()
                    finally:
                        conn.close()
                self.send_json(200, {"ok": True, "meta": row})
                return

            if parsed.path == "/api/mistakes":
                body = self.read_json_body()
                now_iso = datetime.utcnow().isoformat() + "Z"
                mid = body.get("id") or f"mist_{int(time.time()*1000)}"
                with DB_LOCK:
                    conn = get_db()
                    try:
                        conn.execute(
                            """INSERT INTO mistake_bank (id, subject_id, week_id, source_type, source_id, page_ref, prompt, missed_point, resolved, lapses, created_at, last_seen_at)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                               ON CONFLICT(id) DO UPDATE SET
                                 resolved=excluded.resolved, lapses=mistake_bank.lapses + ?, last_seen_at=excluded.last_seen_at,
                                 missed_point=excluded.missed_point""",
                            (
                                mid, body.get("subjectId", "sub_pom"), body.get("weekId", ""),
                                body.get("sourceType", "blurt"), body.get("sourceId", ""),
                                int(body.get("pageRef", 0) or 0), body.get("prompt", ""),
                                body.get("missedPoint", ""), int(body.get("resolved", 0)),
                                int(body.get("lapses", 1)), now_iso, now_iso,
                                1 if body.get("incrementLapse") else 0
                            )
                        )
                        conn.commit()
                    finally:
                        conn.close()
                self.send_json(200, {"ok": True, "id": mid})
                return

            if parsed.path == "/api/sessions":
                body = self.read_json_body()
                now_iso = datetime.utcnow().isoformat() + "Z"
                sid = body.get("id") or f"sess_{int(time.time()*1000)}"
                dk = body.get("dateKey") or date.today().isoformat()
                with DB_LOCK:
                    conn = get_db()
                    try:
                        conn.execute(
                            "INSERT OR REPLACE INTO study_sessions (id, subject_id, week_id, mode, minutes, started_at, date_key) VALUES (?, ?, ?, ?, ?, ?, ?)",
                            (sid, body.get("subjectId", ""), body.get("weekId", ""), body.get("mode", "pomo_25"), int(body.get("minutes", 25)), body.get("startedAt", now_iso), dk)
                        )
                        conn.commit()
                    finally:
                        conn.close()
                self.send_json(200, {"ok": True, "id": sid})
                return

            if parsed.path == "/api/mastery-runs":
                body = self.read_json_body()
                now_iso = datetime.utcnow().isoformat() + "Z"
                rid = body.get("id") or f"run_{int(time.time()*1000)}"
                with DB_LOCK:
                    conn = get_db()
                    try:
                        conn.execute(
                            "INSERT OR REPLACE INTO mastery_runs (id, subject_id, week_id, run_type, score_pct, duration_sec, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                            (rid, body.get("subjectId", "sub_pom"), body.get("weekId", ""), body.get("runType", "mock_exam"), float(body.get("scorePct", 0)), int(body.get("durationSec", 0)), json.dumps(body.get("payload", {})), now_iso)
                        )
                        conn.commit()
                    finally:
                        conn.close()
                self.send_json(200, {"ok": True, "id": rid})
                return

            self.send_json(404, {"ok": False, "error": "Unknown API endpoint"})
        except Exception as exc:
            self.send_json(500, {"ok": False, "error": str(exc)})


def start_inbox_watcher():
    def _loop():
        while True:
            try:
                if os.path.isdir(INBOX_DIR) and any(not f.startswith(".") for f in os.listdir(INBOX_DIR)):
                    import pipeline_ingest
                    pipeline_ingest.ingest_inbox()
            except Exception:
                pass
            time.sleep(5)
    t = threading.Thread(target=_loop, daemon=True)
    t.start()


if __name__ == "__main__":
    ensure_vault_structure()
    init_db()
    maybe_daily_backup()
    start_inbox_watcher()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), OmniStudyHandler)
    print(f"OmniStudy Studio 2 Hub Server running on http://127.0.0.1:{PORT}")
    print(f"Study_Vault directory: {VAULT_DIR}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
