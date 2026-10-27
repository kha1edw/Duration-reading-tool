@echo off
chcp 65001 >nul
REM يفتح الواجهة الموحّدة (Control Center) التي تجمع كل طرق الأداة
start "" powershell -STA -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0DurationHub.ps1"
