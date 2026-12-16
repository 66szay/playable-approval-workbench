@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 goto neednode
node -e "process.exit(Number(process.versions.node.split('.')[0])>=24?0:1)" >nul 2>nul
if errorlevel 1 goto neednode
if not exist "node_modules\@modelcontextprotocol\sdk\package.json" (
  echo Installing locked workbench dependencies...
  call npm.cmd install --ignore-scripts --no-audit --no-fund
  if errorlevel 1 goto failed
)
if "%~1"=="" (
  node companion\start.js --open
) else (
  node companion\start.js --open --project "%~f1"
)
if errorlevel 1 goto failed
exit /b 0
:neednode
echo Node.js 24 or later is required.
:failed
pause
exit /b 1
