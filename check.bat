@echo off
rem dsh-ops-kit self check. Double-click this file, or run: check.bat
rem ASCII only on purpose: .bat with Chinese breaks under the OEM code page.
setlocal
chcp 65001 >nul 2>&1
cd /d "%~dp0"

set "NODE_EXE="
for %%P in (node.exe) do if not defined NODE_EXE if exist "%%~$PATH:P" set "NODE_EXE=%%~$PATH:P"
if not defined NODE_EXE if exist "D:\nodejs\node.exe" set "NODE_EXE=D:\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"

if not defined NODE_EXE (
  echo [kit] node.exe not found.
  echo [kit] Install Node 20+ or tell this file where it is: set NODE_EXE=D:\path\to\node.exe
  if not defined KIT_NOPAUSE pause
  exit /b 2
)

echo [kit] node = %NODE_EXE%
echo.
"%NODE_EXE%" "scripts\rename-package.mjs" --check
if errorlevel 1 goto fail
"%NODE_EXE%" "scripts\selfcheck.mjs"
if errorlevel 1 goto fail
echo.
echo [kit] OK - selfcheck green
if not defined KIT_NOPAUSE pause
exit /b 0

:fail
echo.
echo [kit] FAILED - read the lines above
if not defined KIT_NOPAUSE pause
exit /b 1