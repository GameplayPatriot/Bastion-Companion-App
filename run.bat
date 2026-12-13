@echo off
title Bastion - Test run
cd /d "%~dp0"
echo Starting a test build of the app. Keep this window open while you use it.
cargo run -p pi-companion
if errorlevel 1 pause
