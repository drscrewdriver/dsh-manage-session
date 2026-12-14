/**
 * 清理页签单测：确定性清理命令表（内容 / 分类 / 引号 / 复制文本）与面板首帧渲染。
 *
 * 命令表是「用户会照抄到终端里」的东西，回退任一条都会让操作者跑错命令，
 * 所以逐行锁住；分类徽标（只读 / 写入·可还原 / 破坏性）单列断言。
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CleanupPanel, cleanupCommands, cleanupCommandsText } from '../src/client/cleanup-panel.tsx'

const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1
const FALLBACK = 'node_modules/dsh-manage-session/scripts/session-purge.mjs'

describe('cleanupCommands 命令表', () => {
  it('空 scriptPath → 回退安装包内相对路径（老宿主没有绝对路径）', () => {
    const rows = cleanupCommands('')
    expect(rows).toHaveLength(7)
    expect(rows.every(row => row.cmd.includes(FALLBACK))).toBe(true)
    expect(rows[0].cmd).toBe(`node ${FALLBACK} list`)
  })

  it('给绝对路径时全部命令都改用该路径，不再出现回退路径', () => {
    const rows = cleanupCommands('/srv/purge/session-purge.mjs')
    expect(rows).toHaveLength(7)
    expect(rows.some(row => row.cmd.includes(FALLBACK))).toBe(false)
    expect(rows.every(row => row.cmd.startsWith('node /srv/purge/session-purge.mjs '))).toBe(true)
  })

  it('路径含空白加双引号，无空白不加（Windows / macOS 两用）', () => {
    const spaced = cleanupCommands('C:/Users/me/My Apps/session-purge.mjs')
    expect(spaced[0].cmd).toBe('node "C:/Users/me/My Apps/session-purge.mjs" list')
    const plain = cleanupCommands('C:/tools/session-purge.mjs')
    expect(plain[0].cmd).toBe('node C:/tools/session-purge.mjs list')
  })

  it('分类口径：3 条只读 / 3 条可还原写入 / 1 条不可恢复', () => {
    const rows = cleanupCommands('')
    expect(rows.filter(row => row.kind === 'read')).toHaveLength(3)
    expect(rows.filter(row => row.kind === 'write')).toHaveLength(3)
    expect(rows.filter(row => row.kind === 'destroy')).toHaveLength(1)
  })

  it('唯一一条 destroy 必须自带 --yes（永久销毁不能光靠参数缺省）', () => {
    const destroy = cleanupCommands('').filter(row => row.kind === 'destroy')
    expect(destroy).toHaveLength(1)
    expect(destroy[0].cmd).toContain('--batch')
    expect(destroy[0].cmd).toContain('--yes')
    // 只读命令一个都不能带 --yes / --batch
    expect(cleanupCommands('').filter(row => row.kind === 'read').every(row => !row.cmd.includes('--yes'))).toBe(true)
  })

  it('每行都有说明键，且键名互不重复（徽标说明不会串台）', () => {
    const keys = cleanupCommands('').map(row => row.descKey)
    expect(keys).toHaveLength(7)
    expect(new Set(keys).size).toBe(7)
    expect(keys.every(key => key.startsWith('manage.cleanup.cmd.'))).toBe(true)
  })
})

describe('cleanupCommandsText', () => {
  it('复制文本 = 命令按面板顺序换行拼接', () => {
    const rows = cleanupCommands('/p/session-purge.mjs')
    const text = cleanupCommandsText('/p/session-purge.mjs')
    expect(text).toBe(rows.map(row => row.cmd).join('\n'))
    expect(text.split('\n')).toHaveLength(7)
  })

  it('复制文本与命令表同源：改路径两边一起改', () => {
    expect(cleanupCommandsText('')).toContain(FALLBACK)
    expect(cleanupCommandsText('')).not.toContain('/p/session-purge.mjs')
  })
})

describe('CleanupPanel 首帧', () => {
  it('渲染命令区：7 条命令行 + 三档分类徽标计数', () => {
    const html = renderToStaticMarkup(createElement(CleanupPanel))
    expect(html).toContain('class="dmsc_root"')
    expect(count(html, 'class="dmsc_cmdRow"')).toBe(7)
    expect(count(html, 'dmsc_kindRead')).toBe(3)
    expect(count(html, 'dmsc_kindWrite')).toBe(3)
    expect(count(html, 'dmsc_kindDestroy')).toBe(1)
  })

  it('首帧无残留时显示空态文案，且不带 pending 徽标', () => {
    const html = renderToStaticMarkup(createElement(CleanupPanel))
    expect(html).toContain('无残留')
    expect(html).not.toContain('dmsc_tagPend')
  })
})
