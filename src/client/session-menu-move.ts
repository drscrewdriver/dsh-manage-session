/**
 * 新面臂：「…」菜单「移动到工作区」子菜单（宿主 `contextMenus` 服务，≥0.2.2-alpha.3）。
 *
 * 与删除臂（`session-menu-ctx.ts`）的分工与共性：
 *  - 共用同一份 `contextMenus` 探测与装配 effect（`client/index.ts`）——两条臂若各自
 *    轮询、各自 dispose，会出现「删除切了新臂、移动还留在 legacy」的错配（findings F5）；
 *  - 落位 **order 650 且不设 `afterContent`** → items 段（归档 600 之前的上半段），
 *    破坏性动作（删除 700 / footer）保持最末；
 *  - 子菜单是宿主原生能力：`action.children` 非 undefined 即渲染成 `{submenu}`（findings F4）。
 *
 * **`resolve` 必须同步**（findings F3）：宿主 `MenuRegistry.resolve()` 拿到 Promise 会
 * `clear()` 走异步路径，期间菜单先渲染空，而且 `signal` 在菜单关闭时会 abort。
 * 所以工作区表**预取进缓存**（首刷 + 30s 定时刷新），`resolve` 只读缓存。
 *
 * 图标：宿主 `renderSlot('contextMenu.icon', …, { entryKey: icon.key })` **只认已注册的 key**
 * （findings F4），宿主没有「移动」语义的 key 可借（删除行借的是 `workspace.delete`），
 * 故本模块导出 `MOVE_ICON_SVG`，由装配期 `slots.inject('contextMenu.icon', …)` 自注册。
 */
import type { ContextMenusFace, MenuActionLike, MenuContributionLike, MenuTargetLike } from './context-menus-face.ts'
import { sessionIdFromTarget } from './session-menu-ctx.ts'
import { callStewardItems } from './host-api.ts'

/** 本臂注册 id（与删除臂同命名空间，便于排查）。 */
export const CTX_MENU_MOVE_ID = 'dsh-manage-session.move'
/** 挂载目标：宿主内置会话动作都挂 `session`。 */
export const CTX_MENU_TARGET = 'session'
/**
 * 段位内排位：650 —— 落在 items 段（不设 afterContent），在宿主 archive(600) 之后、
 * 删除臂(700, footer) 之前。子菜单是可还原动作，不与破坏性动作成组。
 */
export const CTX_MENU_MOVE_ORDER = 650
/** 图标 key：本插件自注册（宿主无「移动」语义图标）。 */
export const CTX_MENU_MOVE_ICON_KEY = 'dsh-manage-session.move'
/** 工作区缓存刷新周期（工作区变动远低于会话，30s 足够；R4）。 */
const WORKSPACES_REFRESH_MS = 30_000

/**
 * 内联「文件夹 + 右箭头」图标（与 `manage.tsx` 行内 `iconMove` 同形，16×16，
 * stroke:currentColor 随主题/行色）。
 *
 * 宿主只认已注册的 key，缺注册则该行无图标、与相邻行视觉不齐（findings F4）；
 * 本仓纪律不允许 value-import 宿主图标包，所以自带一份。
 */
export const MOVE_ICON_SVG =
  '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" '
  + 'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M2 4.5h4l1.2 1.4H14V12H2z"/>'
  + '<path d="M6.5 8.4h3.4M8.6 7l1.4 1.4-1.4 1.4"/>'
  + '</svg>'

/** 目标工区行（与 host `session-workspaces-list` 同形）。 */
export interface WorkspaceRowLite {
  id: string
  title: string
  path: string
}

/** 贡献构造依赖（纯 resolve 面，单测可直接喂）。 */
export interface CtxMoveDeps {
  /** 工作区表（同步读缓存；空数组 = 表读不到，不渲染子菜单）。 */
  workspaces: () => readonly WorkspaceRowLite[]
  /**
   * 会话当前 cwd（同步读缓存）。用于把「当前所在工作区」置灰。
   * 取不到 → 不置灰任何行（宁可不灰，也不误灰一个能用的目标）。
   */
  cwdOf: (sessionId: string) => string | undefined
  /** locale 译器（缺席回退内置 zh 文案）。 */
  t?: (key: string) => string
  /** 执行移动（`session-move-batch`，单条集合）。 */
  runMove: (sessionId: string, workspaceId: string) => Promise<void>
  /** 失败日志（best-effort，绝不抛给宿主）。 */
  log?: (msg: string) => void
}

