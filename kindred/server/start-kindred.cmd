@echo off
rem Double-click to run the Kindred server. Close this window to take the site offline.
cd /d "%~dp0"
if not exist node_modules call npm install --no-fund --no-audit
node launcher.js
pause
