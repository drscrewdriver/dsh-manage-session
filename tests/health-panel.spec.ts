/**
 * 体检面板单测：面板依赖的 host 方法名口径 + 首帧渲染（零 I/O 起步）。
 *
 * 「挂载即扫」是被明确诟病过的行为：首帧只能看到入口按钮，不能自动跑扫描，
 * 也不能带错误行 —— 这两条都在这套件里锁住。
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HEALTH_METHOD_NAMES, HealthPanel, interpretHealthScan } from '../src/client/health-panel.tsx'
import type { HealthReport } from '../src/client/host-api.ts'

describe('HEALTH_METHOD_NAMES', () => {
  it('五条方法名全部以 session- 开头（走 host 的 session 命名空间）', () => {
    expect(HEALTH_METHOD_NAMES).toHaveLength(5)
    expect(HEALTH_METHOD_NAMES.every(name => name.startsWith('session-'))).toBe(true)
  })

  it('扫描 / 会话详情 / 处置 / 区间改写（单条 + 批量）各一条，且无重复', () => {
    expect([...HEALTH_METHOD_NAMES]).toEqual([
      'session-health-scan',
      'session-health-session',
      'session-health-repair',
      'session-health-compaction-repair',
      'session-health-compaction-repair-batch',
    ])
    expect(new Set(HEALTH_METHOD_NAMES).size).toBe(5)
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

describe('interpretHealthScan：宿主快照 → 面板状态', () => {
  const finding = (id: string): HealthReport => ({ sessionId: id, level: 'fail', priority: 'normal', generatedAt: 1, gates: [] })

  it('idle 快照不是「无异常」：不显示空列表、不显示进度', () => {
    const view = interpretHealthScan({ ok: true, status: 'idle', scanned: 0, total: 2, offset: 0, findings: [] })
    expect(view).toMatchObject({ scanning: false, progress: null, done: false })
    expect(view.findings).toBeUndefined()
  })

  it('running 快照：给出真实进度与宿主起点时刻，承接切页后的进行中扫描', () => {
    const view = interpretHealthScan({ ok: true, status: 'running', scanned: 40, total: 100, offset: 40, findings: [], startedAt: 1234 })
    expect(view).toMatchObject({ scanning: true, progress: { done: 40, total: 100 }, done: false, startedAt: 1234 })
    expect(view.findings).toBeUndefined()
  })

  it('done 快照：完整 findings 与生成时刻来自宿主内存，而不是客户端拼出来的', () => {
    const view = interpretHealthScan({
      ok: true, status: 'done', scanned: 2, total: 2, offset: 2, cached: true,
      findings: [finding('s1')], generatedAt: 9999, currentTotal: 3,
    })
    expect(view.scanning).toBe(false)
    expect(view.findings?.map(item => item.sessionId)).toEqual(['s1'])
    expect(view.cacheInfo).toEqual({ generatedAt: 9999, total: 2, currentTotal: 3 })
  })

  it('done 且 findings 为空：这才是真的「无异常」', () => {
    const view = interpretHealthScan({ ok: true, status: 'done', total: 2, findings: [], generatedAt: 5, currentTotal: 2 })
    expect(view).toMatchObject({ scanning: false, progress: null, done: true })
    expect(view.findings).toEqual([])
  })

  it('failed 快照：如实报错，不把半份结果当完成', () => {
    const view = interpretHealthScan({ ok: true, status: 'failed', error: '未发现任何会话日志', findings: [] })
    expect(view).toMatchObject({ scanning: false, progress: null, done: true, error: '未发现任何会话日志' })
    expect(view.findings).toBeUndefined()
  })
})
