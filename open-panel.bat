@echo off
setlocal DisableDelayedExpansion
title DSH Ops Kit - Local panel
set "NODE_OPTIONS="
set "NODE_PATH="
set "DSH_OPS_SUBSCRIPTION=0"
set "DSH_OPS_DUAL=0"
set "NODE_EXE="
for %%N in (node.exe) do set "NODE_EXE=%%~$PATH:N"
if not defined NODE_EXE (
  echo Install Node.js 24 or later from https://nodejs.org/ and try again.
  pause
  exit /b 1
)
"%NODE_EXE%" "%~dp0scripts\panel.mjs" --open
if errorlevel 1 (
  pause
  exit /b 1
)
