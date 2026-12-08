/**
 * 新面臂 session-menu-ctx 单测（task_7）：锁注册形状（id/target/order 700/
 * afterContent/separatorBefore/danger）、不可见返空数组、run 走 purge 链路、
 * target 取 id 防御式，以及 installCtxMenuDelete 的注册/反注册装配。
 * 组件渲染/宿主菜单落位属真机目视（checklist C1/C9），不在本套件。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CTX_MENU_DELETE_ID, CTX_MENU_DELETE_ORDER, CTX_MENU_TARGET,
  installCtxMenuDelete, makeDeleteContribution, sessionIdFromTarget,
} from '../src/client/session-menu-ctx.ts'
import type { ContextMenusFace, MenuContributionLike } from '../src/client/context-menus-face.ts'

// 可见性探针走 HTTP，单测里换成可控桩（翻转用例要精确控制返回面）。
const { probeMock } = vi.hoisted(() => ({ probeMock: vi.fn() }))
vi.mock('../src/client/host-api.ts', () => ({ probeDeleteSwitches: probeMock }))

beforeEach(() => {
  probeMock.mockReset()
  probeMock.mockResolvedValue({ directDelete: false, historyFiles: true })
})

describe('sessionIdFromTarget（防御式取 id）', () => {
  it('字符串 / sessionId / id / node.id / row.id 都认；取不到返回 undefined', () => {
    expect(sessionIdFromTarget('s-1')).toBe('s-1')
    expect(sessionIdFromTarget({ sessionId: 's-2' })).toBe('s-2')
    expect(sessionIdFromTarget({ id: 's-3' })).toBe('s-3')
    expect(sessionIdFromTarget({ node: { id: 's-4' } })).toBe('s-4')
    expect(sessionIdFromTarget({ row: { id: 's-5' } })).toBe('s-5')
    expect(sessionIdFromTarget(null)).toBeUndefined()
    expect(sessionIdFromTarget({})).toBeUndefined()
    expect(sessionIdFromTarget('')).toBeUndefined()
  })
})

describe('makeDeleteContribution（footer 段形状 + 可见性闸门）', () => {
  const mk = (visible: boolean, runDelete = vi.fn(async () => {})) => makeDeleteContribution({
    isVisible: () => visible,
    runDelete,
    t: (k) => `T:${k}`,
  })

  it('注册面：id/target/order=700', () => {
    const c = mk(true)
    expect(c.id).toBe(CTX_MENU_DELETE_ID)
    expect(c.target).toBe(CTX_MENU_TARGET)
    expect(c.order).toBe(CTX_MENU_DELETE_ORDER)
    expect(c.order).toBeGreaterThan(600) // 紧随宿主 archive(600)
  })
  it('可见时解析出一条动作：afterContent/separatorBefore/danger 齐全', () => {
    const acts = mk(true).resolve({ sessionId: 'session-abc' })
    expect(acts).toHaveLength(1)
    const a = acts[0]
    expect(a.afterContent).toBe(true)
    expect(a.separatorBefore).toBe(true)
    expect(a.danger).toBe(true)
    expect(a.icon).toEqual({ key: 'workspace.delete' })
    expect(a.label).toBe('T:menu.deleteSession')
  })
  it('不可见 → resolve 返回空数组', () => {
    expect(mk(false).resolve({ sessionId: 'session-abc' })).toEqual([])
  })
  it('可见但 target 取不到 id → 空数组', () => {
    expect(mk(true).resolve(null as never)).toEqual([])
  })
  it('run 走 session-history-purge 链路（以 sessionId 调用 runDelete）', () => {
    const runDelete = vi.fn(async () => {})
    const acts = mk(true, runDelete).resolve({ sessionId: 'session-xyz' })
    acts[0].run()
    expect(runDelete).toHaveBeenCalledWith('session-xyz')
  })
  it('贡献带 observe（无反应式依赖返空数组）', () => {
    const c = mk(true)
    expect(typeof c.observe).toBe('function')
    expect(c.observe?.({ sessionId: 's' })).toEqual([])
  })
})

describe('installCtxMenuDelete（注册装配 + dispose）', () => {
  it('注册贡献、dispose 调反注册；探测异步不影响形状', () => {
    let captured: MenuContributionLike | undefined
    const off = vi.fn()
    const contextMenus: ContextMenusFace = {
      register: (c) => { captured = c; return off },
    }
    const dispose = installCtxMenuDelete(contextMenus, { runDelete: async () => {} })
    expect(captured).toBeDefined()
    expect(captured?.order).toBe(CTX_MENU_DELETE_ORDER)
    dispose()
    expect(off).toHaveBeenCalledTimes(1)
  })
})

describe('可见性翻转不得碰宿主 notify（issue #5）', () => {
  /** 让探针的 promise 与 refresh 的 then 链跑完。 */
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
  }

  it('缓存翻为可见后 resolve 出删除行，且从不调用 contextMenus.notify', async () => {
    probeMock.mockResolvedValue({ directDelete: true, historyFiles: true })
    let captured: MenuContributionLike | undefined
    // 宿主 notify 是 toast API：真实宿主会弹一条无文字的空 toast，这里用作「是否被误调」的探针。
    const notifySpy = vi.fn()
    const contextMenus = {
      register: (c: MenuContributionLike) => { captured = c; return () => {} },
      notify: notifySpy,
    } as unknown as ContextMenusFace

    const dispose = installCtxMenuDelete(contextMenus, { runDelete: async () => {} })
    await settle()

    expect(notifySpy).not.toHaveBeenCalled()
    // 缓存确实翻转了（不是「压根没刷新」造成的假绿）
    expect(captured?.resolve({ sessionId: 'session-1' })).toHaveLength(1)
    dispose()
  })

  it('跨一次定时刷新翻回不可见，同样不碰 notify', async () => {
    vi.useFakeTimers()
    try {
      let captured: MenuContributionLike | undefined
      const notifySpy = vi.fn()
      const contextMenus = {
        register: (c: MenuContributionLike) => { captured = c; return () => {} },
        notify: notifySpy,
      } as unknown as ContextMenusFace

      probeMock.mockResolvedValue({ directDelete: true, historyFiles: true })
      const dispose = installCtxMenuDelete(contextMenus, { runDelete: async () => {} })
      await settle()
      expect(captured?.resolve({ sessionId: 'session-2' })).toHaveLength(1)

      // 30s 定时刷新：探针改口为不可见，缓存必须跟着翻回来（不是「没刷新」的假绿）
      probeMock.mockResolvedValue({ directDelete: false, historyFiles: true })
      await vi.advanceTimersByTimeAsync(30_000)
      await settle()
      expect(captured?.resolve({ sessionId: 'session-2' })).toEqual([])

      expect(notifySpy).not.toHaveBeenCalled()
      dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
