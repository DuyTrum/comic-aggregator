@echo off
title ComicAggregator - Tao Shortcut 1-Click
color 0A

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ws = New-Object -ComObject WScript.Shell; " ^
  "$s = $ws.CreateShortcut((Join-Path '%~dp0' 'ComicAggregator.lnk')); " ^
  "$s.TargetPath = 'wscript.exe'; " ^
  "$s.Arguments = '\"' + (Join-Path '%~dp0' 'ComicAggregator.vbs') + '\"'; " ^
  "$s.WorkingDirectory = '%~dp0'; " ^
  "$s.IconLocation = (Join-Path '%~dp0' 'frontend\public\favicon.ico'); " ^
  "$s.Description = 'ComicAggregator - 1-Click Desktop Reader (Zero Docker)'; " ^
  "$s.Save()"

echo.
echo [+] Da tao shortcut: %~dp0ComicAggregator.lnk
echo [!] Ban co the copy hoac ghim shortcut nay ra Desktop / Taskbar de mo 1-click!
echo.
pause
