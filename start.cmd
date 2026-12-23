@echo off
set "app=%~dp0src-tauri\target\release\lazy-desktop.exe"
if not exist "%app%" (
  echo Build the overlay first. See README.md
  pause
  exit /b 1
)
start "" "%app%"
