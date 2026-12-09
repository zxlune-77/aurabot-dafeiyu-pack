// QQ 空间：发说说 + 空间日记（每天 N 次，时间窗里随机，结合当天聊天）。

import { dataDir, readJson, writeJson } from '../core/store.js'
import { fetchImage } from '../core/net.js'
import { windowMinutes } from '../core/time-window.js'
import { resolveAudience } from './qzone-audience.js'
import { cleanOutboundText } from '../chat/reply.js'

const toMin = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number)
  return h * 60 + m
}
const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** 给某一天排日记时间：窗口内随机 n 个时刻，两两间隔 ≥ gap 分钟。纯函数（rand 可注入）。 */
export function planDiaryTimes({ timesPerDay, windowStart, windowEnd, minGapMinutes }, rand = Math.random) {
  const a = toMin(windowStart)
  const b = toMin(windowEnd)
  const n = Math.max(0, Math.round(timesPerDay))
  // 跨天窗口（如 22:00–02:00）按绕回后的跨度排；from === to 与 proactive-policy 口径一致，视为全天。
  const span = windowMinutes(a, b)
  if (n === 0 || span <= 0) return []
  const gap = Math.min(minGapMinutes, Math.floor(span / Math.max(n, 1)))
  for (let attempt = 0; attempt < 200; attempt++) {
    // 先在「窗口内偏移」上排，保证跨天时两两间隔仍按真实先后算
    const offsets = Array.from({ length: n }, () => Math.floor(rand() * span)).sort((x, y) => x - y)
    if (offsets.every((p, i) => i === 0 || p - offsets[i - 1] >= gap)) {
      return offsets.map((off) => ((a + off) % 1440 + 1440) % 1440).sort((x, y) => x - y)
    }
  }
  // 实在排不开就均分
  return Array.from({ length: n }, (_, i) => Math.floor((span / n) * (i + 0.5)))
    .map((off) => ((a + off) % 1440 + 1440) % 1440).sort((x, y) => x - y)
}

/**
 * 模型偶尔会把这次用的提示词连同聊天片段一起复读进正文（#654：说说正文里出现
 * 「【写空间日记】现在是 …」「今天你在 QQ 上的聊天片段…」「请用你自己的口吻写…」）。
 * 提示词是我们刚拼的，原样还留着，就按整段 → 逐行两种粒度删掉；
 * 模型改了措辞时，再按段落兜底：整段带日记提示词标记的段落一律丢掉。
 */
export function stripPromptLeak(text, parts = []) {
  let out = String(text || '')
  const swallow = (piece) => {
    if (!piece) return
    if (out.includes(piece)) out = out.split(piece).join('')
  }
  for (const part of parts) {
    swallow(String(part || ''))
    for (const line of String(part || '').split('\n')) {
      const trimmed = line.trim()
      if (trimmed.length >= 8) swallow(trimmed)
    }
  }
  const leakMark = /【(写空间日记|空间图文日记)】/
  const blocks = out.split(/\n{2,}/).filter((block) => !leakMark.test(block) && !block.trim().startsWith('今天你在 QQ 上的聊天片段'))
  return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()
}

