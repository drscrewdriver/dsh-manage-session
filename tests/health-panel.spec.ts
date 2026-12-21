/**
 * 体检面板单测：面板依赖的 host 方法名口径 + 首帧渲染（零 I/O 起步）。
 *
 * 「挂载即扫」是被明确诟病过的行为：首帧只能看到入口按钮，不能自动跑扫描，
 * 也不能带错误行 —— 这两条都在这套件里锁住。
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HEALTH_METHOD_NAMES, HealthPanel, collectHealthFindings } from '../src/client/health-panel.tsx'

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

describe('collectHealthFindings', () => {
  const finding = (id: string) => ({ sessionId: id, level: 'fail', priority: 'normal', updatedAt: 1, bytes: 1, gates: [] })

  it('首批不发送 resume：宿主无缓存时不把 scanned:0 当成「无异常」', async () => {
    const bodies: Record<string, unknown>[] = []
    const call = (async (_method: string, body: unknown) => {
      const req = body as Record<string, unknown>
      bodies.push(req)
      // 与真实宿主一致：resume 只读缓存，无缓存时 scanned:0 且无 findings。
      if (req.resume === true) return { ok: true, cached: false, scanned: 0, total: 2, offset: 0, findings: [] }
      const offset = Number(req.offset ?? 0)
      return offset === 0
        ? { ok: true, scanned: 1, total: 2, offset: 0, findings: [finding('s1')] }
        : { ok: true, scanned: 1, total: 2, offset: 1, findings: [] }
    }) as never

    const out = await collectHealthFindings(call)

    expect(bodies).toHaveLength(2)
    expect(bodies.every(body => body.resume === undefined)).toBe(true)
    expect(bodies.map(body => body.offset)).toEqual([0, 1])
    expect(out.error).toBeUndefined()
    expect(out.findings?.map(item => item.sessionId)).toEqual(['s1'])
  })

  it('若宿主异常回 cached:true，缓存命中按缓存 findings 呈现而不是空列表', async () => {
    let calls = 0
    const call = (async () => {
      calls += 1
      return { ok: true, cached: true, scanned: 0, total: 2, offset: 0, findings: [finding('cached-s1')] }
    }) as never

    const out = await collectHealthFindings(call)
    expect(calls).toBe(1)
    expect(out.findings?.map(item => item.sessionId)).toEqual(['cached-s1'])
  })
})
