// 抖音群聊专用标签页：跟刷视频/私信用的主标签页分开，刷视频的时候也能看群、回群。
// 原理：用 browser 级 CDP（/json/version 的 webSocketDebuggerUrl）开一个独立 tab，
//       Target.attachToTarget({flatten:true}) 拿 sessionId，之后所有命令都带 sessionId 往后发。
//       browser.mjs 用的那条连接是 page 级、只管主标签页，两边互不打扰。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const CHAT_URL = 'https://www.douyin.com/chat?isPopup=1'

export function createSideTab({ profileDir, log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), fetchFn = fetch, WS = globalThis.WebSocket } = {}) {
  let ws = null
  let sessionId = ''
  let targetId = ''
  let nextId = 0
  const pending = new Map()
  let aliveAt = 0

  const port = () => {
    try { return Number(String(readFileSync(join(profileDir, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0].trim()) || 0 } catch { return 0 }
  }

  const rawsend = (method, params = {}, withSession = true) => new Promise((resolve) => {
    if (!ws || ws.readyState !== 1) return resolve({ err: 'ws 没连上' })
    const mid = ++nextId
    pending.set(mid, resolve)
    const payload = { id: mid, method, params }
    if (withSession && sessionId) payload.sessionId = sessionId
    try { ws.send(JSON.stringify(payload)) } catch (e) { pending.delete(mid); resolve({ err: e.message }); return }
    setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); resolve({ err: 'timeout ' + method }) } }, 20000)
  })
  const pageSend = (method, params = {}) => rawsend(method, params, true)
  const browserSend = (method, params = {}) => rawsend(method, params, false)

  const evaluate = async (expression) => {
    const r = await pageSend('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    return r?.result?.result?.value
  }

  async function connectWs(url) {
    const sock = new WS(url)
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('连 CDP 超时')), 10000)
      sock.addEventListener('open', () => { clearTimeout(t); resolve() }, { once: true })
      sock.addEventListener('error', () => { clearTimeout(t); reject(new Error('连 CDP 失败')) }, { once: true })
    })
    sock.addEventListener('message', (ev) => {
      let m = null
      try { m = JSON.parse(ev.data) } catch (e) { return }
      if (m && m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
    })
    sock.addEventListener('close', () => { if (ws === sock) { ws = null; sessionId = '' } })
    return sock
  }

  // 所有对 CDP HTTP 的请求都带超时：Edge 偶尔不响应，没有超时会把 busy 卡死（2026-11-15 踩过）
  const fetchWithTimeout = async (url, ms = 8000) => {
    const ctl = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : null
    return fetchFn(url, ctl ? { signal: ctl } : undefined)
  }

  async function listPages(p) {
    const r = await fetchWithTimeout(`http://127.0.0.1:${p}/json/list`).catch(() => null)
    if (!r || !r.ok) return []
    const j = await r.json().catch(() => [])
    return Array.isArray(j) ? j.filter((t) => t.type === 'page') : []
  }

  /** 确保专用标签页在、并且能操作（浏览器没起来就报错，由调用方回退主页面）。 */
  async function ensure() {
    const p = port()
    if (!p) throw new Error('浏览器没起来（没有 DevToolsActivePort）')
    // 还活着就直接用（5 分钟内的连接，且 tab 还在）
    if (ws && ws.readyState === 1 && sessionId && Date.now() - aliveAt < 5 * 60_000) {
      const pages = await listPages(p)
      if (pages.some((t) => t.id === targetId)) { const u = await evaluate('location.href'); if (u) return true }
    }
    if (ws) { try { ws.close() } catch (e) {} }
    ws = null; sessionId = ''; targetId = ''
    const ver = await (await fetchWithTimeout(`http://127.0.0.1:${p}/json/version`)).json()
    if (!ver || !ver.webSocketDebuggerUrl) throw new Error('拿不到 browser 级 CDP 地址')
    ws = await connectWs(ver.webSocketDebuggerUrl)
    // 先用上次记着的 tab；不行就新建
    const pages = await listPages(p)
    if (targetId && pages.some((t) => t.id === targetId)) {
      const a = await browserSend('Target.attachToTarget', { targetId, flatten: true })
      sessionId = a?.result?.sessionId || ''
    }
    if (!sessionId) {
      // 专用页必须自己开一个独立标签页：主页面会被「私信检查」每 3 分钟切到和主人的私信，
      // 两边抢同一页 → 群永远打不开、读出来 0 条（2026-11-16 折腾一小时的真正原因）。
      const all = await listPages(p)
      const chats = all.filter((t) => /douyin\.com\/chat/.test(t.url || ''))
      // 先收掉之前遗留的多余聊天页，只留主页面（第一个）
      for (const t of chats.slice(1)) {
        try { await browserSend('Target.closeTarget', { targetId: t.id }) } catch (e) {}
      }
      const c = await browserSend('Target.createTarget', { url: CHAT_URL })
      const id = c?.result?.targetId || ''
      if (!id) throw new Error('开专用标签页失败')
      targetId = id
      const a = await browserSend('Target.attachToTarget', { targetId: id, flatten: true })
      sessionId = a?.result?.sessionId || ''
      if (!sessionId) throw new Error('挂不上专用标签页')
      // 2026-12-08：聊天页刚开是「会话列表」，没有输入框，原来在这儿死等 25 秒。
      // 现在等列表渲染出来就行（有「搜索」「私信」这类字），输入框点进会话才有。
      for (let i = 0; i < 12; i++) {
        const ready = await evaluate(`(() => {
          if (document.querySelector('.editor-kit-container[contenteditable="true"]')) return true
          const t = document.body ? String(document.body.innerText || '') : ''
          return /私信|群聊|发送消息/.test(t)
        })()`).catch(() => false)
        if (ready) break
        await sleep(1000)
      }
      log && log.info && log.info('[专用页] 标签页已就绪')
    }
    await pageSend('Page.enable').catch(() => {})
    aliveAt = Date.now()
    return true
  }

  async function clickAt(x, y) {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await pageSend('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
      await sleep(50)
    }
  }

  const onThisGroup = (want) => evaluate(`(() => {
    const e = document.querySelector('.editor-kit-container[contenteditable="true"]')
    if (!e) return false
    const h = document.querySelector('[class*="convHeader"]')
    const t = h ? String(h.innerText || '') : ''
    return t.includes(${JSON.stringify(want)})
  })()`).catch(() => false)

  /** 在这个专用页里打开群（点会话行中心，等输入框出现）。 */
  async function openGroup(name) {
    const want = String(name || '').trim()
    if (!want) throw new Error('没给群名')
    await ensure()
    if (!String(await evaluate('location.href').catch(() => '')).startsWith('https://www.douyin.com/chat')) {
      await pageSend('Page.navigate', { url: CHAT_URL })
      await sleep(9000) // 抖音聊天页很重，3.5 秒经常还没渲染出会话列表（2026-11-16 踩到）
    }
    if (await onThisGroup(want)) return true
    // 两轮：第一轮点不到就把聊天页重新加载再来一次（列表里群可能被私信会话挤下去了）
    for (let round = 0; round < 2; round++) {
      if (round > 0) { await pageSend('Page.navigate', { url: CHAT_URL }); await sleep(9000) }
      for (let i = 0; i < 8; i++) {
      const box = await evaluate(`(() => {
        const want = ${JSON.stringify(want)}
        let hit = null, area = Infinity
        for (const n of document.querySelectorAll('div')) {
          const r = n.getBoundingClientRect()
          // 2026-12-08 放宽：会话行高度/位置各版本都不一样，x<450 会把宽屏下的行全过滤掉
          if (!(r.height > 28 && r.height < 170 && r.width > 80)) continue
          if (!(n.innerText || '').includes(want)) continue
          const a = r.width * r.height
          if (a < area) { hit = n; area = a }
        }
        if (!hit) return null
        hit.scrollIntoView({ block: 'center' })
        const r = hit.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
      })()`).catch(() => null)
      if (!box) {
        log && log.debug && log.debug('[专用页] 第 ' + (i + 1) + ' 次没找到会话行「' + want + '」')
        await sleep(1200)
        continue
      }
      await clickAt(box.x, box.y)
      await sleep(2400)
      const opened = await evaluate(`Boolean(document.querySelector('.editor-kit-container[contenteditable="true"]'))`).catch(() => false)
      if (opened || await onThisGroup(want)) {
        log && log.info && log.info('[专用页] 已打开群：' + want)
        await sleep(600)
        return true
      }
      }
    }
    return false
  }

  /** 读当前会话的消息（和 site.readChat 同款结构）。 */
  async function readMessages() {
    const list = await evaluate(`(() => {
      const out = [], seen = new Set()
      for (const n of document.querySelectorAll('div')) {
        const k = Object.keys(n).find((x) => x.startsWith('__reactFiber$')); if (!k) continue
        let m = null
        for (let f = n[k], j = 0; f && j < 3 && !m; f = f.return, j++) { const v = f.memoizedProps && f.memoizedProps.message; if (v && typeof v === 'object' && 'isMyMessage' in v) m = v }
        if (!m) continue
        const id = String(m.serverId ?? '')
        if (!id || seen.has(id)) continue
        seen.add(id)
        const p = m.parsedContent || {}
        const at = m.createdAt instanceof Date ? m.createdAt.getTime() : Number(m.createdAt) || 0
        // 昵称：消息对象里没有，但往上找一层容器、第一行就是发消息的人（自己的消息那层没有昵称）
        let nick = ''
        try {
          const up = n.parentElement
          const first = up ? String(up.innerText || '').split(/\n/)[0].trim() : ''
          const body = String(p.text || '').trim()
          if (first && first.length <= 24 && (!body || !body.startsWith(first))) nick = first
        } catch (error) { /* 拿不到就算了 */ }
        // aweType 507/501 是表情包（带 display_name：比心 / 续火花），这种消息没有 text，不单独标出来她会当成空消息
        const sticker = (p.aweType === 507 || p.aweType === 501) ? String(p.display_name || '表情') : ''
        out.push({ id, uid: String(m.sender ?? ''), mine: m.isMyMessage === true, nick, text: String(p.text || '').slice(0, 500), at, sticker, card: p.itemId ? { awemeId: String(p.itemId), title: String(p.content_title || '').slice(0, 80) } : null })
      }
      return out.sort((a, c) => a.at - c.at)
    })()`).catch(() => [])
    return Array.isArray(list) ? list : []
  }

  /**
   * 直接发一个抖音自带表情包（2026-11-16 探明：表情包里那些带文字的点了就发出去，不经过输入框；
   * 纯 emoji 那类是插进输入框的）。面板 7 个分类：0 号是 21 个带文字表情包，1 号是 214 个小 emoji。
   * n 从 1 开始。返回表情的名字（续火花 / 比心 / 笑死…）。
   */
  async function sendEmoji(n = 1) {
    const face = await evaluate(`(() => {
      const s = document.querySelector('svg.messageMsgInputiconAction')
      if (!s) return null
      const r = s.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
    })()`).catch(() => null)
    if (!face) throw new Error('找不到表情按钮')
    const isOpen = () => evaluate(`Boolean(document.querySelector('.componentsemojiemojiPanel'))`).catch(() => false)
    if (!(await isOpen())) {
      await clickAt(face.x, face.y)
      await sleep(900)
      if (!(await isOpen())) throw new Error('表情面板没打开')
    }
    // 切到 0 号分类（表情包）。已经在这个分类就不用点。
    const tab0 = await evaluate(`(() => {
      const t = document.querySelectorAll('.emojiEmojisModalTabsubTab')[0]
      if (!t) return null
      const r = t.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), active: /active/.test(String(t.className)) }
    })()`).catch(() => null)
    const hasBig = () => evaluate(`document.querySelectorAll('.emojiEmojiItememojiItem').length >= 21`).catch(() => false)
    if (tab0 && !tab0.active && !(await hasBig())) {
      await clickAt(tab0.x, tab0.y)
      await sleep(800)
    }
    // 直接对元素派发 click：比按坐标点稳（面板位置会变、元素可能刚渲染）
    const name = await evaluate(`(() => {
      const items = [...document.querySelectorAll('.emojiEmojiItememojiItem')]
      const el = items[${Math.max(0, Math.round(n) - 1)}]
      if (!el) return null
      const d = el.querySelector('.emojiEmojiItememojiItemDesc')
      const label = d ? String(d.innerText || '') : ''
      el.click()
      return label || '（没有名字）'
    })()`).catch(() => null)
    if (name === null) return false
    await sleep(900)
    // 面板有时候不自己关，会挡住下一次点输入框；没收掉就手动收一下
    if (await isOpen()) {
      await clickAt(face.x, face.y).catch(() => {})
      await sleep(300)
      if (await isOpen()) {
        await pageSend('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }).catch(() => {})
        await pageSend('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }).catch(() => {})
        await sleep(250)
      }
    }
    return name
  }

  /** 在当前会话里发一条纯文字（点输入框 → 输入 → 回车）。 */
  async function sendText(text) {
    await ensure()
    const box = await evaluate(`(() => {
      const e = document.querySelector('.editor-kit-container[contenteditable="true"]')
      if (!e) return null
      const r = e.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })()`).catch(() => null)
    if (!box) throw new Error('专用页里没有输入框')
    await clickAt(box.x, box.y)
    await sleep(300)
    // 清空 + 输入
    await pageSend('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
    await pageSend('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
    await pageSend('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    await pageSend('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    await sleep(200)
    await pageSend('Input.insertText', { text })
    await sleep(400 + Math.random() * 400)
    const typed = await evaluate(`(() => { const e = document.querySelector('.editor-kit-container[contenteditable="true"]'); return e ? String(e.innerText || '') : '' })()`).catch(() => '')
    if (!String(typed).replace(/\s/g, '')) throw new Error('文字没打进输入框')
    await pageSend('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r' })
    await pageSend('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
    await sleep(1200)
    return true
  }

  async function close() {
    try { if (ws && targetId) await browserSend('Target.closeTarget', { targetId }) } catch (e) {}
    try { if (ws) ws.close() } catch (e) {}
    ws = null; sessionId = ''; targetId = ''
  }

  return { ensure, openGroup, readMessages, sendText, sendEmoji, close, targetId: () => targetId }
}
