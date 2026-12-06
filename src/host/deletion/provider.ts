/**
 * 会话删除 provider（dsh-go 桥的 fallback 契约实现）。
 *
 * 背景：dsh-go 的「删除会话」不是插件接口 —— 桥 `runtime/bridge/dsh-go-bridge/
 * lib/session-deletion.js` 只认补丁版引擎里六个服务上的版本哨兵，且
 * `process.platform === "win32"` 直接短路。插件侧唯一能被它接住的位置，是一份
 * 约定好名字的宿主服务：`sessionDeletionProvider`（version === 1）。
 *
 * 职责分层（本文件只做**策略**，不做物理删除）：
 * - 物理删除由宿主半身既有链路完成（归档 → 剥活会话 → 删目录/缓存/记账 →
 *   墓碑），与面板 `session-history-purge` 共用同一实现，本文件只调 `remove()`；
 * - 本文件负责契约语义：活跃/排程**拒绝**而不是替调用方掐断进行中的工作，
 *   拒绝码沿用 dsh-go 的六码，身份与墓碑按宿主事实落账。
 *
 * 为什么必须拒绝：面板上的「清理」是用户亲手点的，强停活跃会话是合理妥协；
 * provider 的调用方是另一端的 App，替它停掉正在跑的回合/排程属于越权。
 */

/** dsh-go 桥使用的拒绝码（与 `lib/session-deletion.js` 的 STATUS 表一致）。 */
export type SessionDeletionRefusalCode =
  | 'session-active'
  | 'session-related'
  | 'writer-held'
  | 'not-found'
  | 'unavailable'
  | 'failed'

/** 契约版本：唯一判定依据（桥按 `version === 1` 认人）。 */
export const SESSION_DELETION_PROVIDER_VERSION = 1 as const
/** 宿主服务名。 */
export const SESSION_DELETION_PROVIDER_SERVICE = 'sessionDeletionProvider'

/**
 * 拒绝。`code` 供调用方做 HTTP 状态映射；`message` 只进日志，不含路径与转录。
 */
export class SessionDeletionRefusal extends Error {
  readonly code: SessionDeletionRefusalCode

  constructor(code: SessionDeletionRefusalCode, message?: string) {
    super(message ?? code)
    this.name = 'SessionDeletionRefusal'
    this.code = code
  }
}

/** `workspace/session-activity` 的一项（结构化镜像，宿主私有类型不进本包）。 */
interface SessionActivityLike {
  kind?: unknown
}

/** 退场墓碑形状（与 `history/tombstones.ts` 的 `RetiredTombstone` 同形）。 */
export interface RetiredTombstoneLike {
  sessionId: string
  retiredAt: string
  source: string
  state?: 'deleted' | 'pending-cleanup'
  reason?: string
  createdAt?: number
  cwd?: string
}

/** provider 对外形状：桥只要求 version + delete。 */
export interface SessionDeletionProviderFace {
  readonly version: typeof SESSION_DELETION_PROVIDER_VERSION
  readonly implementation: { name: string; version: string }
  available(): Promise<boolean>
  delete(sessionId: string): Promise<void>
}

