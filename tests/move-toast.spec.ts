/**
 * `composeMoveToast` 单测：部分失败的文案口径。
 *
 * 这套规则的每一支都对应一个真实场景（全成 / 部分失败 / 一条没成 / live 跳过 /
 * 多条失败），所以逐支锁住——回退任一支都会让用户读到错的结论。
 */
import { describe, expect, it } from 'vitest'
import { composeMoveToast, type MoveFailure } from '../src/client/move-toast.ts'

/** 把键名与插值拼成可断言的字符串（不依赖真字典）。 */
const t = (key: string, params: Record<string, unknown> = {}): string => {
  const args = Object.entries(params).map(([k, v]) => `${k}=${String(v)}`).join(',')
  return args === '' ? `[${key}]` : `[${key} ${args}]`
}

const f = (sessionId: string, code?: string, reason?: string): MoveFailure =>
  ({ sessionId, ...(code === undefined ? {} : { code }), ...(reason === undefined ? {} : { reason }) })

describe('composeMoveToast 全成功', () => {
  it('单条 → move.done（带目标标题）', () => {
    const out = composeMoveToast({ requested: 1, moved: 1, failures: [], targetTitle: '目标工区', t })
    expect(out.ok).toBe(true)
    expect(out.text).toBe('[move.done title=目标工区,n=1]')
  })

  it('批量 → move.done.batch（带条数）', () => {
    const out = composeMoveToast({ requested: 3, moved: 3, failures: [], targetTitle: '目标工区', t })
    expect(out.ok).toBe(true)
    expect(out.text).toBe('[move.done.batch title=目标工区,n=3]')
  })
})

describe('composeMoveToast 部分失败', () => {
  it('有成功也有失败 → move.done.partial（成功数 + 失败数 + 首个原因），ok=true', () => {
    const out = composeMoveToast({
      requested: 3,
      moved: 2,
      failures: [f('s-3', 'log-not-found', '找不到日志')],
      targetTitle: '目标工区',
      t,
    })
    // 部分失败不把整批报成失败（与 purge 口径一致）
    expect(out.ok).toBe(true)
    expect(out.text).toBe('[move.done.partial moved=2,n=1,reason=找不到日志]')
  })

  it('原因缺省时退回 code', () => {
    const out = composeMoveToast({
      requested: 2, moved: 1, failures: [f('s-2', 'log-not-found')], targetTitle: 'x', t,
    })
    expect(out.text).toContain('reason=log-not-found')
  })

  it('一条都没搬成 → 前置 move.none（避免「成功 0 个」读成操作没生效），ok=false', () => {
    const out = composeMoveToast({
      requested: 2, moved: 0, failures: [f('s-1', 'session-live', '会话打开中')], targetTitle: 'x', t,
    })
    expect(out.ok).toBe(false)
    expect(out.text.startsWith('[move.none]')).toBe(true)
    expect(out.text).toContain('[move.done.partial moved=0,n=1')
  })
})

describe('composeMoveToast live 跳过', () => {
  it('失败里有 session-live → 追加 move.liveSkipped（那是正常结果，不是错误）', () => {
    const out = composeMoveToast({
      requested: 2,
      moved: 1,
      failures: [f('s-1', 'session-live', '会话当前处于打开状态，已跳过')],
      targetTitle: 'x',
      t,
    })
    expect(out.ok).toBe(true)
    expect(out.text).toContain('[move.liveSkipped]')
  })

  it('失败里没有 session-live → 不追加该段（不误报跳过）', () => {
    const out = composeMoveToast({
      requested: 2, moved: 1, failures: [f('s-1', 'log-not-found', '找不到日志')], targetTitle: 'x', t,
    })
    expect(out.text).not.toContain('move.liveSkipped')
  })
})

describe('composeMoveToast 多条失败', () => {
  it('失败多于 1 条 → 追加 move.toast.failedList（首个原因只代表一条）', () => {
    const out = composeMoveToast({
      requested: 3,
      moved: 1,
      failures: [f('s-2', 'log-not-found', '找不到日志'), f('s-3', undefined, '其它错误')],
      targetTitle: 'x',
      t,
    })
    expect(out.text).toContain('[move.toast.failedList n=2]')
  })

  it('只有 1 条失败 → 不追加该段（首个原因已是全部）', () => {
    const out = composeMoveToast({
      requested: 2, moved: 1, failures: [f('s-2', undefined, '其它错误')], targetTitle: 'x', t,
    })
    expect(out.text).not.toContain('move.toast.failedList')
  })
})

describe('composeMoveToast 空失败原因', () => {
  it('reason 与 code 都缺 → 用 ? 占位（不留空括号）', () => {
    const out = composeMoveToast({
      requested: 2, moved: 1, failures: [f('s-2')], targetTitle: 'x', t,
    })
    expect(out.text).toContain('reason=?')
  })
})

describe('composeMoveToast 兜底记账需重启（issue #7）', () => {
  it('pendingRestart=true → 末尾追加 move.restartNeeded，成败色不变', () => {
    const out = composeMoveToast({
      requested: 1, moved: 1, failures: [], targetTitle: '目标工区', pendingRestart: true, t,
    })
    expect(out.ok).toBe(true)
    expect(out.text).toBe('[move.done title=目标工区,n=1] [move.restartNeeded]')
  })

  it('缺省 / false → 不追加（宿主写链路径不该出现重启提示）', () => {
    const omitted = composeMoveToast({ requested: 1, moved: 1, failures: [], targetTitle: 'x', t })
    expect(omitted.text).not.toContain('move.restartNeeded')
    const explicitFalse = composeMoveToast({
      requested: 1, moved: 1, failures: [], targetTitle: 'x', pendingRestart: false, t,
    })
    expect(explicitFalse.text).not.toContain('move.restartNeeded')
  })

  it('部分失败 + pendingRestart → 两段都追加，ok 仍按 moved>0', () => {
    const out = composeMoveToast({
      requested: 2, moved: 1, failures: [f('s-2', undefined, '其它错误')], targetTitle: 'x', pendingRestart: true, t,
    })
    expect(out.ok).toBe(true)
    expect(out.text).toContain('move.restartNeeded')
    expect(out.text).toContain('move.done.partial')
  })
})
