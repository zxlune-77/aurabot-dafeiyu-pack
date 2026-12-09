// 会话压缩阈值：面板可调，写进插件自己的 cordis.patch.yml
//
// DSH 的压缩阈值（compaction-basic 的 thresholdRatio / retainRatio）只在加载 patch 时读一次，
// 没有运行时接口，所以这里走「改自己的 patch 文件 + 重启 DSH 生效」：
//   - 插件一启动就按当前配置校正一次，升级覆盖回 0.25 也能自动补回来；
//   - 面板保存配置时也校正一次，文件先写好，等下次重启 DSH 才真正生效。
// 写文件用「临时文件 + rename」替换，pnpm 把包硬链到只读仓库时也能改（换掉 inode，不动仓库）。

import { readFileSync, writeFileSync, renameSync, chmodSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 压缩线的默认值和合法区间：DSH 默认 0.8，我们默认 0.25（省 token），用户可在面板里调 */
export const COMPACTION_DEFAULTS = { thresholdRatio: 0.25, retainRatio: 0.05 }
export const THRESHOLD_RANGE = { min: 0.1, max: 0.9 }
export const RETAIN_RANGE = { min: 0.01, max: 0.5 }

const PLUGIN_NAME = "@deepseek-ai/dsh-compaction-basic"
const ENTRY_LINE = new RegExp("name:\\s*'?\"?" + PLUGIN_NAME.replace(/[/.]/g, '\\$&'))

/** 配置里的两个比例：坏数据回默认，超范围夹回边界，保留比例必须小于压缩线（否则 DSH 加载会报错） */
export function normalizeRatios(input) {
  // 面板可能给 '' 或 null（清空输入框），都当「没填」用默认值，别当成 0
  const num = (value, fallback) => {
    if (value === null || value === undefined || value === '') return fallback
    const n = Number(value)
    return Number.isFinite(n) ? n : fallback
  }
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))
  // 两种写法都认：配置里的 compactionThresholdRatio / patch 里的 thresholdRatio
  const rawThreshold = input?.compactionThresholdRatio ?? input?.thresholdRatio
  const rawRetain = input?.compactionRetainRatio ?? input?.retainRatio
  const thresholdRatio = clamp(num(rawThreshold, COMPACTION_DEFAULTS.thresholdRatio), THRESHOLD_RANGE.min, THRESHOLD_RANGE.max)
  let retainRatio = clamp(num(rawRetain, COMPACTION_DEFAULTS.retainRatio), RETAIN_RANGE.min, RETAIN_RANGE.max)
  // 保留比例 >= 压缩线会被 DSH 判为非法配置，这里夹到压缩线的 1/5（0.25 → 0.05，和默认一致）
  if (retainRatio >= thresholdRatio) retainRatio = Math.max(RETAIN_RANGE.min, Math.round(thresholdRatio * 20) / 100)
  return { thresholdRatio: round2(thresholdRatio), retainRatio: round2(retainRatio) }
}

function round2(n) { return Math.round(n * 100) / 100 }

/** 把一份 patch 文本里每个 compaction-basic 的 thresholdRatio / retainRatio 换成给定值（幂等） */
export function tunePatchText(text, ratios) {
  const { thresholdRatio, retainRatio } = normalizeRatios(ratios)
  const lines = String(text).split('\n')
  let changed = false
  let blocks = 0
  for (let i = 0; i < lines.length; i++) {
    if (!ENTRY_LINE.test(lines[i])) continue
    blocks++
    for (let j = i + 1; j < lines.length; j++) {
      // 碰到下一个插件条目就收手，别改到别的插件头上
      if (/^\s*-\s+(id|name):/.test(lines[j])) break
      if (/^\s*thresholdRatio:/.test(lines[j])) {
        const next = lines[j].replace(/(thresholdRatio:\s*)(-?[\d.]+)/, `$1${thresholdRatio}`)
        if (next !== lines[j]) { lines[j] = next; changed = true }
      } else if (/^\s*retainRatio:/.test(lines[j])) {
        const next = lines[j].replace(/(retainRatio:\s*)(-?[\d.]+)/, `$1${retainRatio}`)
        if (next !== lines[j]) { lines[j] = next; changed = true }
      }
    }
  }
  return { text: lines.join('\n'), changed, blocks, ...{ thresholdRatio, retainRatio } }
}

/** 插件包根目录下的 cordis.patch.yml（src/core/ 往上两级） */
export function defaultPatchFile(moduleUrl = import.meta.url) {
  return join(dirname(fileURLToPath(moduleUrl)), '..', '..', 'cordis.patch.yml')
}

/** 把配置写进 patch 文件。返回 { ok, changed, blocks, error }，失败只报不抛（插件照常跑） */
export function applyCompactionConfig(config, { file = defaultPatchFile() } = {}) {
  const ratios = normalizeRatios(config)
  let before
  try {
    before = readFileSync(file, 'utf8')
  } catch (error) {
    return { ok: false, changed: false, blocks: 0, ...ratios, error: '读不到 ' + file + '：' + error.message }
  }
  const tuned = tunePatchText(before, ratios)
  if (!tuned.changed) return { ok: true, changed: false, blocks: tuned.blocks, ...ratios }
  const tmp = file + '.tmp-' + process.pid
  try {
    writeFileSync(tmp, tuned.text)
    try { chmodSync(tmp, 0o644) } catch {}
    renameSync(tmp, file)
  } catch (error) {
    try { unlinkSync(tmp) } catch {}
    return { ok: false, changed: false, blocks: tuned.blocks, ...ratios, error: '写不进 ' + file + '：' + error.message }
  }
  return { ok: true, changed: true, blocks: tuned.blocks, ...ratios }
}