/**
 * 构造本臂的 `contextMenus` 贡献项（纯：缓存空 / 取不到 id → resolve 返空数组）。
 * @param deps - 工作区缓存 + cwd 缓存 + 文案 + 移动执行 + 日志。
 * @returns 一个 items 段、带原生子菜单的动作贡献。
 */
export function makeMoveContribution(deps: CtxMoveDeps): MenuContributionLike {
  const { workspaces, cwdOf, runMove, log } = deps
  return {
    id: CTX_MENU_MOVE_ID,
    target: CTX_MENU_TARGET,
    order: CTX_MENU_MOVE_ORDER,
    // 无 cordis 反应式依赖（工作区表走 HTTP 缓存预取，每次 resolve 现读）。
    observe: () => [],
    resolve: (target: MenuTargetLike): MenuActionLike[] => {
      const sid = sessionIdFromTarget(target)
      if (sid === undefined) return []
      const rows = workspaces()
      // 表读不到 → 不渲染空子菜单（findings F3：宁可不出现，也不出个空壳）。
      if (rows.length === 0) return []
      const cwd = cwdOf(sid)
      const children: MenuActionLike[] = rows.map(row => ({
        id: row.id,
        label: row.title,
        // 当前所在工作区置灰（移过去等于原地不动）
        disabled: cwd !== undefined && row.path === cwd,
        run: (): void => {
          void runMove(sid, row.id).catch((err: unknown) => log?.(`ctx move run failed: ${String(err)}`))
        },
      }))
      return [{
        id: 'move',
        label: deps.t?.('move.menuLabel') ?? '移动到工作区',
        icon: { key: CTX_MENU_MOVE_ICON_KEY },
        children,
        // 刻意不设 afterContent / separatorBefore / danger：落 items 段，可还原动作。
        run: (): void => { /* 有 children 时宿主走子菜单，本行 run 不会被调用 */ },
      }]
    },
  }
}

/** 安装装配额外依赖。 */
export interface InstallCtxMenuMoveDeps {
  t?: (key: string) => string
  runMove: (sessionId: string, workspaceId: string) => Promise<void>
  log?: (msg: string) => void
  /** 会话 cwd 来源（默认从 `session-catalog` 缓存取；单测可注入）。 */
  loadSessions?: () => Promise<{ sessionId: string; cwd: string }[]>
}

/**
 * 装配新面臂：注册贡献 + 预取并维护工作区表与 cwd 映射（首刷 + 定时刷）。
 *
 * 返回 dispose（反注册 + 清定时器）。任何内部异常吞掉——本臂绝不允许拖垮宿主。
 * @param contextMenus - `ctx.get('contextMenus')` 拿到的服务面（调用方已判存在）。
 * @param deps - 文案 / 移动执行 / 日志。
 */
export function installCtxMenuMove(
  contextMenus: ContextMenusFace,
  deps: InstallCtxMenuMoveDeps,
): () => void {
  let workspaces: WorkspaceRowLite[] = []
  const cwdBySession = new Map<string, string>()
  let disposed = false
  const loadSessions = deps.loadSessions ?? (async () => {
    const res = await callStewardItems<{ sessionId: string; cwd: string }>('session-catalog', {})
    return res.ok ? res.items : []
  })

  const refresh = (): void => {
    void callStewardItems<WorkspaceRowLite>('session-workspaces-list', {})
      .then((res) => {
        if (disposed) return
        workspaces = res.ok ? res.items : []
      })
      .catch((err: unknown) => deps.log?.(`ctx move workspaces failed: ${String(err)}`))
    // cwd 映射同刷：单条会话的 cwd 变了（刚被移动过），置灰判定要跟手。
    void loadSessions()
      .then((items) => {
        if (disposed) return
        cwdBySession.clear()
        for (const item of items) {
          if (typeof item.sessionId === 'string' && typeof item.cwd === 'string') {
            cwdBySession.set(item.sessionId, item.cwd)
          }
        }
      })
      .catch((err: unknown) => deps.log?.(`ctx move sessions failed: ${String(err)}`))
  }

  const off = contextMenus.register(makeMoveContribution({
    workspaces: () => workspaces,
    cwdOf: (sid) => cwdBySession.get(sid),
    t: deps.t,
    runMove: deps.runMove,
    log: deps.log,
  }), 'dsh-manage-session: ctx-menu move row')

  refresh()
  const timer = typeof setInterval === 'function' ? setInterval(refresh, WORKSPACES_REFRESH_MS) : undefined

  return () => {
    disposed = true
    if (timer !== undefined) clearInterval(timer)
    try { off() } catch { /* dispose 尽力 */ }
  }
}
