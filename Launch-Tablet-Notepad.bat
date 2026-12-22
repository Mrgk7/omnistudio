@echo off
setlocal
title Tablet Note Pad
set EDGE_EXE="C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
if not exist %EDGE_EXE% set EDGE_EXE="C:\Program Files\Microsoft\Edge\Application\msedge.exe"

set TARGET_HTML=file:///%~dp0tablet-notepad.html
set USER_DATA=%LOCALAPPDATA%\TabletNotePad\UserData

start "" %EDGE_EXE% --app="%TARGET_HTML%" --window-size=1280,850 --user-data-dir="%USER_DATA%"
exit /b
