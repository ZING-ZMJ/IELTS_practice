#!/bin/bash
# 启动本地服务（仅监听 127.0.0.1），并自动打开浏览器。
# 首次运行会自动下载官方 Node 运行时（约 50MB），无需手动安装 Node。
cd "$(dirname "$0")" || exit 1

VER="v22.23.5"
ARCH="$(uname -m)"
case "$ARCH" in
  arm64)  NARCH="darwin-arm64"; SHA="e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d" ;;
  x86_64) NARCH="darwin-x64";   SHA="c53383238206b9ae4db23c5d8a63645e2e753bec8ab51a49cc81939aa64e9422" ;;
  *)      NARCH=""; SHA="" ;;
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
    if curl -fL --progress-bar -o "$TMP" "$u"; then OK=1; break; fi
    echo "  下载失败，尝试备用地址…"
  done
  if [ "$OK" = "1" ]; then
    ACTUAL="$(shasum -a 256 "$TMP" | awk '{print $1}')"
    if [ "$ACTUAL" != "$SHA" ]; then
      rm -f "$TMP"
      echo "下载文件校验失败（可能不完整），请重试，或在 https://nodejs.org 手动安装 Node 18+。"
      read -r _
      exit 1
    fi
    tar -xzf "$TMP" -C runtime && rm -f "$TMP"
    xattr -dr com.apple.quarantine "$NODE_DIR" 2>/dev/null || true
  else
    rm -f "$TMP"
    echo "下载失败（网络原因）。可重试，或在 https://nodejs.org 手动安装 Node 18+ 后再双击本文件。"
    read -r _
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
  echo "未找到可用的 Node：请重新完整解压本文件夹（保留 runtime/），或在 https://nodejs.org 安装 Node 18+。"
  read -r _
  exit 1
fi

# 首次运行：自动安装语音转写（引擎 + 模型，约 270MB）
if [ ! -f "stt/models/model.int8.onnx" ] || [ ! -d "stt/node_modules/sherpa-onnx-node" ]; then
  if [ "${SKIP_STT:-}" != "1" ]; then
    echo "首次运行：正在安装语音转写（引擎 + 模型，约 270MB，仅此一次）…"
    if ! bash stt/install.sh; then
      echo "语音转写安装失败，可稍后运行 stt/install.sh；先启动 App（可手动输入作答）。"
    fi
  fi
fi

exec "$NODE" server.mjs "$@"
