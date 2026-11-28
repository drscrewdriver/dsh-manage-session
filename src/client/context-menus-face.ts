/**
 * 宿主 `contextMenus` 服务面的结构化镜像（新面臂用，0.2.2-alpha.3 起）。
 *
 * 为什么本地声明接口而不 value-import `@deepseek-ai/dsh-client-ui-context-menu`：
 * 本仓纪律是「任何新代码不得 value-import 宿主包」——老线（≤0.2.2-alpha.2）该包
 * 缺席时 ModuleLoader 解析会拖垮整个 client 半。故这里只按 findings F1 观测到的
 * 宿主契约形状镜像一份类型，运行期一律走 `ctx.get('contextMenus')` 软探测 +
 * `typeof register === 'function'` 判定存在性（与 dsh-perm-gate 能力探测同范式）。
 */

/** `resolve`/`run` 回调收到的上下文（宿主把当前会话行作为 target 传入）。 */
export interface MenuResolveCtx {
  /** 目标对象：会话行身份，形态随宿主版本变（sessionId 串 / node / row）。 */
  target: unknown
}

/**
 * 一条菜单动作贡献（宿主 MenuOverlay 据 `afterContent` 决定落 items 还是 footer）。
 * 只镜像本插件用到的字段，其余宿主可选字段不声明。
 */
export interface MenuActionLike {
  id: string
  label?: string | (() => string)
  /** 破坏性样式交给宿主原生渲染（新面不自绘，spec §A）。 */
  danger?: boolean
  /** 本行前插一条分隔线（与上一个 footer 动作成组，紧随 archive）。 */
  separatorBefore?: boolean
  /** true → 落 footer 段（在 children 之后）；false/缺省 → items 段。 */
  afterContent?: boolean
  /** 可选：宿主每帧重判可见性时用（本臂当前用 resolve 返空数组控制）。 */
  enabled?: (ctx: MenuResolveCtx) => boolean
  /** 执行动作（一次点击即触发；两步确认由宿主 danger 语义承载）。 */
  run: (ctx: MenuResolveCtx) => void | Promise<void>
}

/** 一个注册到 `contextMenus` 的动作贡献项（决定落哪个 target、排位与如何解析）。 */
export interface MenuContributionLike {
  /** 全局唯一 id（包名空间，避免遮蔽宿主行）。 */
  id: string
  /** 挂载目标：会话行用 `session`（宿主内置动作即挂此 target）。 */
  target: string
  /** 段位内排位；跨不过 items/children/footer 三段边界（findings F1）。 */
  order: number
  /** 每次菜单展开时解析出本臂要出的动作（不可见返回空数组）。 */
  resolve: (ctx: MenuResolveCtx) => MenuActionLike[]
}

/** `contextMenus` 服务的最小面（仅声明用到的成员）。 */
export interface ContextMenusFace {
  /** 注册一个动作贡献，返回反注册函数。 */
  register: (contrib: MenuContributionLike) => () => void
  /** 当前激活 target（可选，本臂不用）。 */
  active?: () => unknown
  /** 通知宿主重新 resolve（可见性异步翻转后主动刷新菜单用）。 */
  notify?: () => void
}
