@echo off
rem Double-click this on Windows to start Quant View in the background.
cd /d "%~dp0"
node scripts\launch.js
if errorlevel 1 pause
