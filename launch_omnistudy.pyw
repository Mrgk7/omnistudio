#!/usr/bin/env python3
"""Windowless desktop launcher for OmniStudy Studio."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
SERVER_SCRIPT = BASE_DIR / "OmniStudy_Server.py"
PORT = int(os.environ.get("OMNISTUDY_PORT", "8105"))
HEALTH_URL = f"http://127.0.0.1:{PORT}/api/health"
APP_URL = f"http://127.0.0.1:{PORT}/OmniStudy_Studio_2.html"


def is_server_alive(timeout: float = 0.4) -> bool:
    try:
        with urllib.request.urlopen(HEALTH_URL, timeout=timeout) as resp:
            return resp.status == 200
    except Exception:
        return False


def find_pythonw() -> str:
    exe = Path(sys.executable)
    if exe.name.lower() == "pythonw.exe" and exe.exists():
        return str(exe)
    sibling = exe.with_name("pythonw.exe")
    if sibling.exists():
        return str(sibling)
    return shutil.which("pythonw") or str(exe)


def find_edge() -> str | None:
    candidates = [
        Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
        Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
        Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
    ]
    for candidate in candidates:
        if candidate.exists():
            return str(candidate)
    return shutil.which("msedge")


def ensure_server_running() -> bool:
    if is_server_alive():
        return True
    if not SERVER_SCRIPT.exists():
        return False

    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    subprocess.Popen(
        [find_pythonw(), str(SERVER_SCRIPT)],
        cwd=str(BASE_DIR),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=creation_flags,
        close_fds=True,
    )

    deadline = time.monotonic() + 8.0
    while time.monotonic() < deadline:
        if is_server_alive(timeout=0.35):
            return True
        time.sleep(0.15)
    return False


def main() -> None:
    server_ok = ensure_server_running()
    target_url = APP_URL if server_ok else (BASE_DIR / "OmniStudy_Studio_2.html").as_uri()
    edge_exe = find_edge()

    if edge_exe:
        profile_dir = Path(os.environ.get("LOCALAPPDATA", str(BASE_DIR))) / "OmniStudyStudio2_App"
        profile_dir.mkdir(parents=True, exist_ok=True)
        subprocess.Popen(
            [
                edge_exe,
                f"--app={target_url}",
                f"--user-data-dir={profile_dir}",
                "--start-maximized",
            ],
            cwd=str(BASE_DIR),
            close_fds=True,
        )
    else:
        os.startfile(target_url)


if __name__ == "__main__":
    main()
