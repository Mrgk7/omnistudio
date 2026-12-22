#!/usr/bin/env python3
"""
Direct online Google Drive OAuth2 (PKCE loopback) & Drive v3 sync for OmniStudy Studio 2.
Uses only Python standard library so no extra pip packages are required.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/userinfo.email"
DRIVE_ROOT_FOLDER = "BBA Study Guides (4-Day Cycle)"
FOLDER_MIME = "application/vnd.google-apps.folder"

_PENDING_PKCE: dict[str, str] = {}


def _atomic_write_json(path: str, payload: Any) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2)
    os.replace(tmp, path)


def _read_json(path: str) -> dict[str, Any] | None:
    if not os.path.isfile(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:
        return None


def _client_paths(vault_dir: str) -> tuple[str, str]:
    return (
        os.path.join(vault_dir, "gdrive_desktop_client.json"),
        os.path.join(vault_dir, "gdrive_token.json"),
    )


def load_client_config(vault_dir: str) -> dict[str, str] | None:
    client_path, _ = _client_paths(vault_dir)
    raw = _read_json(client_path)
    if not raw:
        return None
    block = raw.get("installed") or raw.get("web") or raw
    cid = str(block.get("client_id") or "").strip()
    csec = str(block.get("client_secret") or "").strip()
    if not cid:
        return None
    return {"client_id": cid, "client_secret": csec}


def save_client_config(vault_dir: str, raw_json_text: str) -> dict[str, str]:
    parsed = json.loads(raw_json_text)
    block = parsed.get("installed") or parsed.get("web") or parsed
    cid = str(block.get("client_id") or "").strip()
    if not cid:
        raise ValueError("JSON must contain a valid Google OAuth client_id")
    client_path, _ = _client_paths(vault_dir)
    _atomic_write_json(client_path, parsed)
    return {"client_id": cid}


def get_status(vault_dir: str) -> dict[str, Any]:
    client = load_client_config(vault_dir)
    _, token_path = _client_paths(vault_dir)
    tok = _read_json(token_path)
    return {
        "configured": client is not None,
        "connected": bool(tok and (tok.get("refresh_token") or tok.get("access_token"))),
        "email": (tok or {}).get("email", ""),
        "lastOnlineSync": (tok or {}).get("last_sync", ""),
    }


def disconnect(vault_dir: str) -> None:
    _, token_path = _client_paths(vault_dir)
    if os.path.isfile(token_path):
        os.remove(token_path)


def build_auth_url(vault_dir: str, port: int) -> str:
    client = load_client_config(vault_dir)
    if not client:
        raise RuntimeError("Desktop OAuth client JSON is not configured yet.")

    state = secrets.token_urlsafe(24)
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    _PENDING_PKCE[state] = verifier

    redirect_uri = f"http://127.0.0.1:{port}/api/drive/oauth/callback"
    params = urllib.parse.urlencode({
        "client_id": client["client_id"],
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": DRIVE_SCOPE,
        "access_type": "offline",
        "prompt": "consent",
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    })
    return f"https://accounts.google.com/o/oauth2/v2/auth?{params}"


def _post_form(url: str, data: dict[str, str]) -> dict[str, Any]:
    encoded = urllib.parse.urlencode(data).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=encoded,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Google OAuth error ({exc.code}): {err_body}") from exc


def _get_json(url: str, token: str) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Drive API error ({exc.code}): {err_body}") from exc


def _download_binary(url: str, token: str, dest_path: str) -> None:
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    tmp = f"{dest_path}.tmp"
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(req, timeout=60) as resp, open(tmp, "wb") as out:
        while True:
            chunk = resp.read(65536)
            if not chunk:
                break
            out.write(chunk)
    os.replace(tmp, dest_path)


def complete_oauth_callback(vault_dir: str, port: int, code: str, state: str) -> dict[str, Any]:
    client = load_client_config(vault_dir)
    if not client:
        raise RuntimeError("Missing OAuth client config")
    verifier = _PENDING_PKCE.pop(state, "")
    redirect_uri = f"http://127.0.0.1:{port}/api/drive/oauth/callback"

    payload = {
        "code": code,
        "client_id": client["client_id"],
        "redirect_uri": redirect_uri,
        "grant_type": "authorization_code",
    }
    if client["client_secret"]:
        payload["client_secret"] = client["client_secret"]
    if verifier:
        payload["code_verifier"] = verifier

    tok = _post_form("https://oauth2.googleapis.com/token", payload)
    access_token = tok.get("access_token", "")
    email = ""
    if access_token:
        try:
            info = _get_json("https://www.googleapis.com/oauth2/v2/userinfo", access_token)
            email = info.get("email", "")
        except Exception:
            email = ""

    saved = {
        "access_token": access_token,
        "refresh_token": tok.get("refresh_token", ""),
        "expires_at": time.time() + int(tok.get("expires_in", 3600)) - 60,
        "email": email,
        "last_sync": "",
    }
    _, token_path = _client_paths(vault_dir)
    _atomic_write_json(token_path, saved)
    return saved


def _get_valid_access_token(vault_dir: str) -> str | None:
    _, token_path = _client_paths(vault_dir)
    tok = _read_json(token_path)
    if not tok:
        return None
    if tok.get("access_token") and time.time() < float(tok.get("expires_at", 0)):
        return tok["access_token"]
    refresh = tok.get("refresh_token")
    client = load_client_config(vault_dir)
    if not refresh or not client:
        return None

    payload = {
        "client_id": client["client_id"],
        "refresh_token": refresh,
        "grant_type": "refresh_token",
    }
    if client["client_secret"]:
        payload["client_secret"] = client["client_secret"]

    refreshed = _post_form("https://oauth2.googleapis.com/token", payload)
    tok["access_token"] = refreshed["access_token"]
    tok["expires_at"] = time.time() + int(refreshed.get("expires_in", 3600)) - 60
    _atomic_write_json(token_path, tok)
    return tok["access_token"]


def _drive_list(token: str, q: str, fields: str = "files(id,name,mimeType,modifiedTime,size)") -> list[dict[str, Any]]:
    encoded_q = urllib.parse.quote(q, safe="")
    encoded_f = urllib.parse.quote(fields, safe="")
    url = f"https://www.googleapis.com/drive/v3/files?q={encoded_q}&pageSize=100&fields={encoded_f}"
    return _get_json(url, token).get("files", [])


def sync_online_to_vault(
    vault_dir: str,
    gdrive_subject_folders: list[tuple[str, str]],
    id_to_folder: dict[str, str],
) -> tuple[bool, int]:
    """
    Returns (used_online_drive, files_downloaded).
    If no valid online OAuth token exists, returns (False, 0).
    """
    token = _get_valid_access_token(vault_dir)
    if not token:
        return False, 0

    roots = _drive_list(token, f"name='{DRIVE_ROOT_FOLDER}' and mimeType='{FOLDER_MIME}' and trashed=false", "files(id,name)")
    if not roots:
        return True, 0
    root_id = roots[0]["id"]

    remote_subfolders = _drive_list(token, f"'{root_id}' in parents and mimeType='{FOLDER_MIME}' and trashed=false", "files(id,name)")
    name_to_id = {f["name"]: f["id"] for f in remote_subfolders}

    copied = 0
    for sub_id, g_dir in gdrive_subject_folders:
        remote_sub_id = name_to_id.get(g_dir)
        sub_dir = id_to_folder.get(sub_id)
        if not remote_sub_id or not sub_dir:
            continue

        queue: list[tuple[str, str]] = [("", remote_sub_id)]
        while queue:
            rel_prefix, current_folder_id = queue.pop(0)
            children = _drive_list(token, f"'{current_folder_id}' in parents and trashed=false")
            for item in children:
                fname = item["name"]
                if item.get("mimeType") == FOLDER_MIME:
                    next_rel = fname if not rel_prefix else f"{rel_prefix}/{fname}"
                    queue.append((next_rel, item["id"]))
                    continue
                if fname.startswith(".") or fname.lower() in ("desktop.ini", "thumbs.db") or fname.endswith(".meta.json"):
                    continue
                # Skip Google Docs native mimeTypes unless downloadable
                if item.get("mimeType", "").startswith("application/vnd.google-apps."):
                    continue

                hint_text = f"{rel_prefix}/{fname}"
                m = re.search(r"(?:week|unit)[_\s-]*0*(\d+)", hint_text, re.I)
                wk_num = min(max(int(m.group(1)), 1), 14) if m else 1
                dst_dir = os.path.join(vault_dir, sub_dir, f"Week_{wk_num:02d}")
                dst_path = os.path.join(dst_dir, fname)

                remote_size = int(item.get("size") or 0)
                if os.path.isfile(dst_path) and remote_size > 0 and os.path.getsize(dst_path) == remote_size:
                    continue

                media_url = f"https://www.googleapis.com/drive/v3/files/{item['id']}?alt=media"
                _download_binary(media_url, token, dst_path)
                copied += 1

    _, token_path = _client_paths(vault_dir)
    tok = _read_json(token_path) or {}
    tok["last_sync"] = time.strftime("%Y-%m-%d %H:%M")
    _atomic_write_json(token_path, tok)
    return True, copied