/** 需要的最小运行时面（便于单测直接喂对象）。 */
export interface SessionDeletionProviderDeps {
  /** 宿主上下文镜像；只用 `waterfall` 一个面。 */
  ctx?: {
    waterfall?(
      name: string,
      payload: { sessionId: string },
      next: () => Promise<readonly SessionActivityLike[]>,
    ): Promise<readonly SessionActivityLike[]>
  }
  /** 物理删除入口（宿主半身实现；`skipped` = 会话本就不存在）。失败应抛错。 */
  remove?: (sessionId: string) => Promise<{ skipped?: boolean }>
  /** 删除能力是否在位（缺省按 `remove` 是否存在判断）。 */
  canDelete?: () => boolean
  log: (message: string) => void
  /** 进程内墓碑（catalog 据此隐藏已删会话）。 */
  tombstones?: Map<string, RetiredTombstoneLike>
  /** 台账落盘回调（缺省 = 不落盘，单测用）。 */
  appendTombstones?: (records: RetiredTombstoneLike[]) => void
  /** 删除后作废标题缓存。 */
  invalidateTitles?: (ids: readonly string[]) => void
  /** 删除前取会话身份（createdAt/cwd），墓碑要用；缺省时留空。 */
  identities?: () => Promise<Map<string, { createdAt?: number; cwd?: string }>>
  /** 删除后判定目录/投影缓存是否真的没了（区分 deleted 与 pending-cleanup）。 */
  remains?: (sessionId: string) => { dir?: string; cacheFile?: string } | undefined
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

const isActiveRejection = (err: unknown): boolean => {
  const name = err instanceof Error ? err.name : ''
  return /active/i.test(name) || /is active|active session/i.test(messageOf(err))
}

const isUnknownSession = (err: unknown): boolean =>
  /UnknownSession/i.test(err instanceof Error ? err.name : '')
  || /unknown session|not found|不存在/i.test(messageOf(err))

const isWriterHeld = (err: unknown): boolean =>
  /AlreadyOwned|writer/i.test(err instanceof Error ? err.name : '')
  || /owned by another writer/i.test(messageOf(err))

/**
 * 问一次活动瀑布。
 *
 * 宿主没有这个面时**不谎报**：返回 `undefined` 表示「查不到」，调用方按放行 +
 * 日志处理（老线/精简装配），而不是假装没有活动。
 * @returns 活动家族名列表；`undefined` = 宿主没有该面。
 */
async function readActivity(
  deps: SessionDeletionProviderDeps,
  sessionId: string,
): Promise<readonly string[] | undefined> {
  const waterfall = deps.ctx?.waterfall
  if (typeof waterfall !== 'function') return undefined
  const listed = await waterfall.call(deps.ctx, 'workspace/session-activity', { sessionId }, () =>
    Promise.resolve([]),
  )
  if (!Array.isArray(listed)) return []
  return listed.map((entry) => String((entry as SessionActivityLike)?.kind ?? ''))
}

/**
 * 建立 provider 实例。
 *
 * `available()` 只看物理删除面是否在位，**不看平台**：Windows 能不能删是
 * dsh-go 自己的策略（内置补丁路径短路），provider 路径不该跟着残废。
 * @param deps - 宿主最小面（见 {@link SessionDeletionProviderDeps}）。
 * @param implementation - 诊断用身份（name/version），不参与判定。
 */
export function createSessionDeletionProvider(
  deps: SessionDeletionProviderDeps,
  implementation: { name: string; version: string },
): SessionDeletionProviderFace {
  const available = (): boolean =>
    deps.canDelete !== undefined ? deps.canDelete() : typeof deps.remove === 'function'

  const markDeleted = (sessionId: string, identity: { createdAt?: number; cwd?: string } | undefined): void => {
    const remains = deps.remains?.(sessionId)
    const state = remains !== undefined && (remains.dir !== undefined || remains.cacheFile !== undefined)
      ? 'pending-cleanup'
      : 'deleted'
    const record: RetiredTombstoneLike = {
      sessionId,
      retiredAt: new Date().toISOString(),
      source: 'dsh-go-provider',
      state,
      ...(state === 'pending-cleanup' ? { reason: '会话目录或投影缓存仍在（宿主占用/权限/跨盘）' } : {}),
      ...(identity?.createdAt === undefined ? {} : { createdAt: identity.createdAt }),
      ...(identity?.cwd === undefined ? {} : { cwd: identity.cwd }),
    }
    try {
      deps.tombstones?.set(sessionId, record)
    } catch { /* 墓碑只防复活，写不进不影响已完成的物理删除 */ }
    try {
      deps.appendTombstones?.([record])
    } catch (err) {
      deps.log(`provider tombstone append failed for ${sessionId}: ${messageOf(err)}`)
    }
    if (state === 'pending-cleanup') deps.log(`provider delete ${sessionId}: pending-cleanup (实体仍在)`)
  }

  return {
    version: SESSION_DELETION_PROVIDER_VERSION,
    implementation,
    async available() {
      return available()
    },
    async delete(sessionId: string) {
      if (typeof sessionId !== 'string' || sessionId === '' || sessionId.length > 256) {
        throw new SessionDeletionRefusal('failed', 'sessionId 必须是 1..256 的字符串')
      }
      if (!available() || deps.remove === undefined) {
        throw new SessionDeletionRefusal('unavailable', '宿主未提供删除面')
      }

      // ① 活跃/排程：删之前拒绝，绝不替调用方掐掉正在进行的工作。
      let kinds: readonly string[] | undefined
      try {
        kinds = await readActivity(deps, sessionId)
      } catch (err) {
        // 探针失败 = 无法证明空闲，破坏性操作一律拒绝（显式优先）。
        throw new SessionDeletionRefusal('failed', `活动探针失败：${messageOf(err)}`)
      }
      if (kinds === undefined) deps.log(`provider delete ${sessionId}: 宿主无 session-activity 面，跳过活动判定`)
      else if (kinds.includes('schedule')) throw new SessionDeletionRefusal('session-related', '该会话有未完成的排程任务')
      else if (kinds.length > 0) throw new SessionDeletionRefusal('session-active', '该会话仍有进行中的工作')

      let identity: { createdAt?: number; cwd?: string } | undefined
      try {
        identity = (await deps.identities?.())?.get(sessionId)
      } catch { /* 身份拿不到不影响删除 */ }

      // ② 物理删除：错误按 dsh-go 的码归一。
      let skipped = false
      try {
        const outcome = await deps.remove(sessionId)
        skipped = outcome?.skipped === true
      } catch (err) {
        if (isWriterHeld(err)) throw new SessionDeletionRefusal('writer-held', '会话被另一个写者持有')
        if (isUnknownSession(err)) throw new SessionDeletionRefusal('not-found', '会话不存在')
        if (isActiveRejection(err)) throw new SessionDeletionRefusal('session-active', '该会话仍有进行中的工作')
        throw new SessionDeletionRefusal('failed', messageOf(err))
      }
      // 未知会话在宿主语义里是「残留记账清掉」，对调用方就是 not-found。
      if (skipped) throw new SessionDeletionRefusal('not-found', '会话不存在')

      markDeleted(sessionId, identity)
      try {
        deps.invalidateTitles?.([sessionId])
      } catch { /* 缓存作废失败不影响删除结论 */ }
    },
  }
}
