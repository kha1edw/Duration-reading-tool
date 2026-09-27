@echo off
setlocal enabledelayedexpansion
title Course Analyzer
cd /d "%~dp0"

REM ============================================================
REM  Course Analyzer - one-click launcher
REM  Double-click this file to start the tool.
REM ============================================================

REM --- Make sure Node.js is available ---
where node >nul 2>nul || set "PATH=%PATH%;C:\Program Files\nodejs"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [X] Node.js was not found.
  echo     Install Node.js LTS from https://nodejs.org and run this again.
  echo.
  pause
  exit /b 1
)

REM --- First-time setup (runs only if something is missing) ---
if not exist "node_modules\" (
  echo Installing dependencies... this happens only once, please wait.
  call npm install
  if errorlevel 1 goto :fail
)

if not exist "apps\server\dist\index.js" (
  echo Building the app... one time only.
  call npm run build
  if errorlevel 1 goto :fail
)
if not exist "apps\ui\dist\index.html" (
  call node tools\build-ui.mjs
)

dir /b /ad "%LOCALAPPDATA%\ms-playwright\chromium-*" >nul 2>nul
if errorlevel 1 (
  echo Installing the browser engine... one time only.
  call npm run install:browser
)

echo.
echo ============================================================
echo   Course Analyzer is running.
echo.
echo   Open in your browser:   http://127.0.0.1:4310
echo   (it should open automatically)
echo.
echo   To STOP: just close this window.
echo ============================================================
echo.

REM --- Open the browser a few seconds after the server boots ---
start "" cmd /c "timeout /t 4 >nul & start "" http://127.0.0.1:4310"

REM --- Run the server (keeps this window open) ---
node apps\server\dist\index.js
goto :end

:fail
echo.
echo [X] Setup failed. Please read the messages above.

:end
echo.
echo Server stopped.
pause
