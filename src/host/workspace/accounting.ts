/**
 * 移动会话后的**工区记账同步**（issue #7）。
 *
 * **为什么搬完日志还不够**：宿主 `WorkspaceRegistry` 的成员判定不是「header 里写了
 * cwd 就算数」，而是「`record.sessionIds` 里、且**能通过 cwd 校验**的项」
 * （`get sessionIds() { return this.record.sessionIds.filter(id =>
 * host.candidateMatches(id, this.record.path)) }`）。校验读的是**索引里的 canonical
 * 路径**（`sessionPaths`），不是 header 原文。于是只改日志 cwd 的结果是：
 * 目标工区按 cwd 校验把它过滤掉（看起来「消失/未分组」），源工区仍留着那条记账。
 *
 * **为什么不能手改 `workspace.json`**：宿主把工区表与索引都缓存在内存里，写文件既
 * 不即时、又会在下一次 `mutate` 被内存快照盖回去。正确做法是走宿主自己的写链
 * （`attachSession`/`detachSession` → `mutate` → `table.update`），让内存与磁盘
 * 一起更新 —— 这也是 `dsh-archive-manager` 已验证的路径。
 *
 * **为什么必须先预热**：`attachSession` 会 `readSessionHeader(id)` 校验
 * `realpath(header.cwd) === record.path`，而 `readSessionHeader` 命中 `headers`
 * 缓存就直接返回缓存值。缓存里还是移动前的 header 时，校验必然失败。
 *
 * 私有面（`sessionPaths`/`headers`/...）全部**可选**：宿主换实现时缺席即降级为
 * 文件兜底（数据正确优先，代价是需要重启 DSH）。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { editWorkspaceDocument } from '../history/archive-source.ts'

/** 宿主工区实体面（只取记账需要的成员；全部为可选，缺席即走兜底）。 */
export interface AccountingEntityFace {
  readonly id: string
  /** 实体 canonical 路径（宿主用它做 cwd 校验，不是 workspace.json 原文）。 */
  readonly path?: string
  /** alpha.1 Workspace v3: Workspace.path was removed; the main dir is on the environment. */
  readonly defaultEnvironmentId?: string
  /** 过滤后的成员（按 cwd 校验过）—— 只作兜底读数，见 {@link rawSessionIds}。 */
  readonly sessionIds: readonly string[]
  /** 原始记账槽位（宿主实体上的公开字段；读不到时退回 {@link sessionIds}）。 */
  readonly record?: { sessionIds?: readonly string[] }
  attachSession?(sessionId: string): Promise<void>
  detachSession?(sessionId: string): Promise<void>
}

/**
 * 宿主 `workspaceRegistry` 的记账面。
 *
 * 除 `list()` 外全是私有字段：宿主没有公开「改记账」的接口，而这两张索引正是
 * `attachSession` 校验的输入。**全部可选** —— 缺席时不得抛错，只能降级。
 */
export interface AccountingRegistryFace {
  readonly archivedSessionIds?: readonly string[]
  list?(): AccountingEntityFace[]
  /** 会话 id → canonical cwd。`candidateMatches` 就是拿它比对的。 */
  sessionPaths?: Map<string, string>
  /** 会话 id → header（`readSessionHeader` 的缓存）。 */
  headers?: Map<string, Record<string, unknown>>
  /** 会话 id → 不可解析原因；预热后必须删掉，否则仍被判为无效。 */
  invalidSessionPaths?: Map<string, string>
  /** cwd 目录不存在的会话；预热后必须删掉。 */
  missingSessionPaths?: Set<string>
}

/** 记账方式：走宿主写链，还是只能改文件等重启。 */
export type AccountingMode = 'host-api' | 'file-fallback'

/** 一次记账同步的结果。 */
export interface AccountingResult {
  ok: boolean
  mode: AccountingMode
  /** 顺带清掉的脏记账条数（源工区里也记着这个会话的数量；历史数据可能 >1）。 */
  healed: number
  /** true = 只改了文件，宿主内存仍是旧快照，重启 DSH 后才对得上。 */
  pendingRestart?: boolean
  /** 记账原来落在哪个工区（预热**之前**读的，之后 getter 会按新 cwd 过滤）。 */
  from?: { workspaceId: string; path?: string }
  error?: string
}

