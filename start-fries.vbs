Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

friesDir = fso.GetParentFolderName(WScript.ScriptFullName)
appExe = friesDir & "\shell\src-tauri\target\release\pi-desk.exe"

If Not fso.FileExists(appExe) Then
  MsgBox "Fries executable not found:" & vbCrLf & appExe, vbCritical, "Fries"
  WScript.Quit 1
End If

' Listen on 0.0.0.0 so both localhost and LAN/VPN can access Fries
shell.Environment("PROCESS")("PI_DESK_HOSTS") = "0.0.0.0"
shell.CurrentDirectory = friesDir
shell.Run """" & appExe & """", 1, False
