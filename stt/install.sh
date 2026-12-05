#!/bin/bash
# 安装本地语音转写（sherpa-onnx 引擎 + SenseVoice 模型）。
# 优先使用项目自带 Node 运行时的 npm；没有的话回退到系统 npm。
cd "$(dirname "$0")" || exit 1

RUNTIME_BIN="$(ls -d ../runtime/node-v*/bin 2>/dev/null | head -1)"
if [ -n "$RUNTIME_BIN" ] && [ -x "$RUNTIME_BIN/node" ]; then
  export PATH="$RUNTIME_BIN:$PATH"
  echo "使用项目内置 Node：$RUNTIME_BIN/node"
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "未找到 npm：请先运行一次 start.command 完成 Node 运行时安装，或安装 Node.js 18+。" >&2
  exit 1
fi

echo "正在安装 sherpa-onnx-node（约 33MB）…"
CACHE="$(pwd)/.npm-cache"   # 使用本地缓存，避免受用户 ~/.npm 权限影响
if ! npm install --no-audit --no-fund --cache "$CACHE"; then
  echo "默认源安装失败，改用国内 npm 镜像重试…"
  npm install --no-audit --no-fund --cache "$CACHE" --registry https://registry.npmmirror.com || exit 1
fi
rm -rf "$CACHE"

echo "正在下载 SenseVoice 模型（约 240MB）…"
./download-models.sh
