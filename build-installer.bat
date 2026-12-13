@echo off
rem Builds the installer from the code in this folder (no update, no install).
(
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update.ps1" -BuildOnly
  exit /b
)
