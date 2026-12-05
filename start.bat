@echo off
setlocal
cd /d "%~dp0"

set "VER=v22.23.5"
set "NARCH=win-x64"
set "NODE_DIR=runtime\node-%VER%-%NARCH%"
set "NODE_EXE=%NODE_DIR%\node.exe"
set "SHA=4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3"

if exist "%NODE_EXE%" goto stt

echo 首次运行：正在下载 Node 运行时（约 36MB，仅此一次）...
if not exist runtime mkdir runtime
set "ZIP=runtime\node-%VER%-%NARCH%.zip"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; $u='https://nodejs.org/dist/%VER%/node-%VER%-%NARCH%.zip'; $m='https://npmmirror.com/mirrors/node/%VER%/node-%VER%-%NARCH%.zip'; try { Invoke-WebRequest -Uri $u -OutFile '%ZIP%' } catch { Invoke-WebRequest -Uri $m -OutFile '%ZIP%' }"
if not exist "%ZIP%" goto fail

set "HASH="
for /f "skip=1 delims=" %%h in ('certutil -hashfile "%ZIP%" SHA256') do (
  if not defined HASH set "HASH=%%h"
)
set "HASH=%HASH: =%"
if /i not "%HASH%"=="%SHA%" goto badhash

tar -xf "%ZIP%" -C runtime 2>nul
if not exist "%NODE_EXE%" powershell -NoProfile -Command "Expand-Archive -Path '%ZIP%' -DestinationPath 'runtime' -Force"
del "%ZIP%" 2>nul
if not exist "%NODE_EXE%" goto fail

:stt
if exist "stt\models\model.int8.onnx" if exist "stt\node_modules\sherpa-onnx-node" goto run
if defined SKIP_STT goto run
echo 首次运行：正在安装语音转写（约 270MB，仅此一次）...
powershell -NoProfile -ExecutionPolicy Bypass -File "stt\install.ps1"
if errorlevel 1 echo 语音转写安装失败（可稍后运行 stt\install.ps1），先启动 App...

:run
if exist "%NODE_EXE%" (
  set "PATH=%CD%\%NODE_DIR%;%PATH%"
  echo 请在浏览器打开：http://127.0.0.1:8787
  "%NODE_EXE%" server.mjs --no-open
) else (
  where node >nul 2>nul
  if errorlevel 1 goto fail
  echo 请在浏览器打开：http://127.0.0.1:8787
  node server.mjs --no-open
)
goto end

:badhash
del "%ZIP%" 2>nul
echo 下载文件校验失败，请重试，或在 https://nodejs.org 手动安装 Node.js 18+
pause
exit /b 1

:fail
echo 未找到可用的 Node。请在 https://nodejs.org 手动安装 Node.js 18+ 后重试。
pause
exit /b 1

:end
