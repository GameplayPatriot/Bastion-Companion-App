@echo off
rem Updates the app from a new zip (newest in Downloads, or the one given),
rem rebuilds it and reinstalls. All the work happens in update.ps1.
rem The block below is read in full before it runs, so the update can safely
rem replace this file.
(
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update.ps1" -Zip "%~1" -Auto
  exit /b
)
