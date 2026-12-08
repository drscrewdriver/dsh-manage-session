/**
 * 宿主 `contextMenus` 服务面的结构化镜像（新面臂用，0.2.2-alpha.3 起）。
 *
 * 形状来自宿主 asar 实测（0.2.2-rc.5，`dsh-client-ui-workspace` 的
 * `registerSessionMenus`）：宿主自身这样注册——
 *   ctx.effect(() => ctx.contextMenus.register({
 *     id, target:'session', order,
 *     observe: ({sessionId}) => [ ...reactive refs ],
 *     resolve: (target) => [ { id, label, icon, separatorBefore, afterContent, commandId, run } ],
 *   }, 'ui-workspace: <id> menu'))
 * 故：
 *  - 访问面是 **`ctx.contextMenus` 属性**（不是 `ctx.get('contextMenus')`），且必须包在
 *    `ctx.effect` 里靠 cordis 反应式在服务就绪时重跑（宿主装载序不保证早于插件）。
 *  - `resolve(target)` 直接收 target（`target.sessionId`），不是 `{target}`。
 *  - `register` 第二参是调试 label 串；返回 dispose 函数。
 *
 * 不 value-import `@deepseek-ai/dsh-client-ui-context-menu`——本仓纪律「新代码不得 value-import
 * 宿主包」，老线该包缺席时 ModuleLoader 解析会拖垮 client 半；这里只镜像观测到的契约形状。
 */

/** resolve 收到的会话目标（宿主传 target 本身，字段随版本变）。 */
export interface MenuTargetLike {
  /** 会话 id（宿主 0.2.2 实测字段）。 */
  sessionId?: string
  id?: string
  node?: { id?: string }
  row?: { id?: string }
  [k: string]: unknown
}

/**
 * 一条菜单动作（宿主 MenuOverlay 据 `afterContent` 决定落 items 还是 footer）。
 * 只镜像本插件用到的字段。
 */
export interface MenuActionLike {
  id: string
  label?: string | (() => string)
  /** 图标：按 key 引用宿主 `contextMenu.icon` 槽注册的图标（如 `workspace.delete` = 垃圾桶）。
   *  不传则该行无图标（宿主不内联 SVG，只认 key）。 */
  icon?: { key: string }
  /** 破坏性样式（宿主支持则原生渲染，不支持则忽略）。 */
  danger?: boolean
  /** 本行前插一条分隔线（与上一个 footer 动作成组，紧随 archive）。 */
  separatorBefore?: boolean
  /** true → 落 footer 段（在 children 之后）；false/缺省 → items 段。 */
  afterContent?: boolean
  /** 置灰不可点（宿主 `MenuActionView` 已有该字段；本镜像此前漏了它——
   *  缺了它「当前工作区置灰」就做不了，findings R6）。 */
  disabled?: boolean
  /** 子菜单（宿主 `menuEntries()` 见 `action.children !== undefined` 即渲染为
   *  `{ submenu: … }`，子项走同一套 `MenuEntry`；`run` 由 registry 的 `select()`
   *  按 `${parent}/${encodeURIComponent(action.id)}` 复合 id 回调）。 */
  children?: readonly MenuActionLike[]
  /** 执行动作（宿主实测为 nullary 闭包，一次点击即触发）。 */
  run: () => void | Promise<void>
}

/** 一个注册到 `contextMenus` 的动作贡献项。 */
export interface MenuContributionLike {
  /** 全局唯一 id（宿主内置动作用 `session.<id>` 前缀；本臂用包名空间）。 */
  id: string
  /** 挂载目标：会话行用 `session`。 */
  target: string
  /** 段位内排位；footer 段内紧随 archive(600) 用 700。 */
  order: number
  /** 宿主据此决定何时重解析；本臂可见性走 HTTP 缓存探针，无 cordis 反应式依赖 → 返回空数组。 */
  observe?: (ctx: { sessionId: string }) => readonly unknown[]
  /** 每次解析时返回本臂要出的动作（不可见 / 取不到 id → 空数组）。参数是 target 本身。 */
  resolve: (target: MenuTargetLike) => MenuActionLike[]
}

/**
 * `contextMenus` 服务面（宿主实测：register 带 label 第二参，返回 dispose）。
 *
 * **这里刻意不镜像 `notify`（issue #5）**：宿主 `contextMenus.notify` 不是
 * 「重新 resolve 菜单」的刷新钩子，而是上下文菜单模块的 **toast 通知 API**
 * （`notify(text, success?, action?)`）——无参调用等于弹一条**没有文字的空 toast**
 * （实测渲染成窗口顶部 32×24 的深色小药丸，停留 3 秒）。宿主侧的刷新语义本就不在
 * 这个服务上：`resolve()` 每次打开菜单都现调，可见性缓存翻新后下一次 resolve
 * 自然生效，不需要任何主动通知。不暴露该方法，让误用无从写起。
 */
export interface ContextMenusFace {
  register: (contrib: MenuContributionLike, label?: string) => () => void
}
