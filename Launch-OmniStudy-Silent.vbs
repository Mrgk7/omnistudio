Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
launcher = baseDir & "\launch_omnistudy.pyw"
shell.Run "pythonw.exe """ & launcher & """", 0, False
