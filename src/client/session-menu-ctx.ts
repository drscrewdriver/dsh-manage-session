/**
 * 新面臂：会话「…」菜单删除行，走宿主 `contextMenus` 服务（0.2.2-alpha.3 起）。
 *
 * 与 legacy 臂的关系（spec §A / findings F1/F2）：
 *  - 本臂把删除行注册进 footer 段（`order:700` + `afterContent:true`），紧随宿主
 *    内置 archive(600) —— 这是「下移到归档之后」唯一能跨段边界的落法（调 order
 *    在 children 段里挪不过去）。
 *  - 装配期由 `ctx.get('contextMenus')` 探测决定；本臂存在时**不再装配 legacy 席位**
 *    （互斥，从根上消灭 F2 双行竞态）。
 *  - 破坏性样式交宿主原生 `danger:true`，本臂不自绘；两步确认在 legacy 自绘臂保留。
 *
 * 可见性闸门 = `deleteEntryVisible({directDelete, historyFiles})`（F3 修，双开关都放行
 * 才出）。探针异步，故本模块维护一份缓存可见性 + 定时刷新；翻转只更新缓存，
 * **不通知宿主**——`resolve()` 每次开菜单都现调，缓存翻新后下一次解析自然生效
 * （宿主 `contextMenus.notify` 是 toast API，误当刷新钩子会弹空 toast，见 issue #5）。
 */
import { deleteEntryVisible } from './delete-visibility.ts'
import { probeDeleteSwitches } from './host-api.ts'
import type { ContextMenusFace, MenuActionLike, MenuContributionLike, MenuTargetLike } from './context-menus-face.ts'

/** 本臂注册 id（与 legacy 席位命名空间一致，同刻只有一条臂装配）。 */
export const CTX_MENU_DELETE_ID = 'dsh-manage-session.delete'
/** 挂载目标：宿主内置会话动作都挂 `session`。 */
export const CTX_MENU_TARGET = 'session'
/** footer 段排位：紧随宿主 archive(600)，破坏性动作成组在最末。 */
export const CTX_MENU_DELETE_ORDER = 700
/** 图标 key：宿主 `contextMenu.icon` 槽已注册 `workspace.delete` = IconTrashOutlineRegular（垃圾桶）。 */
export const CTX_MENU_DELETE_ICON_KEY = 'workspace.delete'
/** 可见性缓存刷新周期（菜单非高频，30s 足够跟手且省往返）。 */
const VISIBILITY_REFRESH_MS = 30_000

/** 从宿主 target 提取会话 id（宿主 0.2.2 实测传 target.sessionId；防御式兼容其它形态）。 */
export function sessionIdFromTarget(target: MenuTargetLike | unknown): string | undefined {
  if (typeof target === 'string') return target === '' ? undefined : target
  if (target === null || typeof target !== 'object') return undefined
  const o = target as { sessionId?: unknown; id?: unknown; node?: { id?: unknown }; row?: { id?: unknown } }
  for (const cand of [o.sessionId, o.id, o.node?.id, o.row?.id]) {
    if (typeof cand === 'string' && cand !== '') return cand
  }
  return undefined
}

/** 贡献构造依赖（纯 resolve 面，单测可直接喂）。 */
export interface CtxDeleteDeps {
  /** 当前删除入口是否可见（缓存探针写入，同步读）。 */
  isVisible: () => boolean
  /** locale 译器（缺席回退内置 zh 文案）。 */
  t?: (key: string) => string
  /** 执行删除（同一 session-history-purge 链路）。 */
  runDelete: (sessionId: string) => Promise<void>
  /** 失败日志（best-effort，绝不抛给宿主）。 */
  log?: (msg: string) => void
}

/**
 * 构造本臂的 `contextMenus` 贡献项（纯：不可见 / 取不到 id → resolve 返空数组）。
 * @param deps - 可见性 + 文案 + 删除执行 + 日志。
 * @returns 一个 footer 段动作贡献。
 */
export function makeDeleteContribution(deps: CtxDeleteDeps): MenuContributionLike {
  const { isVisible, runDelete, log } = deps
  return {
    id: CTX_MENU_DELETE_ID,
    target: CTX_MENU_TARGET,
    order: CTX_MENU_DELETE_ORDER,
    // 无 cordis 反应式依赖（可见性走 HTTP 缓存探针，每次 resolve 现读）。
    observe: () => [],
    resolve: (target: MenuTargetLike): MenuActionLike[] => {
      if (!isVisible()) return []
      const sid = sessionIdFromTarget(target)
      if (sid === undefined) return []
      return [{
        id: 'delete',
        label: deps.t?.('menu.deleteSession') ?? '删除会话',
        icon: { key: CTX_MENU_DELETE_ICON_KEY },
        danger: true,
        separatorBefore: true,
        afterContent: true,
        run: (): void => {
          void runDelete(sid).catch((err: unknown) => log?.(`ctx delete run failed: ${String(err)}`))
        },
      }]
    },
  }
}

/** 安装装配额外依赖。 */
export interface InstallCtxMenuDeleteDeps {
  t?: (key: string) => string
  /** 执行删除（同一 session-history-purge 链路，与 legacy 臂共用）。 */
  runDelete: (sessionId: string) => Promise<void>
  log?: (msg: string) => void
}

/**
 * 装配新面臂：注册贡献 + 维护缓存可见性（首刷 + 定时刷）。
 * 返回 dispose（反注册 + 清定时器）。任何内部异常吞掉——本臂绝不允许拖垮宿主。
 * @param contextMenus - `ctx.get('contextMenus')` 拿到的服务面（调用方已判存在）。
 * @param deps - 文案 / 删除执行 / 日志。
 */
export function installCtxMenuDelete(
  contextMenus: ContextMenusFace,
  deps: InstallCtxMenuDeleteDeps,
): () => void {
  let visible = false
  let disposed = false
  const runDelete = deps.runDelete

  const refresh = (): void => {
    void probeDeleteSwitches()
      .then((sw) => {
        if (disposed) return
        // 只更新缓存：下一次 resolve() 现读它。宿主没有「重新 resolve」的刷新钩子，
        // 而它的 notify 是 toast API —— 在这里调只会弹一条空 toast（issue #5）。
        visible = deleteEntryVisible(sw)
      })
      .catch((err: unknown) => deps.log?.(`ctx delete probe failed: ${String(err)}`))
  }

  const off = contextMenus.register(makeDeleteContribution({
    isVisible: () => visible,
    t: deps.t,
    runDelete,
    log: deps.log,
  }), 'dsh-manage-session: ctx-menu delete row')

  refresh()
  const timer = typeof setInterval === 'function' ? setInterval(refresh, VISIBILITY_REFRESH_MS) : undefined

  return () => {
    disposed = true
    if (timer !== undefined) clearInterval(timer)
    try { off() } catch { /* dispose 尽力 */ }
  }
}
