# 大肥鱼 · Aurabot 完整整合包

> 住在 QQ 和抖音里的 AI 鲸鱼娘：会聊天、会毒舌、会画图、会刷抖音、会自己写日记。
> 这是一个**可以直接跑起来的完整仓库**——插件源码、抖音群聊模块、梗维基模块、配置模板、安装脚本、踩坑记录全在里面。

![status](https://img.shields.io/badge/status-可用-brightgreen) ![node](https://img.shields.io/badge/node-%3E%3D22.13-blue) ![license](https://img.shields.io/badge/license-MIT-green)

👉 **[产品主页（在线预览）](https://zxlune-77.github.io/aurabot-dafeiyu-pack/)** —— 不想读 README 的话，看那个就行。

---

## 这是个啥

一句话：**把一个 QQ 机器人做成「有人味的鲸鱼娘」，再让她自己上抖音、进群聊、画图、发视频。**

技术上她是 [DeepSeek Harness](https://github.com/deepseek-harness) 的一个插件（[dsh-aurabot-qq](https://github.com/aureth-labs/dsh-aurabot-qq)，MIT）＋ 一个抖音浏览器自动化模块 ＋ 一个梗维基模块。
本仓库把这三样连同我们几个月踩出来的所有补丁、配置、文档一起打包，**clone 下来按步骤配一遍就能跑**。

- QQ 侧：靠 [SnowLuma](https://github.com/auri-ai/SnowLuma)（OneBot v11）接 QQ
- 抖音侧：Playwright/CDP 驱动一个独立 Edge 配置目录，真人在浏览器里怎么操作，她就怎么操作
- 模型：任何 OpenAI 兼容接口（我们用 Agnes AI 的 `agnes-3.0-flash`，免费档就够）

---

## 她能干什么

| 功能 | 说明 |
|---|---|
| 💬 QQ 私聊 / 群聊 | 真人感短句、毒舌、傲娇，会拆多条发、会发表情包和语音条 |
| 🎭 人设系统 | 单文件 personas，热加载，改完即生效；带隐私铁律和防提示注入 |
| 🧠 记忆 | 长期记忆库 + 向量检索 + 自动提炼，聊过的事会自己想起来 |
| 📔 空间日记 | 到点自己写说说发 QQ 空间，还能配自己画的图 |
| 🐟 抖音刷视频 | 自己刷推荐、点赞、评论、把好玩的视频分享给你 |
| 👥 抖音群聊 | 进群 @ 她她就说话，会接梗、会损人、还会点名 |
| 🖼️ 画图 | `[画图]描述` 就真画一张发出来，支持参考自己/群友的图 |
| 🎬 生成视频 | `[生成视频]描述` 真生成 5 秒视频发到群里 |
| 👀 看图 | 群友发的图她真能看见（抖音图片是加密的，这里走了「拍屏幕」的方案，见 docs/PITFALLS.md） |
| 🧩 梗维基 | 群里有人抛梗，她能查词库接住，不乱猜 |
| 🎵 B 站 / 点歌 / 直播 | 刷 B 站、评论、点歌、直播间弹幕与礼物统计（见原插件文档） |
| 🛠️ 扩展模块 | 模块市场 + 本地模块，自己写 JS 就能给她加技能 |

---

## 三分钟跑起来

### 0. 准备

- Windows（抖音模块用 Edge + CDP，目前只在 Windows 上验证过）
- Node.js **≥ 22.13**
- 一个 QQ 小号（别用主号）+ SnowLuma
- 一个 OpenAI 兼容的模型 key（免费也行）

### 1. 装插件

```powershell
# 把 plugin/ 整个目录放进 DSH 的 profile
$profile = "$env:USERPROFILE\.dsh\profiles\desktop"
# 仓库里的路径按你自己的来
Copy-Item .\plugin -Destination "$profile\node_modules\dsh-aurabot-qq" -Recurse -Force
```

或者直接在 DSH 里装官方版，再用 `docs/PATCHES.md` 里的改动覆盖：

```powershell
cd $profile; pnpm add dsh-aurabot-qq
```

> 插件源码只用了 Node 内置模块，**拷进去就能跑，不用 `pnpm install`**。
> 想用本地向量记忆（`models/` 那 23MB）再补一句 `pnpm add onnxruntime-node`。

### 2. 装模块 + 配置

```powershell
.\scripts\install.ps1
```

这个脚本会：拷模块 → 拷人设 → 生成 `config.json` 模板 → 把该填的地方列出来给你。

### 3. 填四个地方

打开 `%USERPROFILE%\.dsh\plugins-data\aurabot\config.json`：

| 字段 | 填什么 |
|---|---|
| `ownerQQ` | 你自己的 QQ（只有这个号算主人） |
| `botQQ` | 机器人的 QQ |
| `imageGen.apiKey` / `imageGen.baseUrl` | 画图和识图用的 key + 接口地址（OpenAI 兼容） |
| `douyin.groupChat.groupName` | 你要她待的抖音群名 |

模型在 DSH 的 provider 里配，`model.provider` / `model.model` 指过去就行。

### 4. 抖音第一跑

```powershell
# 面板里点「登录抖音」，扫码；然后
curl "http://127.0.0.1:<端口>/aurabot/api/douyin/group"
```

第一次跑会开一个独立 Edge 窗口，扫码登录一次，之后 cookie 存在 `plugins-data\aurabot\douyin\edge-profile`。

---

## 目录结构

```
.
├── plugin/                     # dsh-aurabot-qq 插件源码（MIT，含我们的补丁）
│   ├── src/                    # 插件主程序（QQ/群聊/记忆/日记/B站…）
│   ├── client/                 # DSH 面板前端
│   ├── personas/               # 自带人设
│   ├── models/                 # 本地向量模型（23MB，给记忆检索用）
│   └── cordis.patch.yml        # DSH 插件补丁描述
├── modules/
│   ├── douyin/                 # 刷抖音 + 群聊（改动最多，注释最全）
│   └── meme-wiki/              # 梗维基
├── personas/
│   └── dafeiyu.example.md      # 脱敏版人设模板
├── config/
│   └── config.example.json     # 脱敏版配置（所有 key 都是空的）
├── docs/
│   ├── INSTALL.md              # 详细安装 / 排错
│   ├── FEATURES.md             # 每个功能怎么用
│   ├── PATCHES.md              # 我们对上游改了哪些行、为什么
│   └── PITFALLS.md             # 踩过的坑（最值钱的部分）
├── scripts/
│   ├── install.ps1             # 一键铺文件
│   └── douyin-module-guard.ps1 # 模块被市场覆盖时自动还原
└── LICENSE
```

---

## 架构（为什么这么设计）

```mermaid
flowchart LR
    QQ[QQ 用户] -->|消息| SL[SnowLuma / OneBot]
    SL --> HUB[aurabot hub]
    HUB -->|拼好上下文| M[模型<br/>OpenAI 兼容]
    M -->|回复| HUB --> SL --> QQ

    DY[抖音网页] -->|CDP| MOD[douyin 模块]
    MOD -->|读群/发群| DY
    MOD -->|群聊 prompt| HUB
    HUB -->|画图/识图| IMG[生图 & 识图接口]
```

两个关键取舍：

1. **QQ 走协议，抖音走浏览器。** QQ 有成熟协议端；抖音群没有开放接口，只能真浏览器操作。代价是慢、怕改版，好处是「和真人一模一样」——连 @ 和引用都能做。
2. **抖音那边不给她开工具，只给她一句话。** 群聊 prompt 里明写「这一轮不能用工具」，所有动作（画图/发视频/发图）由模块识别 `[标记]` 后代劳。既稳，又不会让她在群里乱调工具。

---

## 别忘了看踩坑记录

[docs/PITFALLS.md](docs/PITFALLS.md) 是这仓库里最省时间的文件。里面每一条都是真花了几小时才查出来的，比如：

- 抖音聊天里的**图片是加密的**，按地址下载只能拿到乱码 → 必须从页面 canvas 里「拍」
- 抖音同一账号开第二个聊天页**永远白屏**
- `dryRun: true` 会让她所有消息**静默消失**，调试开关还会顺手把 dryRun 打开
- 模块市场自动更新会**覆盖本地改动** → 配个守卫任务
- 会话冷却退避原来是**分钟级**，表现就是「她突然不理人」

---

## 许可与致谢

- 插件本体：[dsh-aurabot-qq](https://github.com/aureth-labs/dsh-aurabot-qq)（MIT）——本仓库对它的改动见 `docs/PATCHES.md`
- 抖音 / 梗维基模块：社区模块改的，保留原作者 LICENSE
- 本项目新增的补丁与文档：MIT，随便用

**这是一个个人向整合包**：里面的「大肥鱼」人设是某个人的私有设定，发布时已脱敏。你可以拿它当模板，改成你自己的角色——人设、群名、外观描述都在明面上，改起来很快。
