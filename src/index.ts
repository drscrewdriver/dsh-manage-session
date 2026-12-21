/**
 * dsh-manage-session 主机半身（会话管理器）：一条 fenced HTTP 路由 ——
 *
 * - `/manage-session/api`：管理 + 体检，方法名一律 `session-*`。
 *
 * 两个子域开关（feature gate，关掉不注册对应方法，调用返回显式 disabled 错误，
 * 不留空壳）：
 * - `historyFiles`（会话历史文件 / 归档）：`session-history-*`；
 * - `healthCheck`（健康检查 / 体检）：`session-health-*`。
 * 另有插件总开关 `enabled`：关闭后不注册任何路由。
 *
 * **本包不再带搜索/索引**（已拆回 dsh-search-index，DRS 依赖也随之回去）：
 * 管理台的语料改由 `session-catalog` 方法从宿主 `sessionQuery` + 官方归档集合
 * 现场拼装（活跃/归档同表），不维护任何自有索引、不依赖 DRS。
 *
 * 只读诊断 + 可逆处置；不改会话日志、不改历史数据、不静默丢弃字段。
 */
import type { Context } from 'cordis'
import { registerSessionsCommand } from './tui-command.ts'
import z from '@deepseek-ai/schemastery'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_CONFIG,
  STEWARD_API_PREFIX,
  STEWARD_PLUGIN_VERSION,
  STEWARD_SETTINGS_NAMESPACE,
  type StewardConfig,
} from './config.ts'
import {
  SESSION_DELETION_PROVIDER_SERVICE,
  createSessionDeletionProvider,
  type SessionDeletionProviderDeps,
} from './host/deletion/provider.ts'
import {
  SESSION_DELETION_PROVIDERS_SERVICE,
  attachSessionDeletionProvider,
  type ProviderRegistryHost,
} from './host/deletion/registry.ts'
import { archiveHistory, listHistory, pruneHistory, storagePathsFor } from './host/history/archive.ts'
import { listFavorites, setFavoriteState } from './host/history/favorites.ts'
import type { StewardRegistryFace } from './host/history/archive-source.ts'
import { readArchiveSet } from './host/history/archive-source.ts'
import { locateSessionUsage, purgeHistory } from './host/history/purge.ts'
import {
  appendTombstoneRecords,
  defaultTombstoneDir,
  dropTombstones,
  latestTombstones,
  tombstonePathFor,
  type RetiredTombstone,
} from './host/history/tombstones.ts'
import {
  bridgeOverlay,
  installLegacySettingsBridge,
  settingsDescribe,
  settingsMutate,
  type BridgeState,
} from './host/settings-bridge.ts'
import { buildProjectionOwnerIndex, createAttributor, defaultProfileNodeModules } from './host/health/attribution.ts'
import { HealthCache } from './host/health/cache.ts'
import { buildSessionReport, type SessionHealthReport } from './host/health/gates.ts'
import { projectionStateForSession, type ProjectionStateCtx } from './host/health/projection-state.ts'
import { decodeSessionLogFile } from './host/health/decode.ts'
import { assessRepair, prescribe, quarantineProjectionCache } from './host/health/repair.ts'
import { countCorpus, findSession, findSessionLog, scanSessions } from './host/health/scan.ts'
import { gateSourceKind, migrateSessionSourceKind, readSourceKindFacts } from './host/health/source-kind.ts'
import { gateCompactionSpan, readCompactionSpanFacts, repairCompactionSpan } from './host/health/compaction-span.ts'
import { TitleMemo, resolveTitlesFromProjections, type CatalogCtxFace, type CatalogTitleRecord } from './host/catalog/title-source.ts'
import { resolveLastPromptAt } from './host/catalog/activity-source.ts'
import { streamCatalogTitles, type CatalogTitleEvent } from './host/catalog/stream.ts'
import {
  appendMoveLedger,
  locateSessionLog,
  moveSessionLog,
  readLogText,
  readMoveLedger,
  readWorkspaceRows,
  rollbackMoveLog,
  type LocatedLog,
  type MoveOutcome,
} from './host/workspace/move.ts'
import { transferAccounting, type AccountingRegistryFace, type AccountingResult } from './host/workspace/accounting.ts'

export { DEFAULT_CONFIG, STEWARD_API_PREFIX, STEWARD_SETTINGS_NAMESPACE } from './config.ts'
export type { StewardConfig } from './config.ts'
export { readArchiveSet, pruneArchiveFile, archiveArchiveFile, editWorkspaceDocument } from './host/history/archive-source.ts'
export { listHistory, pruneHistory, archiveHistory } from './host/history/archive.ts'
export { purgeHistory, locateSessionUsage, indexSessionDirs, isSafeChild, dirSize, sessionsRootFor, projCacheRootFor, isSourceMigrateBackupName, backupFilesIn } from './host/history/purge.ts'
export { buildSessionReport, gateColdRead, gateGeneration, gateLogIntegrity, gateLosslessJson, gateProjectionCache, readProjectionCache, readTailFacts } from './host/health/gates.ts'
export { gateSourceKind, migrateSessionSourceKind, migrateLegacySource, readSourceKindFacts, SOURCE_MIGRATE_BACKUP_SUFFIX, V4_HOST_MIN } from './host/health/source-kind.ts'
export { gateCompactionSpan, readCompactionSpanFacts, repairCompactionSpan, COMPACTION_SPAN_BACKUP_SUFFIX } from './host/health/compaction-span.ts'
export { firstLosslessViolation, isLossless } from './host/health/lossless.ts'
export { decodeSessionLogBytes, decodeSessionLogFile, scanZstdFrames } from './host/health/decode.ts'
export {
  classifyGenerationFilename,
  generationLogFilename,
  isMigrationStagingFilename,
  latestArtifactMtime,
  parseGenerationLogFilename,
  readSessionGenerations,
  sessionPriority,
} from './host/health/generation.ts'
export type {
  GenerationArtifact,
  LogArtifact,
  LogCompression,
  SessionGenerations,
  SessionPriority,
} from './host/health/generation.ts'
export { buildProjectionOwnerIndex, createAttributor } from './host/health/attribution.ts'
export { prescribe, quarantineProjectionCache } from './host/health/repair.ts'
export { countCorpus, discoverSessions, findSession, findSessionLog, scanSessions } from './host/health/scan.ts'
export type { DiscoveredSession } from './host/health/scan.ts'
export { HealthCache } from './host/health/cache.ts'
export type { HealthCacheEntry } from './host/health/cache.ts'
export { assessRepair } from './host/health/repair.ts'
export type { RepairAssessment, RepairVerdict } from './host/health/repair.ts'

/** 本插件声明的宿主服务（与 toggle 相同的注入面）。0.2.1-a.2 起 webRuntime 更名 webStartup，读取面走双名回退链。 */
export const inject = ['webServer', 'webStartup']

/** webServer 服务面（结构化镜像，零 value import）。 */
interface StewardWebServer {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }): () => void
}

/** web runtime 服务面：绑定派生的可信 authority。 */
interface StewardWebRuntime {
  trustedHosts: readonly string[]
}

/** Live reference the 0.1.7 loader hands `apply` for `.volatile()` config fields. */
interface VolatileRef<T> {
  get(): T
}

/** Resolve one possibly-volatile field: a live ref on 0.1.7+, a plain value otherwise. */
function readVolatileValue<T>(value: T | VolatileRef<T> | undefined): T | undefined {
  if (value !== null && typeof value === 'object' && typeof (value as VolatileRef<T>).get === 'function') {
    return (value as VolatileRef<T>).get()
  }
  return value as T | undefined
}

/**
 * `.volatile()` 探针回退（preset-manager 的 volatile breakpoint 同款）：宿主
 * schemastery 只在 0.1.7+ 线提供 `.volatile()`，老线上该方法是 undefined ——
 * 在模块加载期链式调用直接 TypeError，插件整包起不来。这里探测到才链，探测
 * 不到就返回普通字段（老线的配置只来自组合入口，无设置表单，行为正确）。
 */
function withVolatile<T extends { volatile?: unknown }>(field: T): T {
  // **schema 是 callable，不是普通对象**：schemastery 3.x 的 Schema 实例
  // `typeof` 为 'function'。早期这里写成 `typeof field === 'object'`，探测恒假，
  // .volatile() 一次都没调用过 ⇒ 宿主 volatileForm() 返回 undefined ⇒ describe()
  // 整条跳过本 entry（连 ns 都不出现）⇒ 设置表单一律不可写、写请求被
  // "No configurable plugin entry" 拒绝。放行 function 才是真的探测。
  if (field !== null && (typeof field === 'object' || typeof field === 'function') && typeof field.volatile === 'function') {
    return (field as { volatile: () => T }).volatile()
  }
  return field
}

/** 运行时配置 schema（与 src/config.ts 的形状保持一致）。0.1.7+：volatile 字段即设置表单。 */
export const Config = z.object({
  enabled: withVolatile(z.boolean().default(true)),
  historyFiles: withVolatile(z.boolean().default(true)),
  healthCheck: withVolatile(z.boolean().default(true)),
  directDelete: withVolatile(z.boolean().default(false)),
  // 每行几个会话（1–6）。窄屏降档由客户端 resolveColumns 裁决，schema 只收范围。
  columns: withVolatile(z.number().default(3)),
})

/** 单次请求体的上限（防御无界读取）。 */
const MAX_BODY_BYTES = 16 << 20

/** 归一化 Host authority，无法解析时为 undefined。 */
function parseAuthority(authority: string): URL | undefined {
  try {
    return new URL(`http://${authority}`)
  } catch {
    return undefined
  }
}

/** 主机名是否本机回环。 */
function isLoopbackHostname(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '[::1]') return true
  const parts = hostname.split('.')
  return parts.length === 4
    && parts[0] === '127'
    && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

/** Host 是否命中 trustedHosts（精确或省略端口）。 */
function isTrustedAuthority(hostUrl: URL, trustedHosts: readonly string[]): boolean {
  return trustedHosts.some((entry) => {
    const entryUrl = parseAuthority(entry)
    if (entryUrl === undefined) return false
    const canonical = entryUrl.port === '' ? entryUrl.hostname : entryUrl.host
    return canonical === hostUrl.host
  })
}

/** 浏览器可信围栏（与 /api 网关行为一致）：DNS 重绑定/跨站防御，不是鉴权。 */
function isTrustedApiRequest(req: IncomingMessage, trustedHosts: readonly string[]): boolean {
  const host = req.headers.host
  if (host === undefined) return false
  const hostUrl = parseAuthority(host)
  if (hostUrl === undefined) return false
  if (!isLoopbackHostname(hostUrl.hostname) && !isTrustedAuthority(hostUrl, trustedHosts)) return false
  const fetchSite = req.headers['sec-fetch-site']
  if (typeof fetchSite === 'string' && fetchSite === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === hostUrl.host
  } catch {
    return false
  }
}

/** 读原始请求体（有界）。 */
async function readRawBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    total += buffer.length
    if (total > MAX_BODY_BYTES) throw new Error('request body too large')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** 读 JSON 请求体（空体视为 {}）。 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const text = await readRawBody(req)
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error('request body is not JSON')
  }
}

/** 写 JSON 响应。 */
function writeJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(text)
}

/** 写原始文本响应。 */
function writeRaw(res: ServerResponse, status: number, contentType: string, body: string): void {
  res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-cache' })
  res.end(body)
}

/** 会话 id 形状校验（拒绝任意字符串进入路径拼接）。 */
function asSessionId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > 200) return undefined
  if (!/^[A-Za-z0-9._:-]+$/.test(trimmed)) return undefined
  return trimmed
}

