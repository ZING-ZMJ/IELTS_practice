#!/bin/bash
# 一次性下载 SenseVoice int8 模型 + tokens（共约 240MB），SHA-256 校验，
# 国内优先 hf-mirror.com，失败回退 huggingface.co。重复运行会跳过已就绪文件。
set -u
DIR="$(cd "$(dirname "$0")" && pwd)"
MODELS="$DIR/models"
mkdir -p "$MODELS"

MODEL_URL="https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx"
MODEL_SHA="c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51"
TOKENS_URL="https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt"
TOKENS_SHA="f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc"

fetch_verify() {
  local url="$1" sha="$2" out="$3"
  if [ -f "$out" ] && [ "$(shasum -a 256 "$out" 2>/dev/null | awk '{print $1}')" = "$sha" ]; then
    echo "已存在且校验通过: $out"
    return 0
  fi
  local tmp="$out.part"
  rm -f "$tmp"
  # 国内优先走 hf-mirror，其次直连 huggingface
  for mirror in hf-mirror huggingface; do
    local u="$url"
    if [ "$mirror" = "hf-mirror" ]; then u=$(echo "$url" | sed 's#https://huggingface.co#https://hf-mirror.com#'); fi
    echo "下载 ($mirror): $u"
    if curl -L --fail --connect-timeout 15 --max-time 900 --retry 2 -C - -o "$tmp" "$u"; then
      if [ "$(shasum -a 256 "$tmp" 2>/dev/null | awk '{print $1}')" = "$sha" ]; then
        mv "$tmp" "$out"
        echo "校验通过: $out"
        return 0
      else
        echo "SHA 校验失败，尝试下一源"
        rm -f "$tmp"
      fi
    else
      echo "下载失败（退出码 $?），尝试下一源"
      rm -f "$tmp"
    fi
  done
  return 1
}

fetch_verify "$MODEL_URL" "$MODEL_SHA" "$MODELS/model.int8.onnx" || { echo "模型下载失败"; exit 1; }
fetch_verify "$TOKENS_URL" "$TOKENS_SHA" "$MODELS/tokens.txt" || { echo "tokens 下载失败"; exit 1; }
touch "$MODELS/.ready"
echo "全部就绪: $MODELS"
