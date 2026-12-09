# 安装与排错

---

## 0. 前置

| 需要 | 说明 |
|---|---|
| Windows 10/11 | 抖音模块用 Edge + CDP，目前只在 Windows 验证过 |
| Node.js ≥ 22.13 | `node -v` 看一眼 |
| DeepSeek Harness | 插件要装在它的 profile 里 |
| SnowLuma | OneBot v11 实现，负责真的收发 QQ |
| 模型 key | 任何 OpenAI 兼容接口；带 vision 的更好（识图、看图） |
| 一个 QQ 小号 | **别用主号**，有封号风险 |

---

## 1. 装插件

### 方式 A：用仓库里的源码（推荐，带全部补丁）

```powershell
$profile = "$env:USERPROFILE\.dsh\profiles\desktop"
# 先备份旧的
if (Test-Path "$profile\node_modules\dsh-aurabot-qq") {
  Copy-Item "$profile\node_modules\dsh-aurabot-qq" "$env:USERPROFILE\dsh-backups\aurabot-old" -Recurse -Force
  Remove-Item "$profile\node_modules\dsh-aurabot-qq" -Recurse -Force
}
Copy-Item .\plugin -Destination "$profile\node_modules\dsh-aurabot-qq" -Recurse -Force
```

然后重启 DSH，面板里就能看到 Aurabot。

> 插件源码只用 Node 内置模块，**不需要 `pnpm install`**。
> 要用 `plugin/models` 里的本地向量模型，再补 `pnpm add onnxruntime-node`（可选）。

### 方式 B：装官方版再覆盖补丁

```powershell
cd "$env:USERPROFILE\.dsh\profiles\desktop"
pnpm remove dsh-aurabot-qq
pnpm add dsh-aurabot-qq
# 再按 docs/PATCHES.md 手动改那几个文件
```

> 官方版的优点是干净；缺点是每次升级补丁都要重打。仓库版反过来。

---

## 2. 铺模块和人设

```powershell
.\scripts\install.ps1
```

它做的事：

1. 把 `modules/douyin`、`modules/meme-wiki` 拷到 `%USERPROFILE%\.dsh\plugins-data\aurabot\modules\`
2. 把人设拷到 `personas\dafeiyu.md`（已存在就备份）
3. 没有 `config.json` 就用 `config/config.example.json` 生成一份
4. 打印「还需要你填的字段」

---

## 3. 配模型

在 DSH 的 provider 设置里加一个（OpenAI 协议）：

| 字段 | 填什么 |
|---|---|
| 接口地址 | `https://你的服务商/v1`（**别重复写 `https://`**） |
| API Key | `sk-...` |
| 上下文上限 | 按服务商算，512K = **524288**（512×1024） |

然后在 `config.json` 里指过去：

```json
"model": { "provider": "你的provider", "model": "你的模型", "reasoningEffort": "low" }
```

> `reasoningEffort` 建议：群聊 `low`（快、省、别想太多），私聊可以留空跟默认。
> 她的人设 9~10KB，推理档太低会「只抓大方向」，细节要求会丢。

---

## 4. 配 Aurabot

打开 `%USERPROFILE%\.dsh\plugins-data\aurabot\config.json`，至少填：

```json
{
  "enabled": true,
  "dryRun": false,
  "debug": false,
  "botQQ": "机器人的QQ",
  "ownerQQ": "你的QQ",
  "ownerName": "主人",
  "imageGen": { "baseUrl": "https://.../v1", "apiKey": "sk-...", "model": "生图模型" },
  "douyin": { "groupChat": { "groupName": "你的抖音群名" } }
}
```

**`dryRun` 和 `debug` 必须都是 `false`**，否则她的消息会静默消失（见 PITFALLS #2）。

---

## 5. 接 QQ（SnowLuma）

1. 装 SnowLuma，登录机器人 QQ
2. 用 OneBot v11 的 **WebSocket 反向** 或正向连到 Aurabot 面板里填的地址
3. 面板「连接测试」通过后，给机器人发一句私聊试试

群聊需要在群设置里允许机器人发言，别被群管插件拦。

---

## 6. 抖音

```powershell
# 1) 面板点「登录抖音」，扫码
# 2) 验证登录
curl "http://127.0.0.1:<DSH端口>/aurabot/api/douyin/account"
# 3) 手动跑一次群检查
curl "http://127.0.0.1:<DSH端口>/aurabot/api/douyin/group"
```

- 端口在 `modules-data\pet\host.json` 的 `baseUrl` 里（DSH GUI 端口）
- 第一次会开一个独立 Edge 窗口；之后 cookie 常驻 `douyin\edge-profile`，别删
- 想看她看到啥：面板「抖音」页有实时状态，或者直接看那个 Edge 窗口

---

## 7. 模块守卫（强烈建议）

> 仓库里的模块已经去掉了 `.aurabot-source.json`，模块市场不会把它当成「市场版」自动更新。
> 但如果你在面板里手动点了「更新」，还是会被覆盖——所以才要挂守卫。

模块市场会自动更新，覆盖本地改动。挂一个计划任务：

```powershell
# 先做一份备份（脚本会找最新的 douyin-module-patched-*.zip）
Compress-Archive -Path "$env:USERPROFILE\.dsh\plugins-data\aurabot\modules\douyin\*" `
  -DestinationPath "$env:USERPROFILE\dsh-backups\douyin-module-patched-$(Get-Date -Format yyyyMMdd-HHmm).zip" -Force

# 注册每 10 分钟检查一次
$action = New-ScheduledTaskAction -Execute "powershell.exe" `
  -Argument "-NoProfile -WindowStyle Hidden -File `"$PWD\scripts\douyin-module-guard.ps1`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName "AurabotDouyinModuleGuard" -Action $action -Trigger $trigger -Force
```

---

## 8. 验收清单

跑完这些，基本就通了：

- [ ] 私聊她一句，有回复
- [ ] 群里 @ 她，有回复
- [ ] 让她「画一张你自己」→ 真的收到图
- [ ] 抖音群里 @ 她 → 她回话（看日志 `群里叫她的消息`）
- [ ] 抖音群发一张图 + @她「这图啥意思」→ 她说得出画面内容
- [ ] `dryRun` / `debug` 都是 false

---

## 9. 常见问题

| 现象 | 先看 |
|---|---|
| 她说的话群里没有 | PITFALLS #2（dryRun） |
| 她半天不理人 | PITFALLS #1（退避） |
| 群里一直在「正在忙」 | PITFALLS #3（busy 锁） |
| 她看不懂图 | PITFALLS #5 #6 |
| 模块功能突然没了 | PITFALLS #13（市场覆盖） |
| 会话起不来 / toolCallId 报错 | PITFALLS #16 |
| 抽风的回复越来越像客服 | 检查 `reasoningEffort` 和人设是否被记忆库里的旧条目压住 |

---

## 10. 目录速查

```
%USERPROFILE%\.dsh\
├── profiles\desktop\node_modules\dsh-aurabot-qq\   # 插件
└── plugins-data\aurabot\
    ├── config.json                  # 主配置（别提交到 git）
    ├── personas\dafeiyu.md          # 人设（热加载）
    ├── douyin.json                  # 抖音运行状态（别提交）
    ├── sessions.json                # 会话映射（坏了可以删）
    ├── modules\                     # 模块
    ├── modules-data\                # 模块自己的数据
    ├── logs\                        # 日志（排错第一现场）
    └── douyin\edge-profile\         # 抖音登录态
```

**这几个千万别提交到 git**：`config.json`、`sessions.json`、`douyin.json`、`logs/`、`edge-profile/`、任何 `*.sqlite`。
