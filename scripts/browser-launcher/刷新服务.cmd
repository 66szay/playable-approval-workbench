@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
"%~dp0app\node.exe" "%~dp0app\companion\browser-protocol.js" restart
if errorlevel 1 pause
