# 安装本地语音转写（Windows）：sherpa-onnx 引擎 + SenseVoice 模型
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-Location (Split-Path -Parent $MyInvocation.MyCommand.Path)

# 优先使用项目内置 Node 的 npm
$runtime = Get-ChildItem -Path '..\runtime' -Directory -Filter 'node-v*-win-*' -ErrorAction SilentlyContinue | Select-Object -First 1
if ($runtime -and (Test-Path (Join-Path $runtime.FullName 'npm.cmd'))) {
  $env:PATH = $runtime.FullName + ';' + $env:PATH
  Write-Host "使用项目内置 Node：$($runtime.FullName)\node.exe"
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Host "未找到 npm：请先运行一次 start.bat 完成 Node 运行时安装。" -ForegroundColor Red
  exit 1
}

Write-Host "正在安装 sherpa-onnx-node（约 33MB）..."
npm install --no-audit --no-fund --cache .npm-cache
if ($LASTEXITCODE -ne 0) {
  Write-Host "默认源安装失败，改用国内 npm 镜像重试..." -ForegroundColor Yellow
  npm install --no-audit --no-fund --cache .npm-cache --registry https://registry.npmmirror.com
}
if ($LASTEXITCODE -ne 0) { Write-Host "npm install 失败" -ForegroundColor Red; exit 1 }

$models = Join-Path (Get-Location) 'models'
New-Item -ItemType Directory -Force -Path $models | Out-Null

$items = @(
  @{ Name = 'model.int8.onnx'; Sha = 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51' },
  @{ Name = 'tokens.txt';      Sha = 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc' }
)
$base = 'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/'
$fallback = 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/'

foreach ($it in $items) {
  $out = Join-Path $models $it.Name
  if (Test-Path $out) {
    if (((Get-FileHash $out -Algorithm SHA256).Hash.ToLower()) -eq $it.Sha) {
      Write-Host "已存在且校验通过: $($it.Name)"; continue
    }
  }
  $ok = $false
  foreach ($b in @($base, $fallback)) {
    $url = $b + $it.Name
    try {
      Write-Host "下载: $url"
      Invoke-WebRequest -Uri $url -OutFile ($out + '.part') -UseBasicParsing
      if (((Get-FileHash ($out + '.part') -Algorithm SHA256).Hash.ToLower()) -eq $it.Sha) {
        Move-Item -Force ($out + '.part') $out; $ok = $true; break
      }
      Write-Host "SHA 校验失败，尝试下一源" -ForegroundColor Yellow
      Remove-Item -Force ($out + '.part')
    } catch {
      Write-Host "下载失败，尝试下一源" -ForegroundColor Yellow
      Remove-Item -Force ($out + '.part') -ErrorAction SilentlyContinue
    }
  }
  if (-not $ok) { Write-Host "模型下载失败: $($it.Name)" -ForegroundColor Red; exit 1 }
}
Write-Host "语音转写安装完成"
