#!/bin/bash
# 启动本地服务（仅监听 127.0.0.1），并自动打开浏览器。
cd "$(dirname "$0")" || exit 1
NODE="$(command -v node 2>/dev/null)"
if [ -z "$NODE" ]; then
  echo "未找到 node。请先安装 Node.js 18+：https://nodejs.org"
  printf "按回车键退出…"
  read -r _
  exit 1
fi
exec "$NODE" server.mjs "$@"
