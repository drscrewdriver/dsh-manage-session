/**
 * 新面臂 `session-menu-move` 单测：锁贡献形状（id/target/order=650/children/
 * disabled/run）、缓存空返 `[]`、`run` 以 `(sessionId, workspaceId)` 调 `runMove`、
 * dispose 反注册。
 *
 * 组件渲染 / 宿主菜单落位 / 子菜单展开属真机目视（checklist C1/C2），不在本套件。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CTX_MENU_MOVE_ICON_KEY, CTX_MENU_MOVE_ID, CTX_MENU_MOVE_ORDER, CTX_MENU_TARGET,
  MOVE_ICON_SVG, installCtxMenuMove, makeMoveContribution,
  type WorkspaceRowLite,
} from '../src/client/session-menu-move.ts'
import type { ContextMenusFace, MenuContributionLike } from '../src/client/context-menus-face.ts'

// 工作区表 / 会话表走 HTTP，单测里换成可控桩。
const { workspacesMock, catalogMock } = vi.hoisted(() => ({
  workspacesMock: vi.fn(),
  catalogMock: vi.fn(),
}))
vi.mock('../src/client/host-api.ts', () => ({
  callStewardItems: (method: string, body: unknown) =>
    (method === 'session-workspaces-list' ? workspacesMock(body) : catalogMock(method, body)),
}))

const ROWS: WorkspaceRowLite[] = [
  { id: 'w-src', title: '源工区', path: 'E:\\test\\ws-src' },
  { id: 'w-dst', title: '目标工区', path: 'E:\\test\\ws-dst' },
]

beforeEach(() => {
  workspacesMock.mockReset()
  catalogMock.mockReset()
  workspacesMock.mockResolvedValue({ ok: true, items: ROWS })
  catalogMock.mockResolvedValue({ ok: true, items: [] })
})

describe('注册面常量', () => {
  it('id / target / order=650（items 段，落在 archive 600 之后）', () => {
    expect(CTX_MENU_MOVE_ID).toBe('dsh-manage-session.move')
    expect(CTX_MENU_TARGET).toBe('session')
    expect(CTX_MENU_MOVE_ORDER).toBe(650)
    // 650 > 600（宿主 archive）且 < 700（删除臂 footer）：不跨段、不与破坏性动作成组
    expect(CTX_MENU_MOVE_ORDER).toBeGreaterThan(600)
    expect(CTX_MENU_MOVE_ORDER).toBeLessThan(700)
  })

  it('图标 key 自注册且 SVG 是内联 16×16', () => {
    expect(CTX_MENU_MOVE_ICON_KEY).toBe('dsh-manage-session.move')
    expect(MOVE_ICON_SVG).toContain('<svg')
    expect(MOVE_ICON_SVG).toContain('width="16"')
    expect(MOVE_ICON_SVG).toContain('viewBox="0 0 16 16"')
  })
})

describe('makeMoveContribution（子菜单形状）', () => {
  const mk = (opts: {
    rows?: readonly WorkspaceRowLite[]
    cwd?: string | undefined
    runMove?: (sid: string, wid: string) => Promise<void>
  } = {}) => makeMoveContribution({
    workspaces: () => opts.rows ?? ROWS,
    cwdOf: () => opts.cwd,
    runMove: opts.runMove ?? vi.fn(async () => {}),
    t: (k) => `T:${k}`,
  })

  it('注册面：id/target/order=650', () => {
    const c = mk()
    expect(c.id).toBe(CTX_MENU_MOVE_ID)
    expect(c.target).toBe(CTX_MENU_TARGET)
    expect(c.order).toBe(CTX_MENU_MOVE_ORDER)
  })

  it('可见时解析出一条动作，children 每个工作区一条', () => {
    const acts = mk().resolve({ sessionId: 'session-abc' })
    expect(acts).toHaveLength(1)
    const a = acts[0]
    expect(a.label).toBe('T:move.menuLabel')
    expect(a.icon).toEqual({ key: CTX_MENU_MOVE_ICON_KEY })
    // 不设 afterContent / separatorBefore / danger：落 items 段
    expect(a.afterContent).toBeUndefined()
    expect(a.separatorBefore).toBeUndefined()
    expect(a.danger).toBeUndefined()
    expect(a.children).toHaveLength(2)
    expect(a.children!.map(c2 => c2.id)).toEqual(['w-src', 'w-dst'])
    expect(a.children!.map(c2 => c2.label)).toEqual(['源工区', '目标工区'])
  })

  it('当前所在工作区 disabled:true，其余可点', () => {
    const acts = mk({ cwd: 'E:\\test\\ws-src' }).resolve({ sessionId: 'session-abc' })
    const children = acts[0].children!
    expect(children.find(c2 => c2.id === 'w-src')?.disabled).toBe(true)
    expect(children.find(c2 => c2.id === 'w-dst')?.disabled).toBe(false)
  })

  it('cwd 取不到 → 不置灰任何行（宁可不灰，也不误灰可用目标）', () => {
    const children = mk({ cwd: undefined }).resolve({ sessionId: 'session-abc' })[0].children!
    expect(children.every(c2 => c2.disabled === false)).toBe(true)
  })

  it('工作区缓存为空 → resolve 返回 []（不渲染空子菜单）', () => {
    expect(mk({ rows: [] }).resolve({ sessionId: 'session-abc' })).toEqual([])
  })

  it('target 取不到 id → 空数组', () => {
    expect(mk().resolve(null as never)).toEqual([])
    expect(mk().resolve({} as never)).toEqual([])
  })

  it('点子菜单项以 (sessionId, workspaceId) 调 runMove', () => {
    const runMove = vi.fn(async () => {})
    const children = mk({ runMove }).resolve({ sessionId: 'session-xyz' })[0].children!
    children.find(c2 => c2.id === 'w-dst')!.run()
    expect(runMove).toHaveBeenCalledWith('session-xyz', 'w-dst')
  })

  it('runMove 抛错不冒泡（日志兜底）', async () => {
    const log = vi.fn()
    const runMove = vi.fn(async () => { throw new Error('boom') })
    const c = makeMoveContribution({
      workspaces: () => ROWS, cwdOf: () => undefined, runMove, log, t: (k) => k,
    })
    const child = c.resolve({ sessionId: 'session-1' })[0].children![0]
    expect(() => child.run()).not.toThrow()
    await Promise.resolve()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('boom'))
  })

  it('贡献带 observe（无反应式依赖返空数组）', () => {
    const c = mk()
    expect(typeof c.observe).toBe('function')
    expect(c.observe?.({ sessionId: 's' })).toEqual([])
  })
})

describe('installCtxMenuMove（预取缓存 + 装配 + dispose）', () => {
  /** 让预取的 promise 链跑完。 */
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve()
  }

  it('注册贡献、预取工作区表、dispose 调反注册', async () => {
    let captured: MenuContributionLike | undefined
    const off = vi.fn()
    const contextMenus: ContextMenusFace = {
      register: (c) => { captured = c; return off },
    }
    const dispose = installCtxMenuMove(contextMenus, { runMove: async () => {} })
    expect(captured?.order).toBe(CTX_MENU_MOVE_ORDER)
    // 首刷前缓存空 → 不渲染
    expect(captured?.resolve({ sessionId: 'session-1' })).toEqual([])
    await settle()
    // 首刷后缓存有值 → 出子菜单（不是「压根没刷新」的假绿）
    expect(workspacesMock).toHaveBeenCalled()
    const acts = captured!.resolve({ sessionId: 'session-1' })
    expect(acts).toHaveLength(1)
    expect(acts[0].children).toHaveLength(2)
    dispose()
    expect(off).toHaveBeenCalledTimes(1)
  })

  it('工作区表读不到（ok:false）→ 缓存保持空，不出空子菜单', async () => {
    workspacesMock.mockResolvedValue({ ok: false, items: [], error: 'boom' })
    let captured: MenuContributionLike | undefined
    const contextMenus: ContextMenusFace = {
      register: (c) => { captured = c; return () => {} },
    }
    const dispose = installCtxMenuMove(contextMenus, { runMove: async () => {} })
    await settle()
    expect(captured?.resolve({ sessionId: 'session-1' })).toEqual([])
    dispose()
  })

  it('cwd 映射来自会话表：置灰跟随缓存', async () => {
    catalogMock.mockResolvedValue({
      ok: true,
      items: [{ sessionId: 'session-1', cwd: 'E:\\test\\ws-dst' }],
    })
    let captured: MenuContributionLike | undefined
    const contextMenus: ContextMenusFace = {
      register: (c) => { captured = c; return () => {} },
    }
    const dispose = installCtxMenuMove(contextMenus, { runMove: async () => {} })
    await settle()
    const children = captured!.resolve({ sessionId: 'session-1' })[0].children!
    expect(children.find(c2 => c2.id === 'w-dst')?.disabled).toBe(true)
    expect(children.find(c2 => c2.id === 'w-src')?.disabled).toBe(false)
    dispose()
  })

  it('30s 定时刷新：工作区表变化后子菜单跟着变', async () => {
    vi.useFakeTimers()
    try {
      let captured: MenuContributionLike | undefined
      const contextMenus: ContextMenusFace = {
        register: (c) => { captured = c; return () => {} },
      }
      const dispose = installCtxMenuMove(contextMenus, { runMove: async () => {} })
      await settle()
      expect(captured!.resolve({ sessionId: 's' })[0].children).toHaveLength(2)

      // 表新增一个工作区 → 定时刷新后必须出现在子菜单里
      workspacesMock.mockResolvedValue({
        ok: true,
        items: [...ROWS, { id: 'w-new', title: '新工区', path: 'E:\\test\\ws-new' }],
      })
      await vi.advanceTimersByTimeAsync(30_000)
      await settle()
      expect(captured!.resolve({ sessionId: 's' })[0].children).toHaveLength(3)
      dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('dispose 后不再刷新（定时器已清）', async () => {
    vi.useFakeTimers()
    try {
      const contextMenus: ContextMenusFace = { register: () => () => {} }
      const dispose = installCtxMenuMove(contextMenus, { runMove: async () => {} })
      await settle()
      const callsBefore = workspacesMock.mock.calls.length
      dispose()
      await vi.advanceTimersByTimeAsync(90_000)
      await settle()
      expect(workspacesMock.mock.calls.length).toBe(callsBefore)
    } finally {
      vi.useRealTimers()
    }
  })
})
