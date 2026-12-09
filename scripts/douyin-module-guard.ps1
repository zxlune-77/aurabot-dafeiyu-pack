# 抖音模块守卫：模块被市场版本覆盖（关键函数消失）时自动还原 + 可选 QQ 通知
#
# 用法：
#   1) 先做一份备份：douyin-module-patched-*.zip 放在 -BackupDir 里
#   2) 注册计划任务，每 10 分钟跑一次：
#      $action  = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -File `"<这个文件的绝对路径>`""
#      $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 10)
#      Register-ScheduledTask -TaskName "AurabotDouyinModuleGuard" -Action $action -Trigger $trigger
#
# 想收 QQ 通知就传 -NotifyQQ，并把 OneBot 的 HTTP 接口地址填到 -OneBotHttp
param(
  [string]$AurabotData = "$env:USERPROFILE\.dsh\plugins-data\aurabot",
  [string]$BackupDir = "$env:USERPROFILE\dsh-backups",
  [string]$NotifyQQ = '',
  [string]$OneBotHttp = 'http://127.0.0.1:3000'
)

$ErrorActionPreference = 'SilentlyContinue'
$moduleDir = Join-Path $AurabotData 'modules\douyin'
$logFile = Join-Path $BackupDir 'douyin-guard.log'
$hostJson = Join-Path $AurabotData 'modules-data\pet\host.json'

function Log($msg) {
  Add-Content -Path $logFile -Value ("{0} {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg) -Encoding UTF8
}

if (-not (Test-Path $BackupDir)) { New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null }

# 关键函数：改过的版本一定有这些；市场版没有
$duty = Join-Path $moduleDir 'lib\duty.mjs'
$needed = @('checkGroupMention', 'makeVideoFile', 'stripThinkTags', 'sayInGroup', 'imageBufOf')
$missing = @()
if (Test-Path $duty) {
  $text = Get-Content $duty -Raw -Encoding UTF8
  foreach ($m in $needed) { if ($text -notmatch [regex]::Escape($m)) { $missing += $m } }
} else {
  $missing += 'duty.mjs 不见了'
}

if ($missing.Count -eq 0) { exit 0 }
Log ("检测到模块被覆盖，缺: " + ($missing -join ', '))

$zip = Get-ChildItem $BackupDir -Filter "douyin-module-patched-*.zip" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $zip) { Log "没有找到备份 zip，放弃还原"; exit 1 }

# 先把坏掉的现状存一份，方便回头看
$broken = Join-Path $BackupDir ("douyin-broken-" + (Get-Date -Format 'yyyyMMdd-HHmmss') + ".zip")
Compress-Archive -Path (Join-Path $moduleDir '*') -DestinationPath $broken -Force

Add-Type -AssemblyName System.IO.Compression.FileSystem
$z = [System.IO.Compression.ZipFile]::OpenRead($zip.FullName)
foreach ($e in $z.Entries) {
  if ($e.Length -eq 0) { continue }
  $dest = Join-Path $moduleDir $e.FullName
  $dir = Split-Path $dest
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, $dest, $true)
}
$z.Dispose()
Log ("已从 " + $zip.Name + " 还原；坏版本备份在 " + (Split-Path $broken -Leaf))

# 让插件重新加载模块
try {
  $base = (Get-Content $hostJson -Raw -Encoding UTF8 | ConvertFrom-Json).baseUrl.TrimEnd('/')
  Invoke-WebRequest -UseBasicParsing -Method POST -Uri "$base/aurabot/api/modules/reload" `
    -Body '{"id":"douyin"}' -ContentType 'application/json' -TimeoutSec 120 | Out-Null
  Log "已重新加载模块"
} catch { Log ("重新加载失败: " + $_.Exception.Message) }

# 可选：QQ 通知
if ($NotifyQQ) {
  try {
    $msg = "抖音模块刚被市场版覆盖了（群聊/画图/视频功能会丢），已经自动还原。"
    $uri = "$OneBotHttp/send_private_msg?user_id=$NotifyQQ&message=" + [uri]::EscapeDataString($msg)
    Invoke-WebRequest -UseBasicParsing -Uri $uri -TimeoutSec 20 | Out-Null
    Log "已 QQ 通知"
  } catch { Log ("QQ 通知失败: " + $_.Exception.Message) }
}
