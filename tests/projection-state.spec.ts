/**
 * 热态投影状态归一的回归：钉住 0.3.0-rc.1 的 `getProjections(session)` 形状。
 *
 * 1. 只认 rc.1 的 `getProjections`（旧名 `checkpoint` 已删：只剩它时不得当成有热态）；
 * 2. `meta[key].error` 的停摆行必须单独标出来（rc.1 停摆不再抛错）；
 * 3. host-only 的停摆（只在 meta 里）也要交上去，不得从报告里消失。
 */
import { describe, expect, it } from 'vitest'
import { projectionRowsFromSnapshot, projectionStateForSession } from '../src/host/health/projection-state.ts'

const ctxWith = (services: Record<string, unknown>) => ({ get: (name: string) => services[name] })

describe('projectionStateForSession：rc.1 快照面', () => {
  it('从 getProjections(session) 取行：values → { val }', () => {
    const ctx = ctxWith({
      sessions: { get: () => ({ id: 's1' }) },
      sessionProjections: { getProjections: () => ({ values: { title: 'x' }, meta: { title: { seq: 3, error: false } } }) },
    })
    expect(projectionStateForSession(ctx, 's1')).toEqual({ title: { val: 'x' } })
  })

  it('旧名 checkpoint 不再被认作热态面（rc.1 已删）', () => {
    const ctx = ctxWith({
      sessions: { get: () => ({ id: 's1' }) },
      sessionProjections: { checkpoint: () => ({ title: { val: 'legacy' } }) },
    })
    expect(projectionStateForSession(ctx, 's1')).toBeUndefined()
  })

  it('meta[key].error 的停摆行带 stopped + seq', () => {
    const ctx = ctxWith({
      sessions: { get: () => ({ id: 's1' }) },
      sessionProjections: {
        getProjections: () => ({
          values: { title: 'x', sessionStats: { turns: 2 } },
          meta: { sessionStats: { seq: 41, error: true } },
          error: new Error('transition 炸了'),
        }),
      },
    })
    expect(projectionStateForSession(ctx, 's1')).toEqual({
      title: { val: 'x' },
      sessionStats: { val: { turns: 2 }, seq: 41, stopped: true },
    })
  })

  it('host-only 的停摆（只在 meta 里）也要交上去', () => {
    expect(projectionRowsFromSnapshot({ values: {}, meta: { hostOnly: { seq: 9, error: true } } }))
      .toEqual({ hostOnly: { seq: 9, stopped: true } })
  })

  it('没有可判定行 / 服务缺席 → undefined（gates 记 skipped）', () => {
    expect(projectionRowsFromSnapshot({ values: {}, meta: {} })).toBeUndefined()
    expect(projectionStateForSession(ctxWith({}), 's1')).toBeUndefined()
    expect(projectionStateForSession({}, 's1')).toBeUndefined()
  })
})
