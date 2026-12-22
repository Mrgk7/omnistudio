#!/usr/bin/env python3
"""
OmniStudy 2.0 Content Ingestion Pipeline
- Watches/processes Study_Vault/_Inbox/ and moves files into <Subject>/Week_XX/
- Extracts PDF text (stdlib zlib) and optional Whisper transcripts into Study_Vault/omnistudy.db
"""

from __future__ import annotations

import json
import os
import re
import shutil
import time
import zlib
from pathlib import Path

from OmniStudy_Server import (
    DB_LOCK,
    ID_TO_FOLDER,
    INBOX_DIR,
    SUBJECT_FOLDERS,
    VAULT_DIR,
    classify_ext,
    ensure_vault_structure,
    get_db,
    init_db,
)

PREFIX_MAP = {
    "DBB3111": "sub_pom",
    "POM": "sub_pom",
    "DBB3114": "sub_entrepreneurship",
    "ENT": "sub_entrepreneurship",
    "DBB3115": "sub_sbm",
    "SBM": "sub_sbm",
    "DBB3112": "sub_consumer_behaviour",
    "CB": "sub_consumer_behaviour",
    "DBB3113": "sub_ecommerce",
    "DBB3117": "sub_ecommerce",
    "ECOM": "sub_ecommerce",
    "DBB2201": "sub_business_strategy",
    "STRAT": "sub_business_strategy",
}


def extract_pdf_text_stdlib(pdf_path: Path, max_chars: int = 40000) -> str:
    try:
        raw = pdf_path.read_bytes()
    except Exception:
        return ""
    texts = []
    for m in re.finditer(rb"stream\r?\n(.*?)\r?\nendstream", raw, re.S):
        chunk = m.group(1)
        try:
            data = zlib.decompress(chunk)
        except Exception:
            data = chunk
        for tm in re.finditer(rb"\(([^()]{2,200})\)\s*Tj", data):
            txt = tm.group(1).decode("latin-1", errors="ignore")
            texts.append(txt)
        if sum(len(t) for t in texts) >= max_chars:
            break
    return " ".join(texts)[:max_chars]


def route_filename(fname: str) -> tuple[str, str]:
    upper = fname.upper()
    sub_id = "sub_entrepreneurship"
    for prefix, sid in PREFIX_MAP.items():
        if prefix in upper:
            sub_id = sid
            break
    m = re.search(r"(?:W|WEEK|U|UNIT)[_\-\s]*0*(\d{1,2})", upper)
    week_num = int(m.group(1)) if m else 1
    week_num = max(1, min(14, week_num))
    return sub_id, f"Week_{week_num:02d}"


def ingest_inbox() -> int:
    ensure_vault_structure()
    init_db()
    moved = 0
    for entry in sorted(Path(INBOX_DIR).iterdir()):
        if not entry.is_file() or entry.name.startswith("."):
            continue
        sub_id, week_dir = route_filename(entry.name)
        sub_folder = ID_TO_FOLDER[sub_id]
        dest = Path(VAULT_DIR) / sub_folder / week_dir / entry.name
        shutil.move(str(entry), str(dest))
        ext = dest.suffix.lstrip(".").lower()
        cat = classify_ext(ext)
        origin = "notebooklm" if "notebook" in entry.name.lower() or "nlm" in entry.name.lower() else "manual"
        transcript = extract_pdf_text_stdlib(dest) if ext == "pdf" else ""
        rel_path = f"{sub_folder}/{week_dir}/{entry.name}"
        now_ms = int(time.time() * 1000)
        with DB_LOCK:
            conn = get_db()
            try:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO items
                    (id, subject_id, week_or_unit, source_type, origin, title, rel_path, tags_json, transcript_text, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        "disk::" + rel_path,
                        sub_id,
                        week_dir.lower(),
                        cat,
                        origin,
                        dest.stem.replace("_", " "),
                        rel_path,
                        json.dumps([origin, cat]),
                        transcript,
                        now_ms,
                    ),
                )
                conn.commit()
            finally:
                conn.close()
        moved += 1
    return moved


if __name__ == "__main__":
    count = ingest_inbox()
    print(f"Ingested {count} file(s) from {INBOX_DIR}")
