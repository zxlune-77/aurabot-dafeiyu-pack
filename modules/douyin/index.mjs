const __lib = globalThis.aurabot.lib // 插件内部源码（复制出来后靠它找到插件里的文件）
// 社区模块（原内置）：刷抖音。专用浏览器里登录一次；定时自己刷推荐、点赞、评论（特别想让主人看的会在评论里真·@主人），看到好玩的分享给主人（抖音私信 / QQ）；
// 别人发来抖音链接，她也能点开看完再聊。浏览 / 点赞 / 评论 / 分享各有权限（面板「权限」页），默认仅主人。

import { createDouyin } from './lib/duty.mjs'
const { defineTool, str, int } = __lib('tools/tools.js')
const { profileToolVisible, profilePermits } = __lib('chat/access.js')

export default {
  id: 'douyin',
  name: '刷抖音',
  version: '2.2.0',
  api: 1,
  description: '用专用浏览器刷抖音：看推荐、点赞评论，把好玩的视频分享给主人，也能看别人发来的抖音链接。',
  tab: 'douyin',
  setup(api) {
    const { hub, http } = api.core
    // 主人的抖音号只由「核对」写入（面板存配置时不能直接改 secUid）
    const setOwner = (owner) => api.setConfig((cur) => ({ ...cur, douyin: { ...cur.douyin, owner } }))
    // 出站治理面：旧主仓没有 api.proactive 时为 undefined，duty 内部可选链降级回 hub.sendText。
    const dy = createDouyin({ getConfig: api.config, setOwner, hub, memory: api.lazy('memory'), meme: api.lazy('meme-wiki'), log: api.log, proactive: api.proactive })
    api.every(60_000, () => dy.tick(), '刷抖音')
    // 群聊：定时器 333ms（暴走模式要「每秒三次」地看群）；普通检查由 duty 的 gapMs(20 秒)兜着，暴走按 nextAt 一句句发
    api.every(333, () => dy.checkGroupMention('定时'), '抖音群聊')
    api.onDispose(() => dy.dispose())

    api.tool(({ chat, sessionId }) => {
      const cfg = api.config()
      if (!cfg.douyin.enabled || chat.kind === 'system') return []
      // 执行时再查一遍权限（面板可能刚改过）
      const guarded = (key, run) => async (args) => {
        const c = api.config()
        if (!c.douyin.enabled) return { ok: false, message: '抖音没打开' }
        const p = profilePermits(c, key, chat, hub.turnSendersAllOwner(sessionId))
        if (!p.ok) return p
        return run(args)
      }
      const tools = []
      if (profileToolVisible(cfg, 'douyinBrowse', chat)) {
        tools.push(defineTool({
          name: 'douyin_watch',
          description: '打开一个抖音视频看看：读标题、分类、内容摘要和热评，看完再聊。别人发来抖音链接（v.douyin.com 短链也行）时用。',
          properties: { link: str('抖音视频链接或 v.douyin.com 短链') },
          required: ['link'],
          execute: guarded('douyinBrowse', ({ link }) => dy.watch(String(link || ''))),
        }))
        tools.push(defineTool({
          name: 'douyin_recent',
          description: '查最近刷过的抖音视频及真实链接。有人问刚才刷了什么、要分享或评论刚看过的视频时先用；没有记录就如实说。',
          properties: {},
          execute: guarded('douyinBrowse', async () => {
            const videos = dy.recentVideos()
            return { ok: true, message: videos.length ? videos.map((v) => `《${v.title || '无标题'}》${v.url}`).join('\n') : '最近没有能找到链接的视频记录', videos }
          }),
        }))
        tools.push(defineTool({
          name: 'douyin_browse',
          description: '现在去刷一会儿抖音推荐，有人让你去刷抖音、找个视频给他时用。只是开始刷：要几分钟，刷完系统会把结果（看了什么、分享了哪个）告诉你，在那之前别说已经分享了 / 已经发了。主人开口要的话，这轮一定会挑一个分享给主人。',
          properties: {},
          execute: guarded('douyinBrowse', async () => dy.browse({ ownerAsked: hub.turnHasOwner(sessionId), report: chat })),
        }))
      }
      if (profileToolVisible(cfg, 'douyinShareOwner', chat)) tools.push(defineTool({
        name: 'douyin_share_owner',
        description: '主人明确要求分享某个抖音视频给自己时用；link 填真实链接或视频 id。发到面板设置的抖音私信、QQ 或两边。',
        properties: { link: str('抖音视频链接或视频 id') },
        required: ['link'],
        execute: guarded('douyinShareOwner', ({ link }) => dy.shareVideo(String(link || ''))),
      }))
      // 群聊额度（主人 2026-11-15 要的）：默认每天 100 句，她自己判断不够可以往上调，最高 150。
      // 只在自己的私聊里给这个工具——群里不给，免得群友一句话就把她的额度忽悠上去。
      if (chat.kind === 'private') tools.push(defineTool({
        name: 'douyin_quota',
        description: '查或调「今天还能在抖音群里说几句」。不填参数＝只查（已经说了几句、还剩几句）；填 value＝把今天的额度改成 value 句，只能在 100~150 之间往高调。群里聊得正热、你觉得 100 句不够用的时候可以自己调高，但每多说一句都花主人的钱，别为了多说话乱调，主人给你定死的那天也别动。',
        properties: { value: int('今天的额度，100~150 的整数；不填就只查不改') },
        execute: async ({ value }) => {
          if (!api.config().douyin.enabled) return { ok: false, message: '抖音没打开' }
          return dy.quotaSet(value)
        },
      }))
      if (profileToolVisible(cfg, 'douyinDm', chat)) tools.push(defineTool({
        name: 'douyin_send_dm',
        description: '主人明确要求你给某个抖音用户发私信时用。target 填对方的主页链接或抖音号，text 是要说的话（300 字以内）。只发给主人指定的人。',
        properties: { target: str('对方抖音主页链接或抖音号'), text: str('要说的话') },
        required: ['target', 'text'],
        execute: guarded('douyinDm', ({ target, text }) => dy.directDm({ target, text })),
      }))
      if (profileToolVisible(cfg, 'douyinLike', chat)) tools.push(defineTool({
        name: 'douyin_like',
        description: '给一个抖音视频点赞。有人明确让你点赞时用。link 填视频链接。',
        properties: { link: str('抖音视频链接') },
        required: ['link'],
        execute: guarded('douyinLike', ({ link }) => dy.likeVideo(String(link || ''))),
      }))
      if (profileToolVisible(cfg, 'douyinComment', chat)) tools.push(defineTool({
        name: 'douyin_comment',
        description: '在一个抖音视频下发评论。有人明确让你去评论时用。link 填视频链接，text 是评论内容（100 字以内）。',
        properties: { link: str('抖音视频链接'), text: str('评论内容') },
        required: ['link', 'text'],
        execute: guarded('douyinComment', ({ link, text }) => dy.commentVideo(String(link || ''), String(text || ''))),
      }))
      return tools
    })

    // 面板：/douyin/state 只读文件，绝不为了显示状态去开浏览器
    api.route('/douyin/state', async () => ({ ok: true, ...dy.state() }))
    api.route('/douyin/account', async () => dy.account(true))
    api.route('/douyin/login', async () => dy.loginStep(true))
    api.route('/douyin/login/status', async () => dy.loginStep(false))
    api.route('/douyin/window', async (req) => {
      const b = await http.body(req).catch(() => ({}))
      return dy.showWindow(Boolean(b?.visible))
    })
    api.route('/douyin/run', async () => dy.browse())
    api.route('/douyin/dms', async () => dy.checkOwnerDms())
    // 群聊（B 模式）：只回主人在指定群里 @ 她，别的群聊不理。面板/调试用，正常由 tick 每 2 分钟自动跑。
    api.route('/douyin/group', async () => dy.checkGroupMention('面板'))
    // 早间问候：每天第一次到点自动在群里打声招呼；面板/主人现叫也走这里，立刻发一次
    api.route('/douyin/group-greet', async () => dy.groupGreet(true))
    // 让她在群里道个歉（主人现叫用）
    api.route('/douyin/group-apologize', async () => dy.groupGreet(true, 'apologize'))
    // 让她去跟群里那个豆包打声招呼（主人现叫用）
    api.route('/douyin/group-hello', async () => dy.groupGreet(true, 'hello'))
    // 让她主动去戳豆包闲聊（毒舌版，「没人理我咱俩聊会儿呗」）
    api.route('/douyin/group-chat-baodou', async () => dy.groupGreet(true, 'chat'))
    // 让她在群里照着主人说的意思回一句（主人现叫用）
    api.route('/douyin/group-say', async (req) => {
      const u = new URL(String(req?.url || ''), 'http://x')
      return dy.groupSay(u.searchParams.get('text') || '')
    })
    // 让她在抖音私信里跟主人说一句（2026-11-18 主人要求：以后调语气在这里测，别拿去群里试）
    api.route('/douyin/say-owner', async (req) => {
      const u = new URL(String(req?.url || ''), 'http://x')
      const note = u.searchParams.get('text') || ''
      if (!note.trim()) return { ok: false, message: '要说的话没给' }
      await dy.tellOwnerDm(note)
      return { ok: true, message: '让她去抖音私信说了' }
    })
    // 冷场起话题：群里半天没人说话时她自己找个话头（也能手动叫一次）
    api.route('/douyin/group-cold-start', async () => dy.coldStartNow())
    // 让她在群里嘚瑟一下最近长进的本事（认人 / 看视频 / 甩表情包 / 自己找话）
    api.route('/douyin/group-upgrade', async () => dy.groupGreet(true, 'upgrade'))
    // 直播彩排：弹幕 → 她回一句（只出文字，不发到任何聊天）
    api.route('/douyin/rehearse-say', async (req) => {
      const u = new URL(String(req?.url || ''), 'http://x')
      try { return await dy.rehearseSay(u.searchParams.get('text') || '') } catch (error) { return { ok: false, message: error.message } }
    })
    // 直播彩排：把一句话合成语音，返回文件路径
    api.route('/douyin/rehearse-tts', async (req) => {
      const u = new URL(String(req?.url || ''), 'http://x')
      try { return await dy.rehearseTts(u.searchParams.get('text') || '') } catch (error) { return { ok: false, message: error.message } }
    })
    // 诊断：群里那段「她自己说过的话」到底有没有接上（2026-11-21）
    api.route('/douyin/mem-probe', async () => {
      const m = api.lazy ? api.lazy('memory') : null
      const has = Boolean(m && typeof m.selfLines === 'function')
      let lines = []
      try { if (has) lines = m.selfLines({ limit: 3, maxChars: 40 }) } catch (error) { lines = ['ERR ' + error.message] }
      return { ok: true, hasSelfLines: has, count: lines.length, sample: lines.map((x) => x.text) }
    })
    // 诊断：分享面板里有哪些人 / 群（2026-11-20 查「能不能把视频以原生卡片分享进群」）
    api.route('/douyin/share-panel', async (req) => {
      const u = new URL(String(req?.url || ''), 'http://x')
      return dy.probeSharePanel(u.searchParams.get('id') || '')
    })
    // 让她把刷过的视频发出去（2026-11-20）：私信最多三个，群里只发一个
    api.route('/douyin/share-video', async (req) => {
      const u = new URL(String(req?.url || ''), 'http://x')
      return dy.sendWatchedVideos({
        to: u.searchParams.get('to') === 'group' ? 'group' : 'dm',
        count: Number(u.searchParams.get('count') || 0) || 0,
        id: u.searchParams.get('id') || '',
      })
    })
    // 手动画一张图发到当前抖音会话（面板 / 调试用）
    api.route('/douyin/draw', async (req) => {
      const u = new URL(String(req?.url || ''), 'http://x')
      return dy.drawNow(u.searchParams.get('prompt') || '')
    })
    // 暴躁连喷（主人 2026-11-15 要的戏）：连喷 N 句怼豆包；mode=super 是 2026-11-22 加的超级暴走（更快更狠）
    api.route('/douyin/group-burst', async (req) => {
      const u = new URL(String(req?.url || ''), 'http://x')
      const n = Number(u.searchParams.get('count')) || 12
      const mode = u.searchParams.get('mode') === 'super' ? 'super' : 'normal'
      return dy.startBurst(n, mode)
    })
    api.route('/douyin/group-burst-state', async () => ({ ok: true, burst: dy.burstState() }))
    // 立刻停连喷（主人叫停 / 面板按钮）
    api.route('/douyin/group-burst-stop', async () => dy.stopBurst('主人叫停'))
    // 群聊额度：不带 value 只查（面板 / 调试用），带 value 就是改今天的额度
    api.route('/douyin/quota', async (req) => {
      const u = new URL(String(req?.url || ''), 'http://x')
      return dy.quotaSet(u.searchParams.get('value') || '')
    })
    api.route('/douyin/confirm-owner', async (req) => {
      const b = await http.body(req).catch(() => ({}))
      return dy.confirmOwner(String(b?.input ?? api.config().douyin.owner.input ?? ''))
    })
    return dy
  },
}