/** 单会话体检的最大扫描上限。 */
const MAX_SCAN_LIMIT = 200

/** 运行时依赖。 */
export interface StewardRuntime {
  config: () => Required<StewardConfig>
  dshHome: string
  /**
   * 宿主上下文镜像（`get(name)`）：标题的三级解析要按需取 `sessions` /
   * `sessionProjections` / `sessionProjectionCache` 三个**可选**服务。
   *
   * 可选：缺席（单测/老装配）等价于「三个服务全缺」——全部降级为 `pending`，
   * 不抛错也不 500。
   */
  ctx?: CatalogCtxFace
  /**
   * 宿主 `workspaceRegistry` 面。
   *
   * 除归档集合外还要读**工区记账**（`list`/索引/attach/detach）——移动会话后必须
   * 让宿主内存与 `workspace.json` 一起更新，否则目标工区按 cwd 校验把它过滤掉
   * （issue #7）。记账面全部可选：缺席即降级为改文件 + 重启生效。
   */
  registry: () => (StewardRegistryFace & AccountingRegistryFace) | undefined
  projectionStateFor: (sessionId: string) => Record<string, unknown> | undefined
  attribute: (projection: string) => { projection?: string; package?: string; field?: string } | undefined
  log: (message: string) => void
  /**
   * 管理台语料来源（宿主 `sessionQuery`；**惰性取**：服务可能晚于本插件装配，
   * apply 时一次性取值会让晚挂载的宿主永远拿不到）。可选：缺席时 `session-catalog`
   * 显式报错。
   */
  sessionQuery?: () => SwitchSessionQuery | undefined
  /** 标题 memo（5 min TTL；可选，缺省表示不缓存）。`apply()` 总是提供实例。 */
  titles?: TitleMemo
  /**
   * 持久墓碑（id → 最新记录）：`deleted` 隐藏、`pending-cleanup` 露出待清理。
   * 进程内删掉的会话靠它跨重启不复发；没删干净的不会被它藏起来。
   */
  tombstones?: Map<string, RetiredTombstone>
  /** 墓碑台账路径（空串/缺省 = 不落盘，单测用）。 */
  tombstoneFile?: string
  /**
   * 体检结果缓存（进程内，随 fiber 存活）。
   *
   * 可选：缺省表示本次装配不启用缓存（只影响「关面板重开」是否零延迟，
   * 不影响任何判定结果）。`apply()` 总是提供实例。
   */
  cache?: HealthCache
  /**
   * Legacy 设置桥（≤0.1.5；可选）：老宿主 settings 服务的 register/get/update
   * 租约。缺省（单测/modern 宿主）= describe 回空投影、mutate 显式拒绝。
   */
  settingsBridge?: BridgeState
}

/**
 * 支持的路由方法（按子域分组；用于对外声明与测试断言）。
 *
 * `session-history-prune` 与 `session-history-purge` 是**两件事**，不可合并：
 * prune = 取消归档状态（可逆，会话回到侧边栏）；purge = 清理归档文件（不可逆，真删实体）。
 */
export const HISTORY_METHODS = [
  'session-history-list',
  'session-history-archive',
  'session-history-prune',
  'session-history-purge',
  'session-history-favorites-list',
  'session-history-favorite-set',
  'session-tombstones',
  'session-tombstone-forget',
] as const
/**
 * 行内动作方法（不经 history/health 子域开关管：它们是面板基本操作，
 * 关掉历史文件子域后仍必须能改名/删除）。
 *
 * `session-rename` 为什么必须有：客户端旧路径 `sessions.using(id).binding.session.rename()`
 * 要**打开会话历史**才拿得到 binding（重且脆），而且成功后宿主 catalog 的标题 memo
 * （5 min TTL，见 host/catalog/title-source.ts）不失效 —— 面板任何重取都会把改名
 * 覆盖回旧标题，用户看到的就是「改完又变回去」。这里直连宿主 durable 通道
 * `sessionController.session.rename()`，并在成功后主动失效 memo。
 */
export const ROW_ACTION_METHODS = ['session-rename', 'session-workspaces-list', 'session-move-workspace', 'session-move-batch', 'session-move-ledger-list'] as const
export const HEALTH_METHODS = [
  'session-health-status',
  'session-health-scan',
  'session-health-session',
  'session-health-repair',
  'session-health-source-migrate',
  'session-health-compaction-repair',
  'session-health-compaction-repair-batch',
] as const

/** 依据开关判定某方法是否启用。 */
export function methodEnabled(method: string, config: Required<StewardConfig>): boolean {
  if (method === 'session-catalog' || method === 'session-catalog-stream') return config.enabled !== false
  // 行内动作只受总开关约束：关掉历史/体检子域不该让面板失去改名能力。
  if ((ROW_ACTION_METHODS as readonly string[]).includes(method)) return config.enabled !== false
  if ((HISTORY_METHODS as readonly string[]).includes(method)) return config.historyFiles !== false
  if ((HEALTH_METHODS as readonly string[]).includes(method)) return config.healthCheck !== false
  return false
}

/** ------------------------------------------------------------------ 会话语料结构镜像 */

/**
 * One session header shape the query service returns (structural subset).
 */
interface SwitchSessionHeader {
  id: string
  version: number
  createdAt: number
  cwd?: string
  parentSession?: string
  seedLength?: number
  delegationDepth?: number
  agentPreset?: string
}

/** One logical-session record (structural subset). */
interface SwitchSessionRecord {
  header: SwitchSessionHeader
  live: boolean
  persisted: boolean
}

/**
 * The session-query service face used by the manage console catalog.
 *
 * 只要 `listSessions()` 的 header：标题**不再**走 `readTitleSnapshots`（它的契约是
 * 「解压整份日志再 fold」，就是首屏卡 12 s 的病根），改由三级零 I/O 解析 +
 * 首帧分帧读补齐（见 `host/catalog/`）。
 */
interface SwitchSessionQuery {
  listSessions(signal?: AbortSignal): Promise<readonly SwitchSessionRecord[]>
  /** 宿主 SessionQueryEngine 公开方法（结构镜像）；老宿主可能缺席。 */
  getListMetadata?(session: unknown): { lastPromptAt?: number | null } | undefined
}

/**
 * The workspace registry face the search side reads (structural mirror): the
 * official archive set. Read lazily — the registry may mount after plugins.
 */
interface SwitchWorkspaceRegistry {
  readonly archivedSessionIds: readonly string[]
}

/** 一行管理台语料（`titleSource` 为新增字段；旧客户端忽略即可）。 */
export interface CatalogItem {
  sessionId: string
  title: string
  cwd: string
  updatedAt: number
  /** 会话创建时刻 epoch ms（= header.createdAt；旧宿主缺省 0）。 */
  createdAt: number
  /** max(createdAt, lastPromptAt)；未知时 = createdAt。 */
  lastActiveAt: number
  archived: boolean
  /**
   * 标题来源：`live`（活跃会话实时投影）/ `cache`（checkpoint 快照）/
   * `pending`（待分帧流补齐）/ `none`（已定论无标题，如 `im:*` 虚拟会话）。
   */
  titleSource: 'live' | 'cache' | 'pending' | 'none'
}

/** catalog 内部结果：对外条数 + 待分帧读取的会话。 */
interface CatalogBuild {
  items: CatalogItem[]
  pending: CatalogTitleRecord[]
}

/** 三服务全缺时的空上下文（`ctx` 缺席与「服务全缺席」同义）。 */
const NO_SERVICE_CTX: CatalogCtxFace = { get: () => undefined }

/**
 * session-catalog: 管理台语料（活跃 + 归档同表，无自有索引、无 DRS）。
 *
 * **秒回**：标题走「memo → live 投影 → checkpoint 快照 → 缓存文件」四级，全是
 * 零 I/O 或单文件读；三级都没命中的进 `pending`，由 `session-catalog-stream`
 * 分帧补齐。这里绝不调用 `readTitleSnapshots`（那是整份日志的代价）。
 */
/**
 * 是否被墓碑隐藏（并执行**冷复用探针**）。
 *
 * - 墓碑 `deleted` 且身份一致 → 隐藏（进程内/重启后都挡宿主回魂）；
 * - 墓碑 `pending-cleanup` → **不隐藏**：文件没删干净，必须露出来让用户看到并清理；
 * - 同 id 但 createdAt/cwd 不同 → 判定为“同 id 新会话”，撤销墓碑（落盘）并放行；
 * - 老格式墓碑（没有身份字段）无法探测 → 保守隐藏。
 */
function hiddenByTombstone(
  runtime: StewardRuntime,
  header: { id: string; createdAt?: number; cwd?: string },
  identityKnown: boolean = header.createdAt !== undefined || header.cwd !== undefined,
): boolean {
  const tomb = runtime.tombstones?.get(header.id)
  if (tomb === undefined) return false
  if (tomb.state === 'pending-cleanup') return false
  // 只有“记账里的残留 id、盘上无 header”的情形：没有身份可探测 → 既然墓碑说删干净了，就隐藏。
  if (!identityKnown) return true
  if (tomb.createdAt === undefined && tomb.cwd === undefined) return true
  if (tomb.createdAt === header.createdAt && tomb.cwd === header.cwd) return true
  runtime.tombstones?.delete(header.id)
  const file = runtime.tombstoneFile
  if (file !== undefined && file !== '') dropTombstones(file, [header.id])
  return false
}

async function buildCatalog(runtime: StewardRuntime): Promise<{ ok: true; built: CatalogBuild } | { ok: false; error: string }> {
  const sessionQuery = runtime.sessionQuery?.()
  if (sessionQuery === undefined) return { ok: false, error: 'sessionQuery 服务不可用，无法列出会话' }
  // 归档集合与管理台写路同源（存储文件优先、registry 兜底）——否则清理后列表不跟。
  const archivedIds = new Set(readArchiveSet(runtime.registry(), storagePathsFor(runtime.dshHome)).ids)
  try {
    const records = await sessionQuery.listSessions()
    const memo = runtime.titles
    const visibleRecords = records.filter(record => !hiddenByTombstone(runtime, record.header))
    const catalogRecords: CatalogTitleRecord[] = visibleRecords.map(record => ({ id: record.header.id, header: record.header }))
    // memo 先行短路：命中即零 I/O，也不再进三级解析（批量操作后已被主动失效）。
    const settled = new Map<string, { title: string; source: 'live' | 'cache' | 'pending' | 'none' }>()
    const unresolved: CatalogTitleRecord[] = []
    for (const record of catalogRecords) {
      const hit = memo?.get(record.id)
      if (hit === undefined) unresolved.push(record)
      else settled.set(record.id, { title: hit.title, source: hit.source === 'prefix' ? 'cache' : hit.source })
    }
    const resolved = resolveTitlesFromProjections(runtime.ctx ?? NO_SERVICE_CTX, unresolved, runtime.dshHome)
    for (const [sessionId, entry] of resolved.titles) {
      settled.set(sessionId, entry)
      memo?.set(sessionId, entry.title, entry.source)
    }
    const seen = new Set<string>()
    const items: CatalogItem[] = visibleRecords.map((record) => {
      const sessionId = record.header.id
      seen.add(sessionId)
      const known = settled.get(sessionId)
      const createdAt = record.header.createdAt ?? 0
      const promptAt = resolveLastPromptAt(runtime.ctx ?? NO_SERVICE_CTX, sessionQuery, { id: sessionId, header: record.header }, runtime.dshHome)
      return {
        sessionId,
        title: known?.title ?? '',
        cwd: record.header.cwd ?? '',
        updatedAt: record.header.createdAt,
        createdAt,
        lastActiveAt: Math.max(createdAt, promptAt ?? 0),
        archived: archivedIds.has(sessionId),
        titleSource: known?.source ?? 'pending',
      }
    })
    // 归档集合里未被 sessionQuery 语料覆盖的 id（老线/离线条目）也列出来，
    // 否则「归档域筛选」会漏掉真实存在于归档数组里的会话。
    for (const sessionId of archivedIds) {
      if (seen.has(sessionId)) continue
      // 记账里的残留 id 同样受墓碑约束（老格式墓碑没有身份，保守隐藏）。
      if (hiddenByTombstone(runtime, { id: sessionId })) continue
      items.push({ sessionId, title: '', cwd: '', updatedAt: 0, createdAt: 0, lastActiveAt: 0, archived: true, titleSource: 'none' })
    }
    const pending = resolved.pending
    return { ok: true, built: { items, pending: [...pending] } }
  } catch (err) {
    return { ok: false, error: String(err instanceof Error ? err.message : err) }
  }
}

