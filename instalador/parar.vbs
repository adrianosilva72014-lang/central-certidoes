Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
CreateObject("WScript.Shell").Run """" & dir & "\node.exe"" """ & dir & "\app\src\desktop.js"" --parar", 0, True
MsgBox "Central de Certidões encerrada.", 64, "Central de Certidões"
