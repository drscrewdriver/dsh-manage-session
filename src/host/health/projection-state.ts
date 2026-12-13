/**
 * 热态投影状态：gates 的**真判据来源**。
 *
 * 宿主 0.3.0-rc.1 删掉了 `sessionProjections.checkpoint(session)`，替代面是
 * `getProjections(session)` —— 一次一致读切面：
 *
 * - `values`：client-visible 各 key 的当前视图值；
 * - `meta[key]`：`{ seq, stateVersion, registered, error }`。`error: true` 表示该 unit 的
 *   transition 在 `seq` 之后抛过，状态停在那段被接受的前缀上；rc.1 起**不再向上抛**；
 * - `error`：第一个停摆的 client-visible key 抛出的值（没有停摆就没有该字段）。
 *
 * 本模块把这三样归一成 gates 认识的逐行状态：普通行 `{ val }`，停摆行再带
 * `{ stopped: true, seq }`。不做任何猜测：服务缺席 / 方法缺失 / 抛错一律返回 `undefined`
 * （gates 记 `skipped` —— 「无从判定」而不是「注意」）。
 */

/** `ProjectionSnapshot.meta[key]` 的镜像（只取本插件关心的两位）。 */
export interface ProjectionSnapshotMeta {
  /** 该 key 最后一次折叠到的事件 seq；停摆时是它接受的前缀末尾。 */
  seq?: number
  /** 该 key 的 transition 是否在 `seq` 之后抛过（停摆）。 */
  error?: boolean
}

/** `ProjectionSnapshot` 的结构化镜像（宿主类型不 value-import）。 */
export interface ProjectionSnapshotFace {
  values?: Record<string, unknown>
  meta?: Record<string, ProjectionSnapshotMeta>
  error?: unknown
}

/** 宿主上下文最小镜像（本插件零 value-import 官方包，一切经 `ctx.get`）。 */
export interface ProjectionStateCtx {
  get?(name: string): unknown
}

/**
 * 快照 → 逐行状态。
 * @param snapshot - `getProjections(session)` 的返回值（可为 undefined）。
 * @returns 逐行状态；没有任何可判定行时为 `undefined`。
 */
export function projectionRowsFromSnapshot(
  snapshot: ProjectionSnapshotFace | undefined,
): Record<string, unknown> | undefined {
  if (snapshot === undefined || snapshot === null) return undefined
  const rows: Record<string, unknown> = {}
  const meta = snapshot.meta ?? {}
  for (const [key, value] of Object.entries(snapshot.values ?? {})) {
    const row = meta[key]
    rows[key] = row?.error === true ? { val: value, seq: row.seq, stopped: true } : { val: value }
  }
  // host-only 的停摆只在 meta 里露面：没有值也要把「这个 key 停了」交上去，
  // 否则一个 host-only unit 停摆会在报告里彻底消失。
  for (const [key, row] of Object.entries(meta)) {
    if (rows[key] !== undefined || row?.error !== true) continue
    rows[key] = { seq: row.seq, stopped: true }
  }
  return Object.keys(rows).length === 0 ? undefined : rows
}

/**
 * 取一条**活会话**的热态逐行状态。
 * @param ctx - 宿主上下文镜像（`get(name)`）。
 * @param sessionId - 会话 id（日志 id，不是 header 的 instance id）。
 * @param log - 诊断日志（缺省静默）。
 * @returns 逐行状态；宿主没暴露 / 会话不在热态 / 调用抛错时 `undefined`。
 */
export function projectionStateForSession(
  ctx: ProjectionStateCtx,
  sessionId: string,
  log: (message: string) => void = () => {},
): Record<string, unknown> | undefined {
  try {
    const get = ctx.get
    if (typeof get !== 'function') return undefined
    const sessions = get.call(ctx, 'sessions') as { get?: (id: string) => unknown } | undefined
    const projections = get.call(ctx, 'sessionProjections') as
      | { getProjections?: (session: unknown) => ProjectionSnapshotFace }
      | undefined
    if (sessions?.get === undefined || projections?.getProjections === undefined) return undefined
    const session = sessions.get(sessionId)
    if (session === undefined || session === null) return undefined
    const snapshot = projections.getProjections.call(projections, session)
    if (snapshot?.error !== undefined) {
      const detail = snapshot.error instanceof Error ? snapshot.error.message : String(snapshot.error)
      log(`projection transition stopped for ${sessionId}: ${detail}`)
    }
    return projectionRowsFromSnapshot(snapshot)
  } catch (err) {
    log(`projection state unavailable for ${sessionId}: ${String(err instanceof Error ? err.message : err)}`)
    return undefined
  }
}
