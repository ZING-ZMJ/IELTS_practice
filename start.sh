#!/bin/bash
# 启动本地服务（仅监听 127.0.0.1）。启动后手动打开 http://127.0.0.1:8787
cd "$(dirname "$0")" || exit 1
NODE="$(command -v node 2>/dev/null)"
if [ -z "$NODE" ]; then
  echo "未找到 node。请先安装 Node.js 18+：https://nodejs.org" >&2
  exit 1
fi
echo "请在浏览器打开：http://127.0.0.1:8787"
exec "$NODE" server.mjs --no-open "$@"
