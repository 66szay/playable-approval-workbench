@echo off
setlocal
cd /d "%~dp0"
if "%~1"=="" (
  node companion\start.js --cli
) else (
  node companion\start.js --cli --project "%~f1"
)
if errorlevel 1 pause
