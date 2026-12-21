/**
 * 体检面板单测：面板依赖的 host 方法名口径 + 首帧渲染（零 I/O 起步）。
 *
 * 「挂载即扫」是被明确诟病过的行为：首帧只能看到入口按钮，不能自动跑扫描，
 * 也不能带错误行 —— 这两条都在这套件里锁住。
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HEALTH_METHOD_NAMES, HealthPanel } from '../src/client/health-panel.tsx'

describe('HEALTH_METHOD_NAMES', () => {
  it('四条方法名全部以 session- 开头（走 host 的 session 命名空间）', () => {
    expect(HEALTH_METHOD_NAMES).toHaveLength(4)
    expect(HEALTH_METHOD_NAMES.every(name => name.startsWith('session-'))).toBe(true)
  })

  it('扫描 / 会话详情 / 处置 / 区间改写四面各一条，且无重复', () => {
    expect([...HEALTH_METHOD_NAMES]).toEqual([
      'session-health-scan',
      'session-health-session',
      'session-health-repair',
      'session-health-compaction-repair',
    ])
    expect(new Set(HEALTH_METHOD_NAMES).size).toBe(4)
  })
})

describe('HealthPanel 首帧', () => {
  it('挂载即渲染入口（开始体检），不自动发起扫描', () => {
    const html = renderToStaticMarkup(createElement(HealthPanel, { onClose: () => {} }))
    expect(html).toContain('class="dms_tabBody"')
    expect(html).toContain('dms_phaseRow')
    expect(html).toContain('开始体检')
  })

  it('首帧不带错误行、不带进度条（零 I/O 起步：既没结果也没在跑）', () => {
    const html = renderToStaticMarkup(createElement(HealthPanel, { onClose: () => {} }))
    expect(html).not.toContain('dms_error')
    expect(html).not.toContain('dms_progressRow')
    expect(html).not.toContain('dms_gateList')
  })
})