/** session-catalog 的对外形状（向后兼容：只加字段）。 */
async function listSessions(
  runtime: StewardRuntime,
): Promise<{ ok: boolean; items?: unknown[]; pending?: number; error?: string }> {
  const outcome = await buildCatalog(runtime)
  if (!outcome.ok) return { ok: false, error: outcome.error }
  return { ok: true, items: outcome.built.items, pending: outcome.built.pending.length }
}

/** SSE 心跳间隔（防中间层把空闲连接掐掉）。 */
const SSE_HEARTBEAT_MS = 10_000

/**
 * `session-catalog-stream`：逐条推标题（`POST` + `text/event-stream`）。
 *
 * 为什么不用 `EventSource`：fenced 路由只收 `POST`，而 `EventSource` 只能 GET、
 * 不能带自定义头。客户端因此用 `fetch` + `ReadableStream` 自解析（解析函数抽成
 * 纯函数，便于 node 单测）。
 *
 * 中止三处任一触发都要停读：`req`/`res` 的 `close`（面板关闭 / 连接断开）与
 * 写失败（客户端已经走了）。
 *
 * 导出以便单测直接起一个真 HTTP 服务验证帧序列（不需要装配整个宿主）。
 */
export async function serveCatalogStream(
  req: IncomingMessage,
  res: ServerResponse,
  payload: unknown,
  runtime: StewardRuntime,
): Promise<void> {
  if (!methodEnabled('session-catalog-stream', runtime.config())) {
    writeJson(res, 200, { ok: false, error: '子域已关闭（enabled=false）：session-catalog-stream 未注册' })
    return
  }
  const built = await buildCatalog(runtime)
  if (!built.ok) {
    writeJson(res, 200, { ok: false, error: built.error })
    return
  }
  // 缺省 = 本次首屏的全部 pending；显式给 sessionIds 时只读这些（事件形状不变）。
  const requested = validSessionIds((payload as { sessionIds?: unknown } | null)?.sessionIds)
  const records: CatalogTitleRecord[] = requested === undefined
    ? [...built.built.pending]
    : requested.map(id => ({ id, header: { id } }))

  const controller = new AbortController()
  const abort = (): void => { controller.abort() }
  // 连接真的断了才中止：`socket` 已销毁且响应未结束。Node 22 实测「请求体读完」
  // 不发 `req` 的 `close`，但有些宿主包装会在请求完成时补发一次 —— 不加上这道
  // 闸门，那条补发的 `close` 会把刚开始的流打成 abort。
  const onRequestClose = (): void => {
    if (req.destroyed && !res.writableEnded) controller.abort()
  }
  req.on('close', onRequestClose)
  res.on('close', abort)
  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n')
    } catch { /* 连接已断：close 会兜底 */ }
  }, SSE_HEARTBEAT_MS)
  heartbeat.unref?.()

  let resolved = 0
  let pending = 0
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    // 中间层（代理/端口转发）不许缓冲：否则逐条推送会被攒成一团。
    'x-accel-buffering': 'no',
  })
  res.flushHeaders?.()
  try {
    await streamCatalogTitles(records, {
      dshHome: runtime.dshHome,
      signal: controller.signal,
      onTitle: (event: CatalogTitleEvent) => {
        // timeout 不是结论（只是预算到了），不得进 memo。
        if (event.source !== 'timeout') runtime.titles?.set(event.sessionId, event.title, event.source)
        if (event.title === undefined || event.title === '') pending += 1
        else resolved += 1
        try {
          res.write(`data: ${JSON.stringify(event)}\n\n`)
        } catch {
          abort()
        }
      },
      log: runtime.log,
    })
    try {
      res.write(`event: done\ndata: ${JSON.stringify({ resolved, pending })}\n\n`)
    } catch { /* 客户端已断：done 帧没人收 */ }
  } catch (err) {
    // 流已开后改不了状态码：记日志并结束，不把异常升给路由层。
    runtime.log(`session-catalog-stream failed: ${String(err instanceof Error ? err.message : err)}`)
  } finally {
    clearInterval(heartbeat)
    controller.abort()
    req.off('close', onRequestClose)
    res.off('close', abort)
    try {
      res.end()
    } catch { /* 已结束 */ }
  }
}

interface MemoryRegistryFace {
  archiveSession?(sessionId: string, options?: { stopActivity?: boolean }): Promise<void>
  unarchiveSession?(sessionId: string): Promise<void>
  readonly archivedSessionIds?: readonly string[]
}

/** 宿主“活跃拒绝”错误名（`WorkspaceActiveSessionError`）。 */
function isActiveRejection(err: unknown): boolean {
  const name = err instanceof Error ? err.name : ''
  const message = err instanceof Error ? err.message : String(err)
  return /active/i.test(name) || /is active|active session/i.test(message)
}

/**
 * 归档一个会话：活跃会话（开着的 tab / 正在跑回合）会被宿主拒绝，
 * 此时按宿主自己的语义「先停活动再归档」重试一次。
 *
 * 不重试就只剩一条 failure：用户看到的是「点了归档没反应」，而这些会话
 * 在下一步也删不掉（活跃会话进不了删除）。
 */
async function archiveWithActivity(registry: MemoryRegistryFace, sessionId: string): Promise<void> {
  try {
    await registry.archiveSession!.call(registry, sessionId)
  } catch (err) {
    if (!isActiveRejection(err)) throw err
    await registry.archiveSession!.call(registry, sessionId, { stopActivity: true })
  }
}

/** 逐 id 串行调用官方内存方法;失败按会话隔离收集（AM 批量语义）。 */
async function runMemoryArchiveOps(
  registry: MemoryRegistryFace,
  ids: readonly string[],
  op: 'archive' | 'unarchive',
): Promise<{ succeeded: string[]; failures: { sessionId: string; reason: string }[] }> {
  const succeeded: string[] = []
  const failures: { sessionId: string; reason: string }[] = []
  for (const id of ids) {
    try {
      if (op === 'archive') await archiveWithActivity(registry, id)
      else await registry.unarchiveSession!.call(registry, id)
      succeeded.push(id)
    } catch (err) {
      failures.push({ sessionId: id, reason: String(err instanceof Error ? err.message : err) })
    }
  }
  return { succeeded, failures }
}

/** 宿主 `sessions` 服务的 detach 面（删盘前把活会话从本进程剥掉）。 */
interface SessionsDetachFace {
  get?(id: string): unknown
  flush?(live: unknown): Promise<void>
  liveEntryFor?(live: unknown): unknown
  detachEntered?(entry: unknown): void
}

/**
 * 删盘前先让宿主忘掉这个活会话。
 *
 * 不做这一步的后果就是「活跃未命名孤儿」：目录删了，但 `sessions.list()`
 * 仍返回它，`sessionQuery.listSessions()` 也因此继续列出——标题源全 miss，
 * 面板上就是一条没有标题、也点不开的 uuid 行，直到宿主重启。
 * @returns 是否真的 detach 了一个活会话。
 */
async function forgetLiveSession(runtime: StewardRuntime, sessionId: string): Promise<boolean> {
  const sessions = runtime.ctx?.get('sessions') as SessionsDetachFace | undefined
  if (sessions?.get === undefined) return false
  const live = sessions.get(sessionId)
  if (live === undefined || live === null) return false
  try {
    if (sessions.flush !== undefined) await sessions.flush(live)
    if (sessions.liveEntryFor !== undefined && sessions.detachEntered !== undefined) {
      sessions.detachEntered(sessions.liveEntryFor(live))
    }
  } catch (err) {
    runtime.log(`forget live session ${sessionId} failed: ${String(err instanceof Error ? err.message : err)}`)
    return false
  }
  try {
    (runtime.ctx as unknown as { emit?: (name: string, payload?: unknown) => void }).emit?.('api-session/removed', sessionId)
  } catch { /* 通知失败不影响 detach 结论 */ }
  return true
}

/**
 * 宿主 `sessionController` 的 rename 面（结构化镜像：只取用到的那一个方法）。
 *
 * 走的是宿主 durable 通道（`sessionTitle.rename` → 追加 `session/title` 事件），
 * 不打开会话历史、不依赖客户端 `sessions.using()` 的 retain 流程。
 */
interface SessionControllerFace {
  session?: {
    rename?: (request: { sessionId: string; title: string }) => Promise<unknown>
  }
}

/** 把 remote 失败对象折成一句话（错误码优先，便于调用方分辨「服务缺席」）。 */
function remoteErrorMessage(err: unknown): { code: string; message: string } {
  if (err !== null && typeof err === 'object') {
    const record = err as { code?: unknown; message?: unknown }
    const code = typeof record.code === 'string' ? record.code : ''
    const message = typeof record.message === 'string' ? record.message : ''
    if (code !== '' || message !== '') return { code, message: message === '' ? code : message }
  }
  return { code: '', message: String(err instanceof Error ? err.message : err) }
}

/**
 * 改名（host 侧真源）：`sessionController.session.rename({sessionId, title})`。
 *
 * 成功后**必须**失效本插件标题 memo —— 否则面板 5 分钟内任何重取都拿回旧标题，
 * 表现就是「改名存不住」。这是本次修复的核心一行。
 * @param runtime - 运行时依赖（需要 `ctx` 取宿主服务）。
 * @param payload - `{sessionId, title}`。
 */
export async function renameSessionViaHost(runtime: StewardRuntime, payload: unknown): Promise<unknown> {
  const request = (payload ?? {}) as { sessionId?: unknown; title?: unknown }
  const sessionId = typeof request.sessionId === 'string' ? request.sessionId.trim() : ''
  const title = typeof request.title === 'string' ? request.title : ''
  if (sessionId === '') return { ok: false, error: '缺少 sessionId' }
  if (title.trim() === '') return { ok: false, error: '名称不能为空' }

  const controller = runtime.ctx?.get('sessionController') as SessionControllerFace | undefined
  const rename = controller?.session?.rename
  if (typeof rename !== 'function') {
    // 老宿主（<0.1.7 线）没有这个服务：把「服务缺席」作为可识别错误码交给客户端降级。
    return { ok: false, code: 'service-unavailable', error: '宿主未提供 sessionController.session.rename' }
  }
  try {
    const result = await rename.call(controller?.session, { sessionId, title })
    const value = (result ?? {}) as { title?: unknown; seq?: unknown }
    const accepted = typeof value.title === 'string' ? value.title : title.trim()
    runtime.titles?.invalidate([sessionId])
    return {
      ok: true,
      sessionId,
      title: accepted,
      ...(typeof value.seq === 'number' ? { seq: value.seq } : {}),
    }
  } catch (err) {
    const { code, message } = remoteErrorMessage(err)
    return { ok: false, ...(code === '' ? {} : { code }), error: message }
  }
}

/**
 * 列出可用工区（`session-workspaces-list`）。
 *
 * 读宿主 `workspace.json` 的表（与「移动」写日志同一份真源），不调
 * `workspaceRegistry.list()` —— 后者给的是内存模型对象，序列化形状不稳定，
 * 而移动需要的就是磁盘上的 `path`。
 * @param runtime - 运行时依赖。
 */
export function listWorkspaces(runtime: StewardRuntime): unknown {
  try {
    const rows = readWorkspaceRows(runtime.dshHome)
    return { ok: true, items: rows }
  } catch (err) {
    return { ok: false, error: String(err instanceof Error ? err.message : err) }
  }
}

/**
 * 单条移动的结果（`moveOne` 的返回面；单条方法与批量方法共用）。
 *
 * `ok:false` 时 `code` 区分失败类别（`log-not-found` / `session-live` / 其它异常），
 * 批量方法据此填 `failures[].code`，UI 不必解析文案。
 */
export interface MoveOneResult {
  ok: boolean
  sessionId: string
  code?: string
  error?: string
  from?: { workspaceId: string; path: string }
  to?: { workspaceId: string; title: string; path: string }
  ledgerPath?: string
  backupDir?: string
  bytes?: number
  frames?: number
  priorArchived?: boolean
  /** 记账同步方式：`host-api` = 已即时生效；`file-fallback` = 需重启 DSH。 */
  accounting?: AccountingResult['mode']
  /** 顺带清掉的历史脏记账条数（同一会话被多个工区记着时 > 1）。 */
  healed?: number
  /** true = 记账只落到了文件，宿主内存仍是旧快照。 */
  pendingRestart?: boolean
}

/**
 * 取目标工区的 **canonical 路径**（宿主实体上的 `path`）。
 *
 * 宿主 `attachSession` 校验的是 `realpath(header.cwd) === record.path` 严格相等；
 * `workspace.json` 里的原文可能带 junction、8.3 短名或大小写差异，直接用会让预热
 * 与校验对不上。实体缺席（registry 未挂载/老宿主）时退回工区表原文。
 * @param runtime - 运行时依赖。
 * @param target - 目标工区行（来自 `readWorkspaceRows`）。
 * @returns 目标路径。
 */
function entityPathFor(
  runtime: StewardRuntime,
  target: ReturnType<typeof readWorkspaceRows>[number],
): string {
  try {
    const entities = runtime.registry()?.list?.()
    const entity = entities?.find(item => item.id === target.id)
    if (entity !== undefined && typeof entity.path === 'string' && entity.path !== '') return entity.path
  } catch { /* registry 未挂载/抛错 → 退回工区表原文 */ }
  return target.path
}

/**
 * 搬一条会话（③④⑤ 段：定位日志 + `moveSessionLog` + 履历 + 标题失效）。
 *
 * 从 `moveSessionToWorkspace` 抽出（行为逐字节不变）：批量方法逐条串行调它，
 * 不复制搬盘逻辑——`moveSessionLog` 自带帧数/字节/回读三重校验与失败回滚，
 * 另写一份就等于把 issue #6 的守护丢掉（findings F1）。
 *
 * 前置条件由调用方保证：目标工区已校验存在且目录可达、`sessionId` 非空。
 * live 判定**不在这里**——批量要逐条重读快照（R2），故留在调用方。
 * @param runtime - 运行时依赖。
 * @param sessionId - 会话 id（非空）。
 * @param target - 目标工区行。
 * @param rows - 工区表（用于把移动前的 cwd 反查成 workspaceId）。
 */
async function moveOne(
  runtime: StewardRuntime,
  sessionId: string,
  target: ReturnType<typeof readWorkspaceRows>[number],
  rows: ReturnType<typeof readWorkspaceRows>,
): Promise<MoveOneResult> {
  // ③ 定位 + 移动
  const log = locateSessionLog(runtime.dshHome, sessionId)
  if (log === undefined) {
    return { ok: false, sessionId, code: 'log-not-found', error: '找不到该会话的日志文件' }
  }
  const stamp = String(Date.now())
  let outcome: ReturnType<typeof moveSessionLog>
  try {
    outcome = moveSessionLog({
      log,
      targetCwd: target.path,
      dshHome: runtime.dshHome,
      sessionId,
      backupRoot: join(runtime.dshHome, 'storages', 'manage-session', 'move-backup'),
      stamp,
    })
  } catch (err) {
    return { ok: false, sessionId, error: String(err instanceof Error ? err.message : err) }
  }

  // ③′ 记账同步（issue #7 的核心）：只搬日志不够 —— 宿主成员判定是「记账 ∩ cwd
  // 校验」，不把 `sessionIds` 一起挪过去，目标工区会把它过滤掉（看起来「消失」），
  // 源工区还留着旧记账，且下次启动按「双记账」fail loud。
  //
  // 目标路径用**实体的 canonical path**：宿主 attach 做的是 `realpath(header.cwd)
  // === record.path` 严格比较，用 workspace.json 原文会因 junction/短名/大小写对不上。
  const acct = await transferAccounting({
    registry: runtime.registry(),
    dshHome: runtime.dshHome,
    sessionId,
    target: { id: target.id, path: entityPathFor(runtime, target) },
    header: outcome.header as Record<string, unknown>,
    previousHeader: outcome.previousHeader as Record<string, unknown>,
    log: runtime.log,
  })
  if (!acct.ok) {
    // 记账失败不留半截数据：物理日志先搬回去，再按「回滚是否成功」分档上报。
    try {
      rollbackMoveLog(outcome)
    } catch (rollbackError) {
      return {
        ok: false,
        sessionId,
        code: 'accounting-unrecoverable',
        error: `记账失败（${acct.error ?? '未知原因'}）；日志回滚也失败（${String(
          rollbackError instanceof Error ? rollbackError.message : rollbackError,
        )}），请重启 DSH 后核对工区与会话位置`,
      }
    }
    return {
      ok: false,
      sessionId,
      code: 'accounting-failed',
      error: `${acct.error ?? '工作区记账失败'}；已回滚日志，会话仍在原工区`,
    }
  }

  // 归档判定取「存储文件 ∪ 宿主 registry 内存」：只用于把「移动前是归档态」记进
  // 履历（面板据此提示），不是拒绝条件。
  const archiveRead = readArchiveSet(runtime.registry())
  const archivedAll = new Set<string>([...archiveRead.ids, ...(archiveRead.registryIds ?? [])])
  const priorArchived = archivedAll.has(sessionId)

  // ④ 履历（首次移动时创建文件）
  // 原工区：记账侧在预热前读到的原始槽位最权威（cwd 反查依赖 canonical 字符串
  // 严格相等，跨盘符/junction 时可能对不上）；缺席再退回 cwd 反查。
  const fromWorkspaceId = acct.from?.workspaceId
    ?? rows.find(row => row.path === outcome.fromCwd)?.id
    ?? ''
  const ledgerPath = appendMoveLedger(runtime.dshHome, {
    ts: Number(stamp),
    sessionId,
    fromPath: outcome.fromPath,
    toPath: outcome.toPath,
    fromWorkspaceId,
    toWorkspaceId: target.id,
    fromProjectKey: outcome.fromProjectKey,
    toProjectKey: outcome.toProjectKey,
    bytes: outcome.bytes,
    ...(outcome.frames === undefined ? {} : { frames: outcome.frames }),
    priorArchived,
    accounting: acct.mode,
    healed: acct.healed,
  })

  // ⑤ 让面板/宿主下次读取时重新解析（cwd 变了，标题 memo 里那条的来源假设已失效）
  runtime.titles?.invalidate([sessionId])
  return {
    ok: true,
    sessionId,
    from: { workspaceId: fromWorkspaceId, path: outcome.fromPath },
    to: { workspaceId: target.id, title: target.title, path: target.path },
    ledgerPath,
    backupDir: outcome.backupDir,
    bytes: outcome.bytes,
    ...(outcome.frames === undefined ? {} : { frames: outcome.frames }),
    priorArchived,
    accounting: acct.mode,
    healed: acct.healed,
    ...(acct.pendingRestart === true ? { pendingRestart: true } : {}),
  }
}

/**
 * 把会话移动到另一个工区（`session-move-workspace`）。
 *
 * **官方没有跨工区接口**：工区归属真源是日志 header 的 `cwd`，所以这里做的是
 * 「改写首帧 cwd + 搬目录到目标 projectKey 下 + 旧目录进备份 + 落履历」。
 *
 * 拒绝条件（任一满足即拒，绝不半截写入）：
 * - 会话 live（打开中/有运行回合）—— 宿主正持有写句柄，搬了会双写；
 * - 目标工区不存在 / 目录不存在；
 * - 源 = 目标（无意义操作）。
 *
 * 归档会话**可以移动**（#4）：归档集合是 `global.archivedSessionIds` 的平铺列表，
 * 按 session id 记账、与工区无关，移动只改日志 header 的 cwd，归档身份不丢；
 * 移动前的归档态会记进履历（`priorArchived`）。
 * @param runtime - 运行时依赖。
 * @param payload - `{sessionId, targetWorkspaceId}`。
 */
export async function moveSessionToWorkspace(runtime: StewardRuntime, payload: unknown): Promise<unknown> {
  const request = (payload ?? {}) as { sessionId?: unknown; targetWorkspaceId?: unknown }
  const sessionId = typeof request.sessionId === 'string' ? request.sessionId.trim() : ''
  const targetWorkspaceId = typeof request.targetWorkspaceId === 'string' ? request.targetWorkspaceId.trim() : ''
  if (sessionId === '') return { ok: false, error: '缺少 sessionId' }
  if (targetWorkspaceId === '') return { ok: false, error: '缺少 targetWorkspaceId' }

  // ① 工区校验
  let rows: ReturnType<typeof readWorkspaceRows>
  try {
    rows = readWorkspaceRows(runtime.dshHome)
  } catch (err) {
    return { ok: false, error: String(err instanceof Error ? err.message : err) }
  }
  const target = rows.find(row => row.id === targetWorkspaceId)
  if (target === undefined) return { ok: false, error: `目标工区不存在：${targetWorkspaceId}` }
  if (!existsSync(target.path)) {
    return { ok: false, error: `目标工区目录不存在：${target.path}` }
  }

  // ② live 拒绝
  // 归档**不再拒绝**（#4）：归档集合是 `global.archivedSessionIds` 的平铺列表，
  // 按 session id 记账、与工区无关；移动只改日志 header 的 cwd，归档身份不丢。
  // 原先注释说「归档槽位绑在原工区，搬了会错位」与存储实际不符。
  const liveIds = readLiveSessionIds(runtime)
  if (liveIds?.has(sessionId) === true) {
    return { ok: false, code: 'session-live', error: '会话当前处于打开状态，请先关闭它再移动' }
  }

  // ③④⑤ 搬一条（与批量方法共用；抽成 moveOne 后行为逐字节不变）
  const one = await moveOne(runtime, sessionId, target, rows)
  if (one.ok !== true) {
    return {
      ok: false,
      ...(one.code === undefined ? {} : { code: one.code }),
      error: one.error ?? '移动失败',
    }
  }
  return {
    ok: true,
    sessionId: one.sessionId,
    from: one.from,
    to: one.to,
    ledgerPath: one.ledgerPath,
    backupDir: one.backupDir,
    bytes: one.bytes,
    ...(one.frames === undefined ? {} : { frames: one.frames }),
    priorArchived: one.priorArchived,
    ...(one.accounting === undefined ? {} : { accounting: one.accounting }),
    ...(one.healed === undefined ? {} : { healed: one.healed }),
    ...(one.pendingRestart === true ? { pendingRestart: true } : {}),
  }
}

/**
 * 批量把会话移动到另一个工区（`session-move-batch`）。
 *
 * 与单条方法的差别只有「多条 + 逐条上报」：
 * - **目标工区只校验一次**，失败整批 `ok:false`，磁盘零改动（一条都不搬）；
 * - **逐条串行 await**（findings F2：并发时旧 projectKey 目录清理会误删同源另一条
 *   正在用的目录）；
 * - 每条移动前**重读 live 快照**（R2：批量期间用户可能刚打开某条，整批读一次的快照
 *   已过期 → 那条会被搬走而宿主内存里还是旧 cwd，正是 issue #6 的截断场景）；
 * - live / 日志缺失等单条失败**跳过并记入 `failures`，不整批中止**；
 * - `ok` 只在目标工区校验通过时为 true——部分失败靠 `failures` 表达，与
 *   `session-history-purge` 的既有口径一致（部分失败不把整批报成失败）。
 * @param runtime - 运行时依赖。
 * @param payload - `{sessionIds: string[], targetWorkspaceId}`。
 */
export async function moveSessionsToWorkspace(runtime: StewardRuntime, payload: unknown): Promise<unknown> {
  const request = (payload ?? {}) as { sessionIds?: unknown; targetWorkspaceId?: unknown }
  const sessionIds = validSessionIds(request.sessionIds)
  const targetWorkspaceId = typeof request.targetWorkspaceId === 'string' ? request.targetWorkspaceId.trim() : ''
  if (sessionIds === undefined) return { ok: false, error: '缺少 sessionIds 数组' }
  if (targetWorkspaceId === '') return { ok: false, error: '缺少 targetWorkspaceId' }

  // ① 目标工区校验一次：失败整批不动（findings R1：不做跨条回滚，那就更不能半截开工）
  let rows: ReturnType<typeof readWorkspaceRows>
  try {
    rows = readWorkspaceRows(runtime.dshHome)
  } catch (err) {
    return { ok: false, error: String(err instanceof Error ? err.message : err) }
  }
  const target = rows.find(row => row.id === targetWorkspaceId)
  if (target === undefined) return { ok: false, error: `目标工区不存在：${targetWorkspaceId}` }
  if (!existsSync(target.path)) {
    return { ok: false, error: `目标工区目录不存在：${target.path}` }
  }

  const failures: { sessionId: string; code?: string; reason: string }[] = []
  const items: MoveOneResult[] = []
  let moved = 0

  // ② 逐条串行（F2）。每条移动前重读 live 快照（R2）。
  for (const sessionId of sessionIds) {
    const liveIds = readLiveSessionIds(runtime)
    if (liveIds?.has(sessionId) === true) {
      failures.push({ sessionId, code: 'session-live', reason: '会话当前处于打开状态，已跳过' })
      continue
    }
    const one = await moveOne(runtime, sessionId, target, rows)
    items.push(one)
    if (one.ok) moved += 1
    else failures.push({ sessionId, ...(one.code === undefined ? {} : { code: one.code }), reason: one.error ?? '移动失败' })
  }

  return {
    ok: true,
    requested: sessionIds.length,
    moved,
    failures,
    items,
    // 兜底路径（私有面缺席）只改文件：批量里任一条需要重启，顶层就要提示。
    ...(items.some(item => item.pendingRestart === true) ? { pendingRestart: true } : {}),
  }
}

/**
 * 读 live 会话 id 集合（宿主 `sessions.list()` 快照）。服务缺席返回 undefined。
 *
 * **宿主 0.2.x 的签名是 `list(): Session[]`**（`@deepseek-ai/dsh-session`
 * `lib/types/index.d.ts`），不是 `{ byId }`。此前只读 `snap.byId` → 永远
 * `undefined` → live 守卫恒不生效（issue #6）：打开中的会话也能被搬走，宿主
 * 内存里还是旧 cwd，正是截断与 `SESSION_QUERY_SOURCE_CONFLICT` 的来源。
 * 数组是主形态；`Map` / `{ byId }` 仅作老宿主兼容，且必须显式判空。
 * @param runtime - 运行时依赖。
 */
function readLiveSessionIds(runtime: StewardRuntime): ReadonlySet<string> | undefined {
  try {
    const svc = runtime.ctx?.get('sessions') as { list?(): unknown } | undefined
    const snap = svc?.list?.()
    if (snap === undefined || snap === null) return undefined
    const collect = (value: unknown): string[] => {
      if (typeof value === 'string') return [value]
      if (value === null || typeof value !== 'object') return []
      const id = (value as { id?: unknown; sessionId?: unknown }).id
      if (typeof id === 'string' && id !== '') return [id]
      const sessionId = (value as { sessionId?: unknown }).sessionId
      if (typeof sessionId === 'string' && sessionId !== '') return [sessionId]
      return []
    }
    if (Array.isArray(snap)) {
      return new Set(snap.flatMap(collect))
    }
    if (snap instanceof Map) return new Set([...snap.keys()].filter((k): k is string => typeof k === 'string'))
    const byId = (snap as { byId?: unknown }).byId
    if (byId instanceof Map) return new Set([...byId.keys()].filter((k): k is string => typeof k === 'string'))
    if (byId !== null && typeof byId === 'object') return new Set(Object.keys(byId as Record<string, unknown>))
    // 其它可迭代形态（Set/Map 之外的老宿主快照）
    if (typeof (snap as Iterable<unknown>)[Symbol.iterator] === 'function') {
      return new Set([...(snap as Iterable<unknown>)].flatMap(collect))
    }
    return undefined
  } catch {
    return undefined
  }
}

/** 收藏文件候选（与管家其余域同一 dshHome 纪律）。 */
function favoritesPathsFor(dshHome: string): string[] {
  return [join(dshHome, 'storages', 'manage-session-favorites.json')]
}

/** 本地日界（YYYY-MM-DD → epoch ms;nextDay 为排他上界）。非法返回 undefined。 */
function dayBoundaryMs(value: unknown, nextDay = false): number | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return undefined
  if (nextDay) date.setDate(date.getDate() + 1)
  return date.getTime()
}

/** 从 payload 抽合法 sessionIds（与 prune/purge 的入参纪律一致）；不合法返回 undefined。 */
function validSessionIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  const ids = [...new Set(value.filter((id): id is string => typeof id === 'string' && id !== ''))]
  return ids.length > 0 ? ids : undefined
}

/**
 * 处理一次管家子域 API 调用（导出以便单测直接驱动，不需要起 HTTP）。
 * @param method - 路由方法名。
 * @param payload - 已解析的请求体。
 * @param runtime - 运行时依赖。
 */
/**
 * 宿主运行时配置投影（describe 用）：设置服务完全不可用（无 update/mutate）时的
 * 兜底回读面 —— 值仍然是真的，只是 writable=false（写不进去）。
 */
function configSnapshotProjection(
  config: Required<StewardConfig>,
): Record<string, Record<string, unknown>> {
  return {
    [STEWARD_SETTINGS_NAMESPACE]: {
      enabled: config.enabled,
      historyFiles: config.historyFiles,
      healthCheck: config.healthCheck,
      // 老线卡回读面：漏字段 = 拨了显示不跟（写路 bridge schema 已在位）。
      directDelete: config.directDelete,
      columns: config.columns,
    },
  }
}

export async function handleMethod(
  method: string,
  payload: unknown,
  runtime: StewardRuntime,
): Promise<unknown> {
  const config = runtime.config()
  // 设置桥方法不受子域闸管——关掉 enabled/historyFiles/healthCheck 后仍必须
  // 能读配置（否则卡片永远读不到「把它打开」的开关）。
  const settingsMethods = method === 'settings-describe' || method === 'settings-mutate'
  const known = [...ROW_ACTION_METHODS, ...HISTORY_METHODS, ...HEALTH_METHODS, 'session-catalog', 'session-catalog-stream', 'settings-describe', 'settings-mutate'] as readonly string[]
  if (!known.includes(method)) {
    return { ok: false, error: `未知的 manage-session API 方法 "${method}"` }
  }
  if (!settingsMethods && !methodEnabled(method, config)) {
    const which = (HISTORY_METHODS as readonly string[]).includes(method) ? 'historyFiles' : 'healthCheck'
    return { ok: false, error: `子域已关闭（${which}=false）：${method} 未注册` }
  }

  if (method === 'settings-describe') {
    const state = runtime.settingsBridge
    if (state !== undefined && state.bridge !== undefined) return settingsDescribe(state)
    // 无可用设置服务（没有 update/mutate）：运行时配置投影 + writable=false。
    // 注：0.1.7+ 宿主正常情形下桥已咬合（describe/update），不会再走到这里。
    return { ok: true, namespaces: configSnapshotProjection(config), writable: false, revision: state?.revision ?? 0 }
  }
  if (method === 'settings-mutate') {
    const state = runtime.settingsBridge ?? { bridge: undefined, revision: 0 }
    return await settingsMutate(state, payload)
  }

  if (method === 'session-rename') {
    return await renameSessionViaHost(runtime, payload)
  }
  if (method === 'session-workspaces-list') {
    return listWorkspaces(runtime)
  }
  if (method === 'session-move-ledger-list') {
    const request = (payload ?? {}) as { limit?: unknown }
    const limit = typeof request.limit === 'number' && Number.isFinite(request.limit) && request.limit > 0
      ? Math.min(Math.trunc(request.limit), 200)
      : 50
    return { ok: true, items: readMoveLedger(runtime.dshHome, limit) }
  }
  if (method === 'session-move-workspace') {
    return await moveSessionToWorkspace(runtime, payload)
  }
  if (method === 'session-move-batch') {
    return await moveSessionsToWorkspace(runtime, payload)
  }
  if (method === 'session-history-list') {
    return await listHistory(runtime.registry, undefined, storagePathsFor(runtime.dshHome), runtime.dshHome)
  }
  if (method === 'session-catalog') {
    return await listSessions(runtime)
  }
  if (method === 'session-catalog-stream') {
    // SSE 必须由路由直接写响应流；`handleMethod` 是「返回 JSON」的纯函数面。
    return { ok: false, error: 'session-catalog-stream 是 text/event-stream，只能经 fenced 路由调用' }
  }
  if (method === 'session-history-archive') {
    const request = (payload ?? {}) as { sessionIds?: unknown }
    const ids = validSessionIds(request.sessionIds)
    if (ids === undefined) return { ok: false, error: '缺少 sessionIds 数组' }
    // 内存路径优先（0.1.7+ 双方法齐全）:官方 archiveSession 自带 setState
    // 持久化,即时生效免重启;活动回合/未知会话按会话隔离报失败。
    const mem = runtime.registry() as MemoryRegistryFace | undefined
    if (mem?.archiveSession !== undefined) {
      const before = new Set(mem.archivedSessionIds ?? [])
      const { succeeded, failures } = await runMemoryArchiveOps(mem, ids, 'archive')
      const total = (mem.archivedSessionIds ?? []).length
      // 可见性变了：列表要重排，标题 memo 就不能留着旧行（标题本身可能未变，
      // 但 archived/分组位置变了，重取时的 settled 结论也要重算）。
      runtime.titles?.invalidateAll()
      return {
        ok: true,
        requested: ids.length,
        added: ids.filter(id => !before.has(id)).length,
        total,
        requiresRestart: false,
        ...(failures.length === 0 ? {} : { failures }),
      }
    }
    const archived = archiveHistory(payload, runtime.log, storagePathsFor(runtime.dshHome))
    if (archived.ok) runtime.titles?.invalidateAll()
    return archived
  }
  if (method === 'session-history-prune') {
    const request = (payload ?? {}) as { sessionIds?: unknown }
    const ids = validSessionIds(request.sessionIds)
    // 内存路径优先（unarchiveSession 为 0.1.7+ 方法,0.1.5 无 → 文件降级）。
    const mem = runtime.registry() as MemoryRegistryFace | undefined
    if (mem?.unarchiveSession !== undefined && ids !== undefined) {
      const { succeeded, failures } = await runMemoryArchiveOps(mem, ids, 'unarchive')
      const remaining = (mem.archivedSessionIds ?? []).length
      runtime.titles?.invalidateAll()
      return {
        ok: true,
        removed: succeeded.length,
        remaining,
        requiresRestart: false,
        ...(failures.length === 0 ? {} : { failures }),
      }
    }
    const pruned = pruneHistory(payload, runtime.log, storagePathsFor(runtime.dshHome))
    if (pruned.ok) runtime.titles?.invalidateAll()
    return pruned
  }
  if (method === 'session-history-purge') {
    const request = (payload ?? {}) as { sessionIds?: unknown }
    const ids = validSessionIds(request.sessionIds)
    if (ids === undefined) return { ok: false, error: '缺少 sessionIds 数组' }
    const mem = runtime.registry() as (MemoryRegistryFace & {
      deleteSession?: (sessionId: string) => Promise<{ ok: boolean; skipped?: boolean; error?: string }>
      dshHome?: string
    }) | undefined

    // ① 机制上先归档：删除永远不绕过归档。活跃会话（开着的 tab / 正在跑回合）
    //    会拒绝普通归档，此处带 `stopActivity: true` 重试；归档失败只记录不阻断，
    //    否则就是「该清理的清理不掉」。
    const archivedNow = new Set(mem?.archivedSessionIds ?? [])
    const archivedBy: string[] = []
    const archiveFailures: { sessionId: string; reason: string }[] = []
    if (mem?.archiveSession !== undefined) {
      for (const id of ids) {
        if (archivedNow.has(id)) { archivedBy.push(id); continue }
        try {
          await archiveWithActivity(mem, id)
          archivedBy.push(id)
        } catch (err) {
          archiveFailures.push({ sessionId: id, reason: String(err instanceof Error ? err.message : err) })
        }
      }
      runtime.titles?.invalidateAll()
    }

    // ② 删盘前先把本进程的活会话剥掉：否则目录没了、live 源还在，面板上
    //    就留下一条活跃未命名孤儿（要等下次启动才消失）。
    const detached: string[] = []
    for (const id of ids) if (await forgetLiveSession(runtime, id)) detached.push(id)

    // ②b 先记下删除前的日志身份：墓碑要先带上身份，冷复用探针才能区分
    //     “同 id 新会话”与宿主 stale 行（拿不到就留空，老格式保守隐藏）。
    const identities = new Map<string, { createdAt?: number; cwd?: string }>()
    try {
      const listed = await runtime.sessionQuery?.()?.listSessions()
      for (const record of listed ?? []) {
        identities.set(record.header.id, { createdAt: record.header.createdAt, cwd: record.header.cwd })
      }
    } catch { /* 身份拿不到不影响删除 */ }

    /**
     * 删后置校验：把“真删干净”与“没删干净”分开落墓碑。
     * - 实体（目录/投影缓存）还在 → `pending-cleanup`（**不隐藏**，必须露出来待清理）；
     * - 否则 → `deleted`（隐藏，跨重启防宿主回魂）。
     */
    const settleTombstones = (): { pendingCleanup: string[] } => {
      const usage = locateSessionUsage(ids, runtime.dshHome)
      const pendingCleanup: string[] = []
      const records: RetiredTombstone[] = []
      for (const id of ids) {
        const entry = usage.get(id)
        const remains = entry !== undefined && (entry.dir !== undefined || entry.cacheFile !== undefined)
        const identity = identities.get(id) ?? {}
        const record: RetiredTombstone = remains
          ? {
            sessionId: id, retiredAt: '', source: 'purge', state: 'pending-cleanup',
            reason: '会话目录或投影缓存仍在（宿主占用/权限/跨盘）', ...identity,
          }
          : { sessionId: id, retiredAt: '', source: 'purge', state: 'deleted', ...identity }
        if (remains) pendingCleanup.push(id)
        records.push(record)
        runtime.tombstones?.set(id, { ...record, retiredAt: new Date().toISOString() })
      }
      // 只写“已配置台账路径”的实例：缺省（单测/未接线）不往真实 home 落盘。
      const file = runtime.tombstoneFile
      if (file !== undefined && file !== '') {
        appendTombstoneRecords(records, { dir: dirname(file), log: runtime.log })
      }
      return { pendingCleanup }
    }

    // ③ 内存路径（替换后的 registry 带 deleteSession）优先，文件路径兜底。
    if (typeof mem?.deleteSession === 'function') {
      mem.dshHome = runtime.dshHome
      const succeeded: string[] = []
      const failures: { sessionId: string; reason: string }[] = []
      const usage = locateSessionUsage(ids, runtime.dshHome)
      let freedBytes = 0
      for (const id of ids) {
        const entry = usage.get(id)
        if (entry === undefined) continue
        freedBytes += entry.bytes + entry.cacheBytes
      }
      for (const id of ids) {
        try {
          const outcome = await mem.deleteSession(id)
          if (outcome.ok) succeeded.push(id)
          else failures.push({ sessionId: id, reason: outcome.error ?? '删除失败' })
        } catch (err) {
          failures.push({ sessionId: id, reason: String(err instanceof Error ? err.message : err) })
        }
      }
      // 实体已删：旧结论（含 `none` 负缓存）一律作废；墓碑让 catalog 立刻不再列出。
      runtime.titles?.invalidate(ids)
      const { pendingCleanup } = settleTombstones()
      return {
        ok: true,
        purged: succeeded.length,
        freedBytes,
        requiresRestart: false,
        archivedFirst: archivedBy,
        detached,
        ...(pendingCleanup.length === 0 ? {} : { pendingCleanup }),
        ...(failures.length === 0 ? {} : { failures }),
        ...(archiveFailures.length === 0 ? {} : { archiveFailures }),
      }
    }
    const purged = purgeHistory(payload, runtime.log, {
      dshHome: runtime.dshHome,
      searchPaths: storagePathsFor(runtime.dshHome),
    })
    if (purged.ok) runtime.titles?.invalidate(ids)
    const { pendingCleanup } = settleTombstones()
    return {
      ...purged,
      archivedFirst: archivedBy,
      detached,
      ...(pendingCleanup.length === 0 ? {} : { pendingCleanup }),
      ...(archiveFailures.length === 0 ? {} : { archiveFailures }),
    }
  }

  if (method === 'session-history-favorites-list') {
    return { ok: true, favorites: listFavorites(favoritesPathsFor(runtime.dshHome)) }
  }
  if (method === 'session-history-favorite-set') {
    const request = (payload ?? {}) as { sessionId?: unknown; favorite?: unknown }
    const sessionId = asSessionId(request.sessionId)
    if (sessionId === undefined) return { ok: false, error: '缺少合法的 sessionId' }
    if (typeof request.favorite !== 'boolean') return { ok: false, error: '缺少 favorite 布尔值' }
    return setFavoriteState(sessionId, request.favorite, favoritesPathsFor(runtime.dshHome))
  }

  if (method === 'session-tombstones') {
    // 面板「清理区」的数据源：**只返回待处理的**（pending-cleanup / 墓碑失效），
    // 已删干净的 deleted 只是隐藏凭证，不该占用户的注意力。
    const tombstones = runtime.tombstones ?? new Map<string, RetiredTombstone>()
    const ids = [...tombstones.keys()]
    const usage = locateSessionUsage(ids, runtime.dshHome)
    const pending: {
      sessionId: string
      state: string
      reason: string
      retiredAt: string
      cwd: string
      entityExists: boolean
    }[] = []
    for (const [id, record] of tombstones) {
      const entry = usage.get(id)
      const remains = entry !== undefined && (entry.dir !== undefined || entry.cacheFile !== undefined)
      if (record.state !== 'pending-cleanup' && !remains) continue
      pending.push({
        sessionId: id,
        state: record.state ?? 'deleted',
        reason: record.reason ?? '',
        retiredAt: record.retiredAt ?? '',
        cwd: record.cwd ?? '',
        entityExists: remains,
      })
    }
    return {
      ok: true,
      ledger: runtime.tombstoneFile ?? '',
      total: tombstones.size,
      pending,
      // 面板清理命令用**绝对路径**（自适应拼接：本包 lib/index.js → ../scripts/session-purge.mjs），
      // 用户不必先 cd 到 profile；路径含空格时客户端会加引号。
      scriptPath: join(dirname(dirname(fileURLToPath(import.meta.url))), 'scripts', 'session-purge.mjs'),
      dshHome: runtime.dshHome,
    }
  }
  if (method === 'session-tombstone-forget') {
    const request = (payload ?? {}) as { sessionIds?: unknown }
    const ids = validSessionIds(request.sessionIds)
    if (ids === undefined) return { ok: false, error: '缺少 sessionIds 数组' }
    const usage = locateSessionUsage(ids, runtime.dshHome)
    const blocked = ids.filter((id) => {
      const entry = usage.get(id)
      return entry !== undefined && (entry.dir !== undefined || entry.cacheFile !== undefined)
    })
    if (blocked.length > 0) {
      return { ok: false, error: `这些会话仍有磁盘实体，请先删除（回收站）：${blocked.join(', ')}` }
    }
    for (const id of ids) runtime.tombstones?.delete(id)
    const file = runtime.tombstoneFile
    if (file !== undefined && file !== '') dropTombstones(file, ids)
    return { ok: true, forgotten: ids.length }
  }

  if (method === 'session-health-status') {
    return {
      ok: true,
      namespace: STEWARD_SETTINGS_NAMESPACE,
      prefix: STEWARD_API_PREFIX,
      switches: {
        enabled: config.enabled,
        historyFiles: config.historyFiles,
        healthCheck: config.healthCheck,
        directDelete: config.directDelete,
        columns: config.columns,
      },
      historyMethods: [...HISTORY_METHODS],
      healthMethods: [...HEALTH_METHODS],
      home: runtime.dshHome,
    }
  }

  if (method === 'session-health-scan') {
    const request = (payload ?? {}) as { limit?: unknown; offset?: unknown; onlyProblems?: unknown; resume?: unknown }
    const onlyProblems = request.onlyProblems !== false

    // resume：**纯读缓存，不扫描**（面板挂载时零成本探一次）。
    // 无缓存时如实回 cached:false 并捎带语料总数，让面板知道「有多少待体检」，
    // 而不是偷偷跑一批——挂载就干重活是上一版被诟病的问题。
    if (request.resume === true) {
      const cached = runtime.cache?.read()
      if (cached === undefined) {
        return { ok: true, cached: false, scanned: 0, total: countCorpus(runtime.dshHome), offset: 0, findings: [] }
      }
      return {
        ok: true,
        cached: true,
        scanned: 0,
        total: cached.total,
        offset: 0,
        findings: cached.findings,
        generatedAt: cached.generatedAt,
        // 当前语料总数：客户端据此提示「语料已变化，建议刷新」。
        currentTotal: countCorpus(runtime.dshHome),
      }
    }

    const limit = typeof request.limit === 'number' && Number.isFinite(request.limit)
      ? Math.max(1, Math.min(MAX_SCAN_LIMIT, Math.floor(request.limit)))
      : 30
    // offset 支持分批扫描：客户端用小批次连续调用并自行累计进度。
    const offset = typeof request.offset === 'number' && Number.isFinite(request.offset) && request.offset > 0
      ? Math.floor(request.offset)
      : 0
    const result = scanSessions({
      dshHome: runtime.dshHome,
      limit,
      offset,
      onlyProblems,
      attribute: runtime.attribute,
      projectionStateFor: runtime.projectionStateFor,
    })
    // 累积缓存：`offset: 0` 起一轮，走满语料才成型（半途而废不留半份缓存）。
    // 只累积「只列问题」的视图；onlyProblems=false 的扫描不碰缓存。
    if (result.ok && onlyProblems) {
      if (offset === 0) runtime.cache?.begin(result.total)
      runtime.cache?.append(result.findings, result.scanned)
    }
    return result
  }

  // session-health-compaction-repair-batch：对客户端传来的 sessionIds 逐条走与单条
  // 修复完全相同的区间改写（先整文件备份、只动 shadowedRange/shadowedSeqs、改后重新
  // 解码复验、不过即回滚）。只处理 compaction-span 门为 fail（v4 且宿主会拒收）的
  // 会话；已转好、无从判定或由宿主迁移负责的 v3 一律跳过不写盘。每条独立成败，
  // 单条失败不连累后续；`ok` 仅在整批没有失败项时为 true。
  if (method === 'session-health-compaction-repair-batch') {
    const ids = validSessionIds(((payload ?? {}) as { sessionIds?: unknown }).sessionIds)
    if (ids === undefined) return { ok: false, error: '缺少 sessionIds 数组' }
    const items: Record<string, unknown>[] = []
    let repaired = 0
    let repairedRecords = 0
    let skipped = 0
    let failed = 0
    for (const id of ids) {
      const found = findSession(id, runtime.dshHome)
      if (found?.logPath === undefined) {
        failed += 1
        items.push({ sessionId: id, ok: false, status: 'failed', error: '未找到会话当前代日志，无从改写' })
        continue
      }
      const logPath = found.logPath
      const reportAfter = (): SessionHealthReport => buildSessionReport({
        sessionId: id,
        dshHome: runtime.dshHome,
        logPath,
        generations: found.generations,
        attribute: runtime.attribute,
      })
      const before = reportAfter()
      const span = before.gates.find(gate => gate.id === 'compaction-span')
      if (span?.level !== 'fail') {
        runtime.cache?.patch(before)
        skipped += 1
        items.push({ sessionId: id, ok: true, status: 'skipped', repaired: 0, after: before })
        continue
      }
      const outcome = repairCompactionSpan(id, logPath, decodeSessionLogFile(logPath), runtime.dshHome)
      const after = reportAfter()
      runtime.cache?.patch(after)
      const ok = outcome.ok && outcome.verify === 'ok'
      if (ok && (outcome.repaired ?? 0) > 0) {
        repaired += 1
        repairedRecords += outcome.repaired ?? 0
      } else if (ok) {
        skipped += 1
      } else {
        failed += 1
      }
      items.push({
        sessionId: id,
        ok,
        status: ok ? ((outcome.repaired ?? 0) > 0 ? 'repaired' : 'skipped') : 'failed',
        outcome,
        after,
        ...(outcome.error === undefined ? {} : { error: outcome.error }),
      })
      runtime.log(
        `compaction-span batch repair ${id}: ok=${ok} repaired=${outcome.repaired ?? 0}` +
          (outcome.error === undefined ? '' : ` error=${outcome.error}`),
      )
    }
    return {
      ok: failed === 0,
      total: ids.length,
      repaired,
      repairedRecords,
      skipped,
      failed,
      items,
    }
  }

  const request = (payload ?? {}) as { sessionId?: unknown }
  const sessionId = asSessionId(request.sessionId)
  if (sessionId === undefined) return { ok: false, error: '缺少合法的 sessionId' }
  // 按代次定位：会话存在但尚未发布当前代时 logPath 为 undefined，此时仍要出报告
  // （generation / log-integrity 两门如实报出），不能笼统回「未找到会话日志」。
  const session = findSession(sessionId, runtime.dshHome)
  if (session === undefined) return { ok: false, error: `未找到会话日志：${sessionId}` }

  const projectionState = runtime.projectionStateFor(sessionId)
  const reportFor = (): SessionHealthReport => buildSessionReport({
    sessionId,
    dshHome: runtime.dshHome,
    ...(session.logPath === undefined ? {} : { logPath: session.logPath }),
    generations: session.generations,
    ...(projectionState === undefined ? {} : { projectionState }),
    attribute: runtime.attribute,
  })

  if (method === 'session-health-session') {
    const report = reportFor()
    // 单条体检可能改变该会话的档位（如宿主已结算 open step）：就地回写缓存，
    // 免得为了刷新一行而重扫整个语料。
    runtime.cache?.patch(report)
    return { ok: true, report, prescriptions: prescribe(report, runtime.dshHome) }
  }

  // session-health-source-migrate：把 v4 日志里的旧署名行（kind:'plugin' + plugin 字段）
  // 转换为 producer-owned kind。这是「禁止改写会话日志」红线的唯一显式例外：
  // 只动 source 署名字段、先整文件备份、v3 及更早版本线拒绝执行（见 source-kind.ts 的版本依赖表）。
  if (method === 'session-health-source-migrate') {
    if (session.logPath === undefined) {
      return { ok: false, error: '会话尚未发布当前代日志，无从转换（先用会话代次工具发布）' }
    }
    const log = decodeSessionLogFile(session.logPath)
    const outcome = migrateSessionSourceKind(sessionId, session.logPath, log, runtime.dshHome)
    // 转换后重出报告：source-kind 门应转 ok；失败时报告原样（便于面板对照）。
    const after = buildSessionReport({
      sessionId,
      dshHome: runtime.dshHome,
      logPath: session.logPath,
      generations: session.generations,
      ...(projectionState === undefined ? {} : { projectionState }),
      attribute: runtime.attribute,
    })
    runtime.cache?.patch(after)
    runtime.log(
      `source-kind migrate ${sessionId}: ok=${outcome.ok} changed=${outcome.changedRows ?? 0}` +
        (outcome.error === undefined ? '' : ` error=${outcome.error}`),
    )
    return { ok: outcome.ok, outcome, after, report: after, error: outcome.error }
  }

  // session-health-compaction-repair：把 `compaction/prune|summary` 的 shadowedRange /
  // shadowedSeqs 改写成「事件当时真实的 surface 片段」。这是「禁止改写会话日志」
  // 红线的第二个显式例外（第一个是上面的署名转换），规则同源：只动两个区间字段、
  // 先整文件备份、改后重新解码复验、复验不过立即回滚，v3 及更早版本线拒绝执行。
  // 动机：宿主 `assertReleasedV4Relationships` 要求这两个字段逐字等于当时的
  // surface 片段，不满足则整份会话**无法加载**（历史面板「历史加载失败」）。
  if (method === 'session-health-compaction-repair') {
    if (session.logPath === undefined) {
      return { ok: false, error: '会话尚未发布当前代日志，无从改写（先用会话代次工具发布）' }
    }
    const log = decodeSessionLogFile(session.logPath)
    const outcome = repairCompactionSpan(sessionId, session.logPath, log, runtime.dshHome)
    // 无论成败都重出报告：成功时 compaction-span 门应转 ok，失败时如实保留原判。
    const after = buildSessionReport({
      sessionId,
      dshHome: runtime.dshHome,
      logPath: session.logPath,
      generations: session.generations,
      ...(projectionState === undefined ? {} : { projectionState }),
      attribute: runtime.attribute,
    })
    runtime.cache?.patch(after)
    runtime.log(
      `compaction-span repair ${sessionId}: ok=${outcome.ok} repaired=${outcome.repaired ?? 0}` +
        (outcome.error === undefined ? '' : ` error=${outcome.error}`),
    )
    return { ok: outcome.ok, outcome, after, report: after, error: outcome.error }
  }

  // session-health-repair：出院前的可逆处置 + before/after 对照 + 结果定性
  const before = reportFor()
  if (before.level === 'ok') {
    // 缓存里可能还留着这个会话的旧档位（扫描时是 warn，宿主后来结算了）：
    // 就地回写把这个陈旧行摘掉。
    runtime.cache?.patch(before)
    const clean = assessRepair({ before, after: before, repair: { ok: false, action: 'quarantine-projection-cache', sessionId, from: '' } })
    return {
      ok: true,
      changed: false,
      before,
      after: before,
      repair: null,
      verdict: clean.verdict,
      explanation: clean.explanation,
      residual: clean.residual,
      prescriptions: ['# 全部检查通过：无需处置'],
    }
  }
  const repair = quarantineProjectionCache(sessionId, runtime.dshHome)
  const after = reportFor()
  // 处置只隔离投影缓存记录；异常若来自别处（如 open step），处置必然无变化。
  // 定性结论把这个事实讲清楚，否则用户只看到「异常 → 异常」会以为功能坏了。
  const assessment = assessRepair({ before, after, repair })
  // 处置本就重算了 after：把它写回缓存，面板退回列表时该行即是最新档位。
  runtime.cache?.patch(after)
  runtime.log(
    `health repair ${sessionId}: verdict=${assessment.verdict} quarantine=${repair.ok ? 'ok' : repair.error ?? 'skipped'} before=${before.level} after=${after.level}`,
  )
  return {
    ok: true,
    changed: repair.ok,
    repair,
    before,
    after,
    verdict: assessment.verdict,
    explanation: assessment.explanation,
    residual: assessment.residual,
    prescriptions: prescribe(after, runtime.dshHome),
  }
}

