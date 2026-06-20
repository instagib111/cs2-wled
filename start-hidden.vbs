Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "C:\Users\IntaGib111\git\cs2-wled"
WshShell.Run """C:\Program Files\nodejs\node.exe"" src/server.js", 0, False
