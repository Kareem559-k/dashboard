@echo off
cd /d "%~dp0"
py -3 start_dashboard.py
if errorlevel 1 python start_dashboard.py
pause
