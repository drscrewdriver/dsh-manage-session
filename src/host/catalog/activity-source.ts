/**
 * 零 I/O「最后活跃」解析（Tier 0 / Tier 1 / Tier 2）。
 *
 * 口径与宿主官方 `list_session.updated_at` 同源：`lastPromptAt` = 最近一条**人类**
 * `user/message` 的事件时间（宿主投影 `sessionListMetadata`，见
 * `session-query/src/list-metadata.ts`）。本模块只读元数据、**不读整份日志**（首屏零 I/O 底线）。
 *
 * | 档 | 来源 | 成本 |
 * |---|---|---|
 * | live | `sessions.get(id)` + `sessionQuery.getListMetadata(session)` | 0 I/O |
 * | cache | `sessionProjections.getProjectionsFromCache(header,['sessionListMetadata'])` | 0 I/O |
 * | file | `storages/session_projcache/sessions/<候选名>.json` | 1 次读 |
 *
 * 三个宿主服务在兼容区间内全部**可选**：任一缺席/抛错/缺字段都只降级该档，不抛错。
 * 只接受**有限正数**；0/null/NaN/字符串一律当未知（undefined）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { dirNameCandidates, projCacheRootFor } from '../history/purge.ts'
import type { CatalogCtxFace } from './title-source.ts'

/** 一条待解析的会话（header 原样透传给 `getProjectionsFromCache`，identity 校验靠它）。 */
export interface ActivityRecord {
  id: string
  /** 宿主 `sessionQuery.listSessions()` 给出的权威 header（不得自造）。 */
  header: { readonly id: string }
}

/** `sessionQuery` 服务面（结构化镜像）：只镜像本模块要用的元数据读。 */
interface SessionQueryFace {
  getListMetadata?(session: unknown): { lastPromptAt?: number | null } | undefined
}

/**
 * `sessionProjections` 服务面（结构化镜像）。
 *
 * 元数据**不传** `acceptLowerFormatVersion`：该开关只点名 title 这个跨格式不变的 key
 * （见 title-source.ts），其余投影拒绝旧格式；旧格式缺元数据 → 回落 createdAt。
 */
interface ProjectionsFace {
  getProjectionsFromCache?(
    header: unknown,
    keys?: readonly string[],
    options?: { readonly acceptLowerFormatVersion?: boolean },
  ): { values?: Record<string, unknown> } | undefined
}

/** `sessions` 服务面（结构化镜像）。 */
interface SessionsFace {
  get(id: string): unknown
}

/** 取一个可选服务：`get` 本身抛错也当缺席（老宿主可能没有该服务面）。 */
function optionalService<T>(ctx: CatalogCtxFace, name: string): T | undefined {
  try {
    const service = ctx.get(name) as T | undefined
    return service ?? undefined
  } catch {
    return undefined
  }
}

/** 只接受有限正数；0/null/NaN/字符串/负数一律当未知。 */
function positiveFinite(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return value
}

/** Tier 0：活跃会话的实时元数据（`getListMetadata` 是宿主 SessionQueryEngine 公开方法）。 */
function livePromptAt(
  record: ActivityRecord,
  sessions: SessionsFace | undefined,
  sessionQuery: SessionQueryFace | undefined,
): number | undefined {
  if (sessions === undefined || sessionQuery?.getListMetadata === undefined) return undefined
  try {
    const session = sessions.get(record.id)
    if (session === undefined || session === null) return undefined
    return positiveFinite(sessionQuery.getListMetadata(session)?.lastPromptAt)
  } catch {
    return undefined
  }
}

/** Tier 1：冷会话的持久化 checkpoint（零 I/O；不传 acceptLowerFormatVersion）。 */
function cachedPromptAt(record: ActivityRecord, projections: ProjectionsFace | undefined): number | undefined {
  const read = projections?.getProjectionsFromCache
  if (read === undefined) return undefined
  try {
    const result = read.call(projections, record.header, ['sessionListMetadata'])
    const meta = result?.values?.['sessionListMetadata'] as { lastPromptAt?: unknown } | undefined
    return positiveFinite(meta?.lastPromptAt)
  } catch {
    return undefined
  }
}

/**
 * Tier 1 回退：直接读逐条投影缓存文件（服务缺席的老线 / 装配序未到时）。
 *
 * 缓存文件名可能带 `session-` 前缀也可能不带 —— 两个候选都试（`dirNameCandidates`）。
 * 只试白名单候选名，不接受任意路径。坏 JSON / 缺字段只降级该条，不抛。
 */
function lastPromptAtFromCacheFile(sessionId: string, dshHome: string): number | undefined {
  if (dshHome === '') return undefined
  const root = projCacheRootFor(dshHome)
  for (const name of dirNameCandidates(sessionId)) {
    const path = join(root, `${name}.json`)
    try {
      if (!existsSync(path)) continue
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
        record?: { rows?: { sessionListMetadata?: { val?: { lastPromptAt?: unknown } } } }
      }
      const value = positiveFinite(parsed.record?.rows?.sessionListMetadata?.val?.lastPromptAt)
      if (value !== undefined) return value
    } catch {
      // 单条缓存坏掉只降级该条（不牵连整表，也不抛）。
    }
  }
  return undefined
}

/**
 * 解析一条会话的「最后活跃」时刻（Tier 0 → Tier 1 → 文件回退）。
 *
 * 逐档 try/catch：任何单档异常只把该档降级，绝不抛错、不炸整表。
 * @param ctx - 宿主上下文镜像（`get(name)`）。
 * @param sessionQuery - 宿主 `sessionQuery` 服务（可能缺席）。
 * @param record - 待解析会话（header 必须来自 `listSessions()`）。
 * @param dshHome - DSH 主目录（文件回退定位用；空串 = 跳过文件档）。
 * @returns 最近一条人类 user/message 的事件时间（有限正数）；未知时 undefined。
 */
export function resolveLastPromptAt(
  ctx: CatalogCtxFace,
  sessionQuery: SessionQueryFace | undefined,
  record: ActivityRecord,
  dshHome: string,
): number | undefined {
  const live = livePromptAt(record, optionalService<SessionsFace>(ctx, 'sessions'), sessionQuery)
  if (live !== undefined) return live
  const cached = cachedPromptAt(record, optionalService<ProjectionsFace>(ctx, 'sessionProjections'))
  if (cached !== undefined) return cached
  return lastPromptAtFromCacheFile(record.id, dshHome)
}