export function createQzone({ getConfig, onebot, hub, log, onDiary, pickImage, composeDiary }) {
  const file = () => dataDir('diary.json')
  const state = () => readJson(file(), () => ({ plan: { day: '', times: [], done: [] }, history: [] }))
  const save = (s) => writeJson(file(), s)
  let busy = false

  async function post(content, { images = [], visibility, beforeSend } = {}) {
    const cfg = getConfig()
    const text = cleanOutboundText(content, { warn: (message) => log.warn(`空间：${message}`) }).trim()
    if (!text) return { ok: false, message: '说说是空的' }
    // 面板定的范围说了算；单次请求只能收窄成「仅自己」，不能扩大。
    let audience
    try { audience = resolveAudience(cfg, visibility) } catch (error) { return { ok: false, message: error.message } }
    if (!cfg.enabled) return { ok: false, message: '总开关关着' }
    if (cfg.dryRun) {
      log.info(`试运行：本来要发说说（${audience.label}）：${text.slice(0, 60)}`)
      return { ok: true, tid: '', dryRun: true, visibility: audience.visibility, label: audience.label, target_uins: audience.target_uins || [] }
    }
    const imgs = []
    const imageIndexes = []
    for (const [index, src] of images.entries()) {
      try {
        imgs.push('base64://' + (await fetchImage(src, { maxBytes: 1024 * 1024 * 1024 })).toString('base64'))
        imageIndexes.push(index)
      } catch (error) {
        log.warn('说说配图读不到，跳过：', error.message)
      }
    }
    try {
      // 下载图片可能花几秒，发布前用最新配置再算一次，免得中途改了范围还按旧的发出去。
      const latest = getConfig()
      audience = resolveAudience(latest, visibility)
      if (!latest.enabled || latest.dryRun) return { ok: false, message: '发布前开关已变化，本次未发布。' }
      beforeSend?.()
      // 说说走 QQ 空间（公开 / 部分好友可见），**不是私聊主人**，所以不进出站门闸：
      // 主动发言策略治理的是「主动私聊当前 owner」这个场景（设计稿 §2 范围），
      // 空间动态不影响主人的私聊体验，也没有「打扰主人几次」的额度概念。
      // 它有自己的开关（qzone.enabled / visibility）和 dryRun，不走 proactive 账本。
      const r = await onebot.call('send_qzone_msg', { content: text, ugc_right: audience.ugc_right, ...(audience.target_uins ? { target_uins: audience.target_uins } : {}), ...(imgs.length ? { images: imgs } : {}) }, { timeoutMs: 60000 })
      const tid = String(r?.tid ?? r?.id ?? r ?? '')
      log.info(`发了一条说说（${audience.label}，tid ${tid || '?'}）`)
      return { ok: true, tid, visibility: audience.visibility, label: audience.label, target_uins: audience.target_uins || [], imageCount: imgs.length, imageIndexes }
    } catch (error) {
      log.warn('发说说失败：', error.message)
      return { ok: false, message: error.message }
    }
  }

  async function remove(tid) {
    tid = String(tid || '').trim()
    if (!tid) throw new Error('缺少说说 ID')
    const result = await onebot.call('delete_qzone_msg', { tid })
    const s = state()
    let changed = false
    for (const entry of s.history) {
      if (String(entry.tid) === tid) {
        entry.deletedAt = Date.now()
        changed = true
      }
    }
    if (changed) save(s)
    return result
  }

  // 空间里的删除不一定经过本插件（手机上删、被系统删），所以定期拿空间列表和本地记录对账。
  // 只有完整读完列表才敢把缺失的记录判成“已删除”，读不全就只返回提示，绝不动数据。
  let syncingHistory = null
  function syncHistory() {
    if (syncingHistory) return syncingHistory
    syncingHistory = (async () => {
      if (!state().history.some((d) => d.tid && d.ok && !d.dryRun && !d.deletedAt)) return { ok: true }
      try {
        const startedAt = Date.now()
        const ids = new Set()
        let total = null
        let complete = false
        let pos = 0
        // #70：SnowLuma 单页上限约 30，请求 num=100 会被网关截断成 10 条（num=200 直接 0 条），
        // 再按 100 步进 pos 会错位、读不全。现在按 30 一页、按实际返回条数推进，
        // 并以「没有新 id / 没有新页」作为停止条件，不假设网关一定按请求页大小给。
        const PAGE = 30
        for (let pages = 0; pages < 200; pages++) {
          const page = await onebot.call('get_qzone_msg_list', { pos, num: PAGE }, { timeoutMs: 12000 })
          if (!Array.isArray(page?.msglist) || !Number.isInteger(page.total) || page.total < 0) throw new Error('空间列表格式不完整')
          if (total !== null && total !== page.total) throw new Error('空间列表正在变化，请稍后刷新')
          total = page.total
          let added = 0
          for (const item of page.msglist) {
            if (!item?.tid) throw new Error('空间列表缺少说说 ID')
            const tid = String(item.tid)
            if (!ids.has(tid)) { ids.add(tid); added++ }
          }
          if (ids.size >= total) { complete = true; break }
          // 空页 / 网关反复返回同一页：没有新内容就停，读不完整也不判删除
          if (!page.msglist.length || added === 0) break
          pos += page.msglist.length
        }
        const s = state()
        const checkedAt = Date.now()
        for (const entry of s.history) {
          if (!entry.tid || !entry.ok || entry.dryRun || entry.deletedAt || entry.at > startedAt) continue
          if (ids.has(String(entry.tid))) entry.remoteCheckedAt = checkedAt
          else if (complete) { entry.deletedAt = checkedAt; entry.deletedSource = 'space-list' }
        }
        save(s)
        return { ok: true, ...(complete ? {} : { warning: '空间列表未完整读取，未将缺失记录判定为已删除。' }) }
      } catch (error) {
        return { ok: false, warning: '未能核对空间状态：' + error.message + '；保留原有记录。' }
      }
    })().finally(() => { syncingHistory = null })
    return syncingHistory
  }

  function todayExcerpt(maxLines = 60) {
    const lines = hub.chatLogOf(dayKey())
      .filter((l) => !l.forgottenAt && !String(l.chatId).startsWith('system:'))
      .slice(-maxLines)
      .map((l) => `${new Date(l.t).toTimeString().slice(0, 5)} ${l.who === 'bot' ? '我' : l.who}：${l.text}`)
    return lines.join('\n')
  }

/** 写一篇并发出去。 */
  async function writeDiary({ visibility, preview = false } = {}) {
    if (busy) return { ok: false, message: '上一篇还在写' }
    busy = true
    try {
      const cfg = getConfig().diary
      // 名单/范围不合法就别让模型白写一篇再失败
      try { resolveAudience(getConfig(), visibility) } catch (error) { return { ok: false, message: error.message } }
      if (cfg.rich?.enabled === true && composeDiary) {
        const draft = await composeDiary({ history: state().history })
        const audience = resolveAudience(getConfig(), visibility)
        const details = { text: draft.text, media: draft.media, warnings: draft.warnings, visibility: audience.visibility, label: audience.label }
        if (preview) return { ok: true, preview: true, ...details }
        draft.beforeSend?.()
        const r = await post(draft.text, { images: draft.images, visibility, beforeSend: draft.beforeSend })
        const s = state()
        s.history.unshift({
          at: Date.now(), text: draft.text, ok: r.ok, tid: r.tid || '', dryRun: Boolean(r.dryRun),
          visibility: r.visibility || audience.visibility, target_uins: r.target_uins || [],
          error: r.ok ? '' : r.message, media: (r.imageIndexes || []).map((index) => draft.media[index]),
          imageCount: r.imageCount || 0, warnings: draft.warnings,
        })
        s.history = s.history.slice(0, 100)
        save(s)
        if (r.ok && !r.dryRun) {
          try { onDiary?.(draft.text) } catch (error) {}
        }
        return { ...details, ...r, images: r.imageCount || 0 }
      }
      const now = new Date()
      const excerpt = todayExcerpt()
      const promptParts = [
        `【写空间日记】现在是 ${now.getMonth() + 1} 月 ${now.getDate()} 日 ${now.toTimeString().slice(0, 5)}。`,
        excerpt ? `今天你在 QQ 上的聊天片段（「我」是你自己）：\n${excerpt}` : '今天还没怎么聊天。',
        `请用你自己的口吻写一条 QQ 空间说说，第一人称，${cfg.minChars}~${cfg.maxChars} 个字，像真人随手发的动态：可以写今天发生的小事、心情、想吃的白米饭。`,
        '不要分条、不要 |||、不要 <voice>/<sticker> 标记、不要 Markdown、不要加引号，只输出说说正文本身。',
      ]
      const prompt = promptParts.join('\n\n')
      let text = await hub.runSystemTurn('diary', '空间日记', prompt, ...(preview ? [{ noTools: true, key: 'preview' }] : []))
      text = stripPromptLeak(String(text || ''), promptParts).replace(/\|\|\|/g, ' ').replace(/<[^>]+>/g, '').replace(/^["「“]|["」”]$/g, '').trim()
      if (text.length > cfg.maxChars + 20) text = text.slice(0, cfg.maxChars + 20)
      if (!text || text === '[沉默]') return { ok: false, message: '她这次没写出来' }
      // 配图：面板「日记配图」开着时，从今天画的图 / 今天收的表情包里挑一张；挑不到就只发文字
      const images = []
      if (cfg.attachImage !== false) {
        try {
          const img = await pickImage?.()
          if (img) images.push(img)
        } catch (error) { log.warn('日记配图没挑成：', error.message) }
      }
      if (images.length) log.info(`日记配图：${images[0]}`)
      if (preview) {
        const audience = resolveAudience(getConfig(), visibility)
        return { ok: true, preview: true, text, media: [], visibility: audience.visibility, label: audience.label, warnings: ['当前为原有日记流程；预览展示正文，原有配图发布时仍按原规则挑选。'] }
      }
      let r = await post(text, { visibility, images })
      // 配图发不出去（比如空间不认这张图）不能把整篇日记憋回去：退回只发文字，日记照发
      if (!r.ok && images.length) {
        log.warn('日记配图没发成，改成只发文字：', r.message)
        images.length = 0
        r = await post(text, { visibility })
      }
      const s = state()
      s.history.unshift({ at: Date.now(), text, ok: r.ok, tid: r.tid || '', dryRun: Boolean(r.dryRun), visibility: r.visibility || visibility || cfg.visibility, target_uins: r.target_uins || [], error: r.ok ? '' : r.message })
      s.history = s.history.slice(0, 100)
      save(s)
      if (r.ok && !r.dryRun) {
        try { onDiary?.(text) } catch (error) {}
      }
      return { ...r, text, images: images.length }
    } catch (error) {
      log.warn('写日记失败：', error.message)
      return { ok: false, message: error.message }
    } finally {
      busy = false
    }
  }

  // 日记没写成（网络抖动 / 模型报错）不能把这一档直接吞掉：2/5/15 分钟后各重试一次，连续 3 次才放弃
  const RETRY_DELAY_MIN = [2, 5, 15]

  /** 每分钟调一次。 */
  async function tick() {
    const cfg = getConfig()
    if (!cfg.enabled || !cfg.diary.enabled) return
    const s = state()
    const today = dayKey()
    if (s.plan.day !== today) {
      s.plan = { day: today, times: planDiaryTimes(cfg.diary), done: [], retry: {} }
      save(s)
      log.info(`今天的日记时间：${s.plan.times.map((m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`).join('、') || '（不写）'}`)
    }
    const now = new Date()
    const nowMin = now.getHours() * 60 + now.getMinutes()
    const due = s.plan.times.find((m) => m <= nowMin && !s.plan.done.includes(m))
    if (due === undefined) return
    const retry = s.plan.retry && s.plan.retry[due]
    if (retry && retry.at > Date.now()) return
    log.info(retry ? `写日记没成功，再试一次（第 ${retry.count + 1} 次）` : '到点了，写一篇空间日记')
    const r = await writeDiary()
    if (r && (r.ok || r.preview)) {
      s.plan.done.push(due)
      if (s.plan.retry) delete s.plan.retry[due]
      save(s)
      return
    }
    // writeDiary 内部已经记过 warn；这里只负责重试节奏
    const count = (retry && retry.count || 0) + 1
    const delayMin = RETRY_DELAY_MIN[count - 1]
    if (!delayMin) {
      s.plan.done.push(due)
      if (s.plan.retry) delete s.plan.retry[due]
      save(s)
      log.warn(`写日记连续失败 ${count} 次，今天这一篇先跳过`)
      return
    }
    s.plan.retry = { ...(s.plan.retry || {}), [due]: { at: Date.now() + delayMin * 60_000, count } }
    save(s)
    log.warn(`写日记失败，${delayMin} 分钟后再试（${r && r.message ? r.message : '未知错误'}）`)
  }

  function nextTime() {
    const s = state()
    const nowMin = new Date().getHours() * 60 + new Date().getMinutes()
    const m = s.plan.day === dayKey() ? s.plan.times.find((x) => !s.plan.done.includes(x) && x >= nowMin) : undefined
    return m === undefined ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
  }

  return { post, remove, writeDiary, tick, syncHistory, history: () => state().history, nextTime }
}