/**
 * 读实体上的**原始**记账槽位。
 *
 * 必须读 `record.sessionIds` 而不是 getter：getter 会按 cwd 校验动态过滤，预热之后
 * 就读不出「原来记在哪些工区」了。老宿主若没有 `record`，退回 getter。
 * @param entity - 宿主工区实体。
 * @returns 未过滤的会话 id 列表。
 */
export function rawSessionIds(entity: AccountingEntityFace): readonly string[] {
  const raw = entity.record?.sessionIds
  if (Array.isArray(raw)) return raw
  return entity.sessionIds
}

/** 列出全部工区；`list` 缺席或抛错时返回 undefined（= 走兜底）。 */
function safeList(registry: AccountingRegistryFace | undefined): AccountingEntityFace[] | undefined {
  if (registry === undefined || typeof registry.list !== 'function') return undefined
  try {
    const list = registry.list()
    return Array.isArray(list) ? list : undefined
  } catch {
    return undefined
  }
}

/** 把 `error` 收敛成一句话（聚合用）。 */
function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 一次移动前索引快照（回滚用）。 */
interface IndexSnapshot {
  path?: string
  hasPath: boolean
  header?: Record<string, unknown>
  hasHeader: boolean
  invalid?: string
  hasInvalid: boolean
  missing: boolean
}

/** 取索引快照。 */
function snapshotIndex(registry: AccountingRegistryFace, sessionId: string): IndexSnapshot {
  return {
    path: registry.sessionPaths?.get(sessionId),
    hasPath: registry.sessionPaths?.has(sessionId) === true,
    header: registry.headers?.get(sessionId),
    hasHeader: registry.headers?.has(sessionId) === true,
    invalid: registry.invalidSessionPaths?.get(sessionId),
    hasInvalid: registry.invalidSessionPaths?.has(sessionId) === true,
    missing: registry.missingSessionPaths?.has(sessionId) === true,
  }
}

/** 把索引还原到快照。 */
function restoreIndex(registry: AccountingRegistryFace, sessionId: string, prev: IndexSnapshot): void {
  if (prev.hasPath) registry.sessionPaths?.set(sessionId, prev.path!)
  else registry.sessionPaths?.delete(sessionId)
  if (prev.hasHeader) registry.headers?.set(sessionId, prev.header!)
  else registry.headers?.delete(sessionId)
  if (prev.hasInvalid) registry.invalidSessionPaths?.set(sessionId, prev.invalid!)
  else registry.invalidSessionPaths?.delete(sessionId)
  if (prev.missing) registry.missingSessionPaths?.add(sessionId)
  else registry.missingSessionPaths?.delete(sessionId)
}

/** 兜底路径的计数出口（`edit` 闭包里累加）。 */
interface FileFallbackTally {
  healed: number
  targetFound: boolean
}

/**
 * 兜底：直接编辑 `workspace.json`（老宿主 / 私有面改名时）。
 *
 * 从所有工区删掉该 id、目标工区头插、其余字段一律不动；写后**回读自检**
 * （全表恰好一次、且在目标工区 index 0）—— 文件是我们自己写的，不校验就等于赌。
 * @returns 结果（`pendingRestart` 恒为 true：宿主内存没被改到）。
 */
function applyAccountingToFile(input: {
  dshHome: string
  sessionId: string
  target: { id: string }
  log?: (msg: string) => void
}): AccountingResult {
  const { dshHome, sessionId, target } = input
  const file = join(dshHome, 'storages', 'workspace.json')
  const tally: FileFallbackTally = { healed: 0, targetFound: false }
  const outcome = editWorkspaceDocument(file, (document) => {
    const tables = document.tables as { workspaces?: Record<string, unknown> } | undefined
    const table = tables?.workspaces
    if (table === null || table === undefined || typeof table !== 'object') {
      throw new Error('工区表结构异常：缺少 tables.workspaces')
    }
    let changed = false
    let healed = 0
    let found = false
    for (const [id, value] of Object.entries(table)) {
      if (value === null || typeof value !== 'object') continue
      const row = value as { sessionIds?: unknown }
      const current = Array.isArray(row.sessionIds)
        ? row.sessionIds.filter((entry): entry is string => typeof entry === 'string')
        : []
      if (id === target.id) {
        found = true
        // 头插（Manual 顺序 = sessionIds 顺序），已存在则只搬到首位
        if (current[0] !== sessionId) {
          row.sessionIds = [sessionId, ...current.filter(entry => entry !== sessionId)]
          changed = true
        }
        continue
      }
      if (!current.includes(sessionId)) continue
      row.sessionIds = current.filter(entry => entry !== sessionId)
      healed += 1
      changed = true
    }
    tally.healed = healed
    tally.targetFound = found
    if (!found) throw new Error(`工区表里没有目标工区：${target.id}`)
    return changed
  }, input.log)

  if (!outcome.ok) return { ok: false, mode: 'file-fallback', healed: 0, pendingRestart: true, error: outcome.reason }

  // 写后自检：全表恰好一次、目标 index 0、其它工区已清空。
  let holders: string[]
  let head: string | undefined
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
      tables?: { workspaces?: Record<string, { sessionIds?: unknown }> }
    }
    const table = parsed.tables?.workspaces ?? {}
    holders = []
    for (const [id, row] of Object.entries(table)) {
      const ids = Array.isArray(row?.sessionIds) ? row.sessionIds.filter((x): x is string => typeof x === 'string') : []
      if (!ids.includes(sessionId)) continue
      holders.push(id)
      if (id === target.id) head = ids[0]
    }
  } catch (err) {
    return { ok: false, mode: 'file-fallback', healed: 0, pendingRestart: true, error: `记账写后回读失败：${reason(err)}` }
  }
  if (holders.length !== 1 || holders[0] !== target.id || head !== sessionId) {
    return {
      ok: false,
      mode: 'file-fallback',
      healed: tally.healed,
      pendingRestart: true,
      error: `记账写后自检失败（持有者 ${holders.join(',') || '无'}；目标首位 ${head ?? '无'}）`,
    }
  }
  input.log?.(`workspace accounting: file fallback applied (healed ${tally.healed})`)
  return { ok: true, mode: 'file-fallback', healed: tally.healed, pendingRestart: true }
}

/**
 * 把一次已落盘的移动同步进宿主工区记账（issue #7 的核心修复）。
 *
 * 主路径顺序不可调：
 *  1. **预热前**取「原来记在哪些工区」（预热后 getter 会按新 cwd 过滤）；
 *  2. 预热 `sessionPaths`/`headers` 为**目标实体的 canonical path**（不是
 *     `workspace.json` 原文 —— 宿主做的是严格相等比较）；
 *  3. `attachSession` 到目标工区，并断言确实头插成功；
 *  4. 逐个 `detachSession` 全部原始来源，并断言 raw 里确实没了；
 *  5. 断言全表该 id 恰好一次。
 *
 * 失败时按「索引 → 来源关联 → 目标关联」的顺序回滚，**来源没全部恢复前不 detach
 * 目标**，避免出现「两边都没有」。仍失败则返回 `ok:false` + 聚合错误（调用方据
 * 此把物理日志也撤回，并报不可恢复）。
 * @param input - registry 面 + dshHome + 会话 id + 目标工区 + 改写前后的 header。
 * @returns 记账结果；失败是返回值，不抛错。
 */
export async function transferAccounting(input: {
  registry: AccountingRegistryFace | undefined
  dshHome: string
  sessionId: string
  /** `path` 必须是目标实体的 canonical path（缺席时调用方退回工区表原文）。 */
  target: { id: string; path: string }
  /** 改写后的 header（`cwd` = 目标路径）。 */
  header: Record<string, unknown>
  /** 改写前的 header（索引回滚用）。 */
  previousHeader: Record<string, unknown>
  log?: (msg: string) => void
}): Promise<AccountingResult> {
  const { registry, sessionId, target } = input
  const entities = safeList(registry)
  const targetEntity = entities?.find(entity => entity.id === target.id)
    ?? entities?.find(entity => entity.path === target.path)

  // 私有面缺席 = 宿主换了实现：改文件兜底（数据正确优先，代价是重启后生效）。
  const usable = registry !== undefined
    && entities !== undefined
    && targetEntity !== undefined
    && typeof targetEntity.attachSession === 'function'
    && typeof targetEntity.detachSession === 'function'
    && registry.sessionPaths instanceof Map
    && registry.headers instanceof Map
  if (!usable) {
    input.log?.('workspace accounting: host face unavailable, falling back to workspace.json')
    return applyAccountingToFile(input)
  }

  // ① 预热前取来源：预热之后 raw 之外的读数都会被新 cwd 过滤掉
  const sources = entities!.filter(entity =>
    entity.id !== targetEntity!.id && rawSessionIds(entity).includes(sessionId))
  const prev = snapshotIndex(registry!, sessionId)
  const targetHadSession = rawSessionIds(targetEntity!).includes(sessionId)
  const detached: AccountingEntityFace[] = []

  try {
    // ② 预热：attachSession 的校验读的就是这两张索引
    registry!.sessionPaths!.set(sessionId, target.path)
    registry!.headers!.set(sessionId, { ...input.header, cwd: target.path })
    registry!.invalidSessionPaths?.delete(sessionId)
    registry!.missingSessionPaths?.delete(sessionId)

    // ③ 先挂目标：反之 attach 失败会「两边都没有」
    await targetEntity!.attachSession!(sessionId)
    if (rawSessionIds(targetEntity!)[0] !== sessionId) {
      throw new Error(`目标工区未保留会话关联（${targetEntity!.id}）`)
    }

    // ④ 再清来源（历史脏数据可能 >1 个工区都记着）
    for (const source of sources) {
      await source.detachSession!(sessionId)
      detached.push(source)
      if (rawSessionIds(source).includes(sessionId)) {
        throw new Error(`源工区未清掉会话关联（${source.id}）`)
      }
    }

    // ⑤ 全表唯一性：双记账会让宿主下次启动 fail loud
    const holders = entities!.filter(entity => rawSessionIds(entity).includes(sessionId))
    if (holders.length !== 1 || holders[0]!.id !== targetEntity!.id) {
      throw new Error(`记账不唯一（持有者：${holders.map(entity => entity.id).join(',') || '无'}）`)
    }

    return {
      ok: true,
      mode: 'host-api',
      healed: sources.length,
      ...(sources[0] === undefined ? {} : {
        from: {
          workspaceId: sources[0].id,
          ...(sources[0].path === undefined ? {} : { path: sources[0].path }),
        },
      }),
    }
  } catch (err) {
    const errors: string[] = [reason(err)]
    // 回滚 1：索引回移动前
    restoreIndex(registry!, sessionId, prev)
    // 回滚 2：已 detach 的来源逐个挂回去。挂之前把索引指回该来源 —— 物理日志已经
    // 搬走了，缓存也回滚了，若缓存为空 attach 会重扫磁盘读到新 cwd 而校验失败。
    for (const source of detached) {
      try {
        const reattachPath = source.path ?? prev.path
        if (reattachPath !== undefined) registry!.sessionPaths?.set(sessionId, reattachPath)
        registry!.headers?.set(sessionId, { ...input.previousHeader })
        await source.attachSession!(sessionId)
      } catch (reattachError) {
        errors.push(`恢复源工区 ${source.id} 失败：${reason(reattachError)}`)
      }
    }
    // 回滚 3：来源全部恢复后才 detach 目标（本来就没有则不动）
    if (errors.length === 1 && !targetHadSession) {
      try {
        await targetEntity!.detachSession!(sessionId)
      } catch (detachError) {
        errors.push(`撤销目标工区 ${targetEntity!.id} 失败：${reason(detachError)}`)
      }
    }
    if (errors.length === 1) restoreIndex(registry!, sessionId, prev)
    return { ok: false, mode: 'host-api', healed: 0, error: errors.join('；') }
  }
}
