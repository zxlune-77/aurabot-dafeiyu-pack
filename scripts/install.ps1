# 一键铺文件：模块、人设、配置模板
# 用法：
#   .\scripts\install.ps1
#   .\scripts\install.ps1 -AurabotData "D:\...\plugins-data\aurabot"
param(
  [string]$AurabotData = "$env:USERPROFILE\.dsh\plugins-data\aurabot",
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

function Say($m) { Write-Host "  $m" -ForegroundColor Gray }
function Ok($m) { Write-Host "  [OK] $m" -ForegroundColor Green }
function Warn($m) { Write-Host "  [!] $m" -ForegroundColor Yellow }

Write-Host "`n大肥鱼整合包 · 安装`n" -ForegroundColor Cyan
Write-Host "仓库：$repo"
Write-Host "目标：$AurabotData`n"

if (-not (Test-Path $AurabotData)) {
  New-Item -ItemType Directory -Force -Path $AurabotData | Out-Null
  Warn "目标目录不存在，已新建。如果这不是 DSH 的数据目录，请用 -AurabotData 指定。"
}

# ---------- 1. 模块 ----------
Write-Host "[1/4] 模块"
foreach ($id in @('douyin', 'meme-wiki')) {
  $src = Join-Path $repo "modules\$id"
  $dst = Join-Path $AurabotData "modules\$id"
  if (-not (Test-Path $src)) { Warn "仓库里没有 modules\$id，跳过"; continue }
  if ((Test-Path $dst) -and -not $Force) {
    $bak = "$dst.bak-$stamp"
    Move-Item $dst $bak
    Say "已备份旧模块到 $(Split-Path $bak -Leaf)"
  } elseif (Test-Path $dst) {
    Remove-Item $dst -Recurse -Force
  }
  New-Item -ItemType Directory -Force -Path (Split-Path $dst -Parent) | Out-Null
  Copy-Item $src -Destination $dst -Recurse -Force
  Ok "modules\$id"
}

# ---------- 2. 人设 ----------
Write-Host "[2/4] 人设"
$personaDir = Join-Path $AurabotData 'personas'
New-Item -ItemType Directory -Force -Path $personaDir | Out-Null
$personaSrc = Join-Path $repo 'personas\dafeiyu.example.md'
$personaDst = Join-Path $personaDir 'dafeiyu.md'
if ((Test-Path $personaDst) -and -not $Force) {
  Copy-Item $personaDst "$personaDst.bak-$stamp"
  Say "旧人设已备份：dafeiyu.md.bak-$stamp"
}
if (Test-Path $personaSrc) {
  Copy-Item $personaSrc $personaDst -Force
  Ok "personas\dafeiyu.md（脱敏模板，改起来很快）"
} else {
  Warn "仓库里没人设模板"
}

# ---------- 3. 配置 ----------
Write-Host "[3/4] 配置"
$cfg = Join-Path $AurabotData 'config.json'
$example = Join-Path $repo 'config\config.example.json'
if (Test-Path $cfg) {
  Say "config.json 已存在，没动它（要重来就删掉再跑）"
} elseif (Test-Path $example) {
  Copy-Item $example $cfg
  Ok "已生成 config.json（所有密钥都是空的，去填）"
} else {
  Warn "仓库里没有 config.example.json"
}

# ---------- 4. 自检 ----------
Write-Host "[4/4] 自检"
$duty = Join-Path $AurabotData 'modules\douyin\lib\duty.mjs'
if (Test-Path $duty) {
  $text = Get-Content $duty -Raw -Encoding UTF8
  $need = @('checkGroupMention', 'grabImage|imageBufOf', 'makeVideoFile', 'stripThinkTags', 'sayInGroup')
  $miss = @()
  foreach ($n in $need) { if ($text -notmatch $n) { $miss += $n } }
  if ($miss.Count -eq 0) { Ok "抖音模块关键函数都在（是改过的版本）" }
  else { Warn ("这一版抖音模块缺：" + ($miss -join ', ') + '（可能是市场版覆盖了）') }
} else {
  Warn "没找到 modules\douyin\lib\duty.mjs"
}
$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) { Ok "node $(node -v)" } else { Warn "没找到 node（要 ≥ 22.13）" }

Write-Host "`n还需要你手动填的：" -ForegroundColor Cyan
Write-Host "  1) $cfg"
Write-Host "     ownerQQ / botQQ / model.provider / model.model"
Write-Host "     imageGen.baseUrl / imageGen.apiKey / imageGen.model"
Write-Host "     douyin.groupChat.groupName"
Write-Host "  2) 确认 dryRun=false、debug=false"
Write-Host "  3) 面板登录抖音（扫码一次）"
Write-Host "  4) 见 docs/INSTALL.md 第 8 节验收清单`n"
