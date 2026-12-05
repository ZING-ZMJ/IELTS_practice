#!/bin/bash
# 启动本地服务（仅监听 127.0.0.1）。启动后手动打开 http://127.0.0.1:8787
# 首次运行会自动下载官方 Node 运行时（约 50MB），无需手动安装 Node。
cd "$(dirname "$0")" || exit 1

VER="v22.23.5"
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64)        NARCH="linux-x64";   SHA="c54118104acc524633b5abe106bbf44a53126ec8b4e5fa105cb92b5d7de8a1a1" ;;
  aarch64|arm64) NARCH="linux-arm64"; SHA="8bd3dc69eee8f3f226315a80d7d1d4faccf217a4c8fae500168ac2e38f3bdba3" ;;
  *)             NARCH=""; SHA="" ;;
esac

NODE_DIR="runtime/node-$VER-$NARCH"
NODE_BIN="$NODE_DIR/bin/node"

# 首次运行：下载并解压官方 Node（带校验；失败自动切国内镜像）
if [ -n "$NARCH" ] && [ ! -x "$NODE_BIN" ]; then
  TAR="node-$VER-$NARCH.tar.gz"
  URLS=("https://nodejs.org/dist/$VER/$TAR" "https://npmmirror.com/mirrors/node/$VER/$TAR")
  echo "首次运行：正在下载 Node 运行时（约 50MB，仅此一次）…"
  mkdir -p runtime
  TMP="$NODE_DIR.tar.gz.part"
  OK=0
  for u in "${URLS[@]}"; do
    echo "  → $u"
    if command -v curl >/dev/null 2>&1; then
      if curl -fL --progress-bar -o "$TMP" "$u"; then OK=1; break; fi
    else
      if wget -O "$TMP" "$u"; then OK=1; break; fi
    fi
    echo "  下载失败，尝试备用地址…"
  done
  if [ "$OK" = "1" ]; then
    if command -v sha256sum >/dev/null 2>&1; then
      ACTUAL="$(sha256sum "$TMP" | awk '{print $1}')"
    else
      ACTUAL="$(shasum -a 256 "$TMP" | awk '{print $1}')"
    fi
    if [ "$ACTUAL" != "$SHA" ]; then
      rm -f "$TMP"
      echo "下载文件校验失败（可能不完整），请重试，或在 https://nodejs.org 手动安装 Node 18+。"
      exit 1
    fi
    tar -xzf "$TMP" -C runtime && rm -f "$TMP"
  else
    rm -f "$TMP"
    echo "下载失败（网络原因）。可重试，或在 https://nodejs.org 手动安装 Node 18+。" >&2
    exit 1
  fi
fi

# 优先使用包内运行时，其次系统 Node
if [ -x "$NODE_BIN" ]; then
  NODE="$PWD/$NODE_BIN"
  export PATH="$PWD/$NODE_DIR/bin:$PATH"
else
  NODE="$(command -v node 2>/dev/null)"
fi

if [ -z "$NODE" ]; then
  echo "未找到可用的 Node：请重新完整解压本文件夹（保留 runtime/），或在 https://nodejs.org 安装 Node 18+。" >&2
  exit 1
fi

echo "请在浏览器打开：http://127.0.0.1:8787"
# 首次运行：自动安装语音转写（引擎 + 模型，约 270MB）
if [ ! -f "stt/models/model.int8.onnx" ] || [ ! -d "stt/node_modules/sherpa-onnx-node" ]; then
  if [ "${SKIP_STT:-}" != "1" ]; then
    echo "首次运行：正在安装语音转写（引擎 + 模型，约 270MB，仅此一次）…"
    if ! bash stt/install.sh; then
      echo "语音转写安装失败，可稍后运行 stt/install.sh；先启动 App（可手动输入作答）。"
    fi
  fi
fi

exec "$NODE" server.mjs --no-open "$@"
