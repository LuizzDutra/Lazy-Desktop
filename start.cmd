@echo off
set "app=%~dp0spikes\001-overlay\src-tauri\target\release\lazy-desktop.exe"
if not exist "%app%" (
  echo Build the overlay first. See spikes\001-overlay\README.md
  pause
  exit /b 1
)
start "" "%app%"
