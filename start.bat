@echo off
REM Palm Guard - One-click local startup
REM Opens backend on :4000 and frontend on :5173 in two console windows

cd /d "%~dp0"

echo.
echo  ============================================================
echo    Palm Guard - starting backend (4000) and frontend (5173)
echo  ============================================================
echo.

if not exist backend\node_modules (
  echo  [first run] Installing backend dependencies...
  pushd backend && call npm install && popd
)

if not exist frontend\node_modules (
  echo  [first run] Installing frontend dependencies...
  pushd frontend && call npm install && popd
)

start "Palm Guard Backend"  cmd /k "cd /d %~dp0backend  && npm start"
start "Palm Guard Frontend" cmd /k "cd /d %~dp0frontend && npm run dev"

timeout /t 4 >nul
start "" "http://localhost:5173"

echo.
echo  Open windows:
echo    - Backend  : http://localhost:4000/api/v1/health
echo    - Frontend : http://localhost:5173
echo.
echo  To send mock sensor data (no ESP32 needed):
echo    python tools\mock_device.py --device-id PG-001
echo.
