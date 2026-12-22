Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
strDir = fso.GetParentFolderName(WScript.ScriptFullName)

edgePath = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
If Not fso.FileExists(edgePath) Then
    edgePath = "C:\Program Files\Microsoft\Edge\Application\msedge.exe"
End If

targetUrl = "file:///" & Replace(strDir & "\tablet-notepad.html", "\", "/")
userData = WshShell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\TabletNotePad\UserData"

cmd = """" & edgePath & """ --app=""" & targetUrl & """ --window-size=1280,850 --user-data-dir=""" & userData & """"
WshShell.Run cmd, 0, False
