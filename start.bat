@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 未找到 node。请先安装 Node.js 18+：https://nodejs.org
  pause
  exit /b 1
)
echo 请在浏览器打开：http://127.0.0.1:8787
node server.mjs --no-open
