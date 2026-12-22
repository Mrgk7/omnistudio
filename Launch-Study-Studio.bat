@echo off
setlocal
title OmniStudy Studio - BBA Semester 5 Hub
set EDGE_EXE="C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
if not exist %EDGE_EXE% set EDGE_EXE="C:\Program Files\Microsoft\Edge\Application\msedge.exe"

set TARGET_HTML=file:///%~dp0OmniStudy_Hub_Studio.html
set USER_DATA=%LOCALAPPDATA%\OmniStudyStudio\UserData

start "" %EDGE_EXE% --app="%TARGET_HTML%" --window-size=1440,900 --user-data-dir="%USER_DATA%"
exit /b
