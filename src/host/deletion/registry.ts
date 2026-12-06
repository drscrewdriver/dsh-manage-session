/**
 * 会话删除 provider 的**共享注册表**（`sessionDeletionProviders`）。
 *
 * 背景：dsh-go 桥最初只认一个具名服务 `sessionDeletionProvider`，谁先注册谁独占。
 * 但删除能力本来就不该由某一个插件占有 —— 内置补丁引擎、我们的管理台、将来别的
 * 实现都可能各管一段（不同宿主、不同工作区、不同后端）。桥因此改成"聚合发现"：
 * 读这份注册表的 `list()`，再叠加旧的单名服务，去重后按顺序问 `handles()`。
 *
 * 设计约束（对应桥侧的多 provider 语义）：
 * - **不是独占**：任何插件都可以拿到这份注册表后 `register()`，条目只增不减；
 *   我们的实现只是第一个条目，不享有优先权；
 * - **不吞掉别人的表**：若注册表已由别的实现提供（例如将来某个官方实现），
 *   我们只往里追加，不改它的形状；
 * - **读面是唯一契约**：桥只调 `list()`，`register` 是本进程内插件之间的写法。
 *
 * 注册表本身是进程内瞬时对象，不落盘：删不掉的东西由 provider 自己记账。
 */

import type { SessionDeletionProviderFace } from './provider.ts'

/** 多 provider 注册表的宿主服务名。 */
export const SESSION_DELETION_PROVIDERS_SERVICE = 'sessionDeletionProviders'
/** 注册表协议版本（桥按 `version === 1` 认表）。 */
export const SESSION_DELETION_PROVIDERS_VERSION = 1 as const

/** 桥读取的最小形状。 */
export interface SessionDeletionProvidersFace {
  readonly version: typeof SESSION_DELETION_PROVIDERS_VERSION
  list(): readonly SessionDeletionProviderFace[]
  /** 追加一条实现；返回撤销函数。非本插件创建的表可以没有这个方法。 */
  register?(provider: SessionDeletionProviderFace): () => void
}

/** 注册表实现：只认 `version === 1` 且带 `delete` 的 provider。 */
function createRegistry(initial: SessionDeletionProviderFace): SessionDeletionProvidersFace {
  const providers: SessionDeletionProviderFace[] = []
  const register = (provider: SessionDeletionProviderFace): (() => void) => {
    if (provider?.version !== 1 || typeof provider.delete !== 'function') return () => {}
    providers.push(provider)
    return () => {
      const index = providers.indexOf(provider)
      if (index >= 0) providers.splice(index, 1)
    }
  }
  register(initial)
  return {
    version: SESSION_DELETION_PROVIDERS_VERSION,
    list: () => providers.slice(),
    register,
  }
}

/** 判断某个值是不是一份可用的注册表（不猜它的实现类）。 */
export function asSessionDeletionProviders(value: unknown): SessionDeletionProvidersFace | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const candidate = value as Partial<SessionDeletionProvidersFace>
  if (candidate.version !== SESSION_DELETION_PROVIDERS_VERSION) return undefined
  if (typeof candidate.list !== 'function') return undefined
  return candidate as SessionDeletionProvidersFace
}

/** attach 需要的最小宿主面（`ctx` 的结构子集，便于单测）。 */
export interface ProviderRegistryHost {
  get?(name: string): unknown
  provide?(name: string, value: unknown): unknown
}

/**
 * 把 provider 挂到共享注册表；表不存在就建一张。
 *
 * 失败一律**不抛**：删除 provider 是增强面，装不上不该连累管理台。调用方拿到
 * 布尔值决定是否打日志。
 *
 * @param host - 宿主上下文（`get` / `provide` 子集）。
 * @param provider - 要挂上去的实现。
 * @returns `true` 表示已进入注册表（新建或追加）。
 */
export function attachSessionDeletionProvider(
  host: ProviderRegistryHost,
  provider: SessionDeletionProviderFace,
): boolean {
  const existing = asSessionDeletionProviders(host.get?.(SESSION_DELETION_PROVIDERS_SERVICE))
  if (existing !== undefined) {
    // 别人的表：能追加就追加；只读表（没有 register）则保持距离，不去替换它。
    if (typeof existing.register === 'function') {
      existing.register(provider)
      return true
    }
    return false
  }
  try {
    host.provide?.(SESSION_DELETION_PROVIDERS_SERVICE, createRegistry(provider))
    return true
  } catch {
    // 竞态：另一个插件刚建好表。重新读一次，往里追加而不是抢名字。
    const raced = asSessionDeletionProviders(host.get?.(SESSION_DELETION_PROVIDERS_SERVICE))
    if (raced !== undefined && typeof raced.register === 'function') {
      raced.register(provider)
      return true
    }
    return false
  }
}
