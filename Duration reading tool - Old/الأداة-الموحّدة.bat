@echo off
chcp 65001 >nul
REM المُشغّل الرئيسي — يفتح الواجهة الموحّدة (Control Center)
start "" powershell -STA -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0DurationHub.ps1"
