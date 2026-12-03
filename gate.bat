@echo off
rem dsh-ops-kit release gate: python verify.py in the folder you pass (or this kit's config).
rem Usage: gate.bat [project-dir]
setlocal
chcp 65001 >nul 2>&1
cd /d "%~dp0"

set "PY_EXE="
for %%P in (python.exe) do if not defined PY_EXE if exist "%%~$PATH:P" set "PY_EXE=%%~$PATH:P"
if not defined PY_EXE if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" set "PY_EXE=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
if not defined PY_EXE (
  echo [kit] python.exe not found. Install Python 3.10+ or set PY_EXE=D:\path\to\python.exe
  if not defined KIT_NOPAUSE pause
  exit /b 2
)

if "%~1"=="" (
  "%PY_EXE%" "bin\verify.py"
) else (
  "%PY_EXE%" "bin\verify.py" --config="%~1\kit.config.json"
)
if errorlevel 1 (
  echo.
  echo [kit] FAILED - do not ship
  if not defined KIT_NOPAUSE pause
  exit /b 1
)
echo.
echo [kit] OK - verify green
if not defined KIT_NOPAUSE pause
exit /b 0