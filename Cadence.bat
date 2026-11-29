@echo off
setlocal
cd /d "%~dp0"
title Cadence Launcher

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js LTS, then run this launcher again.
  pause
  exit /b 1
)
where npm >nul 2>nul
if errorlevel 1 (
  echo npm was not found. Reinstall Node.js with npm included.
  pause
  exit /b 1
)

if not exist ".env" (
  if exist ".env.example" (
    copy ".env.example" ".env" >nul
    echo Created .env from .env.example. Check your Google OAuth values in .env if sign-in is not configured.
  )
)
if not exist "node_modules\express" (
  echo Installing Cadence dependencies for the first run...
  call npm install
  if errorlevel 1 (
    echo Dependency installation failed.
    pause
    exit /b 1
  )
)

powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:3005/healthz' -TimeoutSec 1 ^| Out-Null; exit 0 } catch { exit 1 }"
if not errorlevel 1 (
  echo Cadence is already running. Opening it in your browser...
  start "" "http://localhost:3005"
  exit /b 0
)

echo Starting Cadence...
start "Cadence Server" /min cmd /c "cd /d ""%~dp0"" && npm start"
set /a attempts=0
:wait_for_server
set /a attempts+=1
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:3005/healthz' -TimeoutSec 1 ^| Out-Null; exit 0 } catch { exit 1 }"
if not errorlevel 1 (
  start "" "http://localhost:3005"
  echo Cadence is ready.
  exit /b 0
)
if %attempts% GEQ 25 (
  echo Cadence did not start. Check the Cadence Server window and your .env file.
  pause
  exit /b 1
)
timeout /t 1 /nobreak >nul
goto wait_for_server