/**
 * 插件主体：装配运行时、挂载两条 fenced 路由与索引生命周期。
 * @param ctx - host 插件上下文（webServer / webStartup（旧名 webRuntime）/ 可选 sessionQuery、workspaceRegistry）。
 * @param config - 组合条目（0.1.7：`.volatile()` 字段为 live ref）。
 */
export function apply(ctx: Context, config: Partial<StewardConfig> = {}): void {
  // 0.1.7：volatile 字段每次读取解引出最新快照（开关即时生效），不再有任何
  // settings 注册调用。
  // ≤0.1.5 补口（3085 实锤）：老线组合 config 是静态缺省，卡的写落在宿主
  // settings 服务（下方 settingsBridge）——不叠加则「拨得动、不生效」；
  // 已写键才采信（型别不符/缺席回退组合值），桥未咬合（0.1.7+）零叠加。
  const current = (): Required<StewardConfig> => {
    const { steward } = bridgeOverlay(settingsBridge)
    const bool = (doc: Record<string, unknown>, key: string, v: boolean): boolean =>
      typeof doc[key] === 'boolean' ? (doc[key] as boolean) : v
    const num = (doc: Record<string, unknown>, key: string, v: number): number => {
      const raw = doc[key]
      return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 6 ? raw : v
    }
    return {
      enabled: bool(steward, 'enabled', readVolatileValue(config.enabled) ?? DEFAULT_CONFIG.enabled),
      historyFiles: bool(steward, 'historyFiles', readVolatileValue(config.historyFiles) ?? DEFAULT_CONFIG.historyFiles),
      healthCheck: bool(steward, 'healthCheck', readVolatileValue(config.healthCheck) ?? DEFAULT_CONFIG.healthCheck),
      directDelete: bool(steward, 'directDelete', readVolatileValue(config.directDelete) ?? DEFAULT_CONFIG.directDelete),
      columns: num(steward, 'columns', readVolatileValue(config.columns) ?? DEFAULT_CONFIG.columns),
    }
  }

  const log = (message: string): void => {
    try {
      const logger = (ctx as unknown as { logger?: { info?: (m: string) => void; warn?: (m: string) => void } }).logger
      logger?.info?.(`[manage-session] ${message}`)
    } catch { /* 日志绝不允许破坏宿主 */ }
  }

  const homeEnv = process.env['DSH_HOME']
  const resolvedHome = homeEnv !== undefined && homeEnv !== '' ? homeEnv : join(homedir(), '.dsh')

  // 结构镜像取宿主服务（本插件不 value-import 官方包，也不假设 Context 有这些属性）。
  const webServer = (ctx as unknown as { webServer?: StewardWebServer }).webServer
  // 双名回退链：a.2 起宿主服务 webRuntime 更名 webStartup；能力探测不分派，两代宿主通吃。
  const webRuntime = (ctx as unknown as { webStartup?: StewardWebRuntime }).webStartup
    ?? ctx.get?.("webRuntime") as StewardWebRuntime | undefined
  // 没有 web 面也**不早退**：删除 provider 是原生 App（dsh-go 桥）走的服务面，
  // 与 fenced 路由无关，缺 webServer 的装配（headless/TUI）也该把它挂出来。
  const webReady = webServer !== undefined && webRuntime !== undefined
  if (!webReady) log('webServer / webStartup(webRuntime) 不可用：不注册路由')

  let ownerIndex: ReturnType<typeof buildProjectionOwnerIndex> | undefined
  const attributor = (projection: string): { projection?: string; package?: string } | undefined => {
    try {
      ownerIndex ??= buildProjectionOwnerIndex(defaultProfileNodeModules(resolvedHome))
    } catch (err) {
      log(`attribution index build failed: ${String(err instanceof Error ? err.message : err)}`)
      ownerIndex = []
    }
    return createAttributor(ownerIndex)(projection)
  }

  // 热态投影状态：0.3.0-rc.1 的 `getProjections(session)` → 逐行状态（旧名 `checkpoint` 已删）。
  // 归一逻辑与判据在 host/health/projection-state.ts（单测钉住），这里只做装配。
  const projectionStateFor = (sessionId: string): Record<string, unknown> | undefined =>
    projectionStateForSession(ctx as unknown as ProjectionStateCtx, sessionId, log)

  const registry = (): StewardRegistryFace | undefined =>
    ctx.get('workspaceRegistry') as StewardRegistryFace | undefined

  // 持久墓碑 / 标题 memo：provider 与运行时共享同一实例（单一真源，
  // 否则 provider 删掉的会话在管理台上还会被 stale 行拉回来）。
  const tombstoneFile = tombstonePathFor(defaultTombstoneDir())
  const tombstones = latestTombstones(tombstoneFile)
  const titles = new TitleMemo()

  // Legacy 设置桥（≤0.1.5）：同步建 holder，桥面在 ctx.inject(['settings'])
  // 回调里咬合（0.1.7+ 无 register → 永远空桥 = describe 只读投影）。
  const settingsBridge: BridgeState = installLegacySettingsBridge(ctx)

  const runtime: StewardRuntime = {
    config: () => current(),
    settingsBridge,
    dshHome: resolvedHome,
    ctx: ctx as unknown as CatalogCtxFace,
    registry,
    projectionStateFor,
    attribute: attributor,
    log,
    cache: new HealthCache(),
    // 管理台语料：宿主 sessionQuery（**惰性取**：服务晚挂载时仍能拿到；
    // apply 时一次性取值会让晚挂载的宿主永远 undefined）。
    sessionQuery: () => ctx.get('sessionQuery') as SwitchSessionQuery | undefined,
    // 标题 memo：5 min TTL，批量处置成功后主动失效（见 handleMethod 的写路）。
    titles,
    // 持久墓碑：deleted 隐藏、pending-cleanup 露出；冷复用探针在 catalog 侧执行。
    tombstones,
    tombstoneFile: tombstoneFile,
  }

  // ── 会话删除 provider（dsh-go 桥 fallback 契约）─────────────────
  // dsh-go 的「删除会话」只认补丁版引擎六个服务上的版本哨兵，插件插不进那条
  // 链路；能被它接住的唯一位置是这份具名服务。契约见
  // `src/host/deletion/provider.ts` 文件头（version===1 / available / delete）。
  //
  // 注册与 webServer 无关：原生 App 走它自己的桥，不走本插件的 fenced 路由。
  // 物理删除**复用面板同一条链路**（归档 → 剥活会话 → 删实体/记账 → 墓碑），
  // 差别只在 provider 多一道严格准入：活跃/排程拒绝而不是强停。
  const removeOneSession = async (sessionId: string): Promise<{ skipped?: boolean }> => {
    const mem = registry() as (StewardRegistryFace & {
      archiveSession?: (id: string, options?: { stopActivity?: boolean }) => Promise<void>
      deleteSession?: (id: string) => Promise<{ ok: boolean; skipped?: boolean; error?: string }>
    }) | undefined
    // ① 归档（不传 stopActivity）：活跃会话由宿主准入拒绝，provider 语义下
    //    这个拒绝要原样冒泡成 session-active，而不是替调用方掐断工作。
    if (typeof mem?.archiveSession === 'function') await mem.archiveSession(sessionId)
    // ② 剥掉本进程的活会话，否则目录没了、列表里还留着无标题孤儿。
    await forgetLiveSession(runtime, sessionId)
    // ③ 存在性：实体账或会话列表任一命中即存在，都没有才算 not-found。
    if (locateSessionUsage([sessionId], resolvedHome).get(sessionId) === undefined) {
      try {
        const listed = await (ctx.get('sessionQuery') as
          | { listSessions?: () => Promise<{ header?: { id?: string } }[]> }
          | undefined)?.listSessions?.()
        if ((listed ?? []).some((record) => record?.header?.id === sessionId) !== true) return { skipped: true }
      } catch { /* 列表查不到不否认存在，交给删除路径自己判定 */ }
    }
    // ④ 物理删除：官方注册表没有 deleteSession（子类已撤编），走文件路径。
    if (typeof mem?.deleteSession === 'function') {
      const outcome = await mem.deleteSession(sessionId)
      if (outcome?.skipped === true) return { skipped: true }
      if (outcome?.ok !== true) throw new Error(outcome?.error ?? '删除失败')
      return {}
    }
    const purged = purgeHistory(
      { sessionIds: [sessionId] },
      log,
      { dshHome: resolvedHome, searchPaths: storagePathsFor(resolvedHome) },
    )
    if (purged.ok !== true) throw new Error(purged.error ?? '删除失败')
    return {}
  }

  const deletionProvider = createSessionDeletionProvider({
    ctx: ctx as unknown as SessionDeletionProviderDeps['ctx'],
    remove: removeOneSession,
    // 物理删除面总是可用（文件兜底不依赖官方注册表能力）。
    canDelete: () => true,
    log,
    tombstones: tombstones as unknown as SessionDeletionProviderDeps['tombstones'],
    appendTombstones: (records) => {
      appendTombstoneRecords(records as RetiredTombstone[], { dir: dirname(tombstoneFile), log })
    },
    invalidateTitles: (ids) => titles.invalidate(ids),
    identities: async () => {
      const identities = new Map<string, { createdAt?: number; cwd?: string }>()
      try {
        const query = ctx.get('sessionQuery') as
          | { listSessions?: () => Promise<{ header?: { id?: string; createdAt?: number; cwd?: string } }[]> }
          | undefined
        const listed = await query?.listSessions?.()
        for (const record of listed ?? []) {
          const header = record?.header
          if (typeof header?.id !== 'string') continue
          identities.set(header.id, { createdAt: header.createdAt, cwd: header.cwd })
        }
      } catch { /* 身份拿不到不影响删除，墓碑留空身份即可 */ }
      return identities
    },
    remains: (sessionId) => locateSessionUsage([sessionId], resolvedHome).get(sessionId),
  }, { name: 'dsh-manage-session', version: STEWARD_PLUGIN_VERSION })
  // 双通道注册：共享注册表（多 provider）是主路径，单名服务是旧桥的兼容面。
  // 两处都失败也不抛 —— 面板与体检不依赖删除 provider。
  const providerHost = ctx as unknown as ProviderRegistryHost
  if (attachSessionDeletionProvider(providerHost, deletionProvider)) {
    log(`会话删除 provider 已登记（${SESSION_DELETION_PROVIDERS_SERVICE}）`)
  } else {
    log(`会话删除 provider 未能登记到共享注册表（${SESSION_DELETION_PROVIDERS_SERVICE}）`)
  }
  try {
    ;(ctx as unknown as { provide?: (name: string, value: unknown) => unknown })
      .provide?.(SESSION_DELETION_PROVIDER_SERVICE, deletionProvider)
    log(`会话删除 provider 已注册（${SESSION_DELETION_PROVIDER_SERVICE}）`)
  } catch (err) {
    // 名字已被别的实现占用（cordis 不允许重复 provide）：共享注册表已经覆盖，
    // 这里只是少了旧桥的兜底入口，不算错误。
    log(`单名服务 ${SESSION_DELETION_PROVIDER_SERVICE} 未注册：${String(err instanceof Error ? err.message : err)}`)
  }

  // ── dsh-tui 终端面：`/sessions` ────────────────────────────────
  // TUI 不加载侧栏/管理台页面，只剩本地 `/list` → 看不到总数与最近会话。
  // 命令层复用 listSessions(runtime) 同一份语料，只读。
  // 可选进度列：宿主提供 progressAnchor 时给 audit 每行追加进度/ETA。
  // 服务缺席或读取抛错一律零影响，退化为 readAnchor 未定义。
  let readAnchor: ((sessionId: string) => any) | undefined
  try {
    const service = ctx.get('progressAnchor') as { get?(sessionId: string): any } | undefined | null
    if (service && typeof service.get === 'function') {
      readAnchor = (sid) => service.get!(sid)
    }
  } catch {
    readAnchor = undefined
  }
  ;(ctx as unknown as {
    inject?: (deps: string[], cb: (scope: Context) => void) => void
  }).inject?.(['commands'], (scope) => {
    registerSessionsCommand(scope, { list: () => listSessions(runtime), readAnchor })
  })

  // ── 管家子域路由（只在有 web 面的装配注册；provider 不走这条）。
  if (webReady) ctx.effect(() => webServer.register({
    kind: 'prefix',
    path: STEWARD_API_PREFIX,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (!isTrustedApiRequest(req, webRuntime.trustedHosts)) {
        writeJson(res, 403, { ok: false, error: 'forbidden' })
        return
      }
      if (req.method !== 'POST') {
        writeJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
      const prefix = `${STEWARD_API_PREFIX}/`
      const method = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : undefined
      if (method === undefined || method === '' || method.includes('/')) {
        writeJson(res, 404, { ok: false, error: `unknown manage-session API method` })
        return
      }
      try {
        const payload = await readJsonBody(req)
        // SSE 走单独分支：它写的是流，不是一次性 JSON（且 handleMethod 返回 JSON）。
        if (method === 'session-catalog-stream') {
          await serveCatalogStream(req, res, payload, runtime)
          return
        }
        writeJson(res, 200, await handleMethod(method, payload, runtime))
      } catch (err) {
        // 显式失败：任何未识别方法/异常都返回错误，绝不静默。
        writeJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    },
  }), 'dsh-manage-session: /manage-session/api route')
}
