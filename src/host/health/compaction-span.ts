/**
 * compaction 区间门（`compaction-span`）与区间改写。
 *
 * ## 这条不变量是什么
 *
 * 会话格式 v4 要求 `compaction/prune` / `compaction/summary` 的
 * `shadowedRange` + `shadowedSeqs` **逐字**等于事件当时「当前 surface」上的那一段：
 * 宿主 `assertReleasedV4Relationships` → `span()` 的判据是
 * `isDeepStrictEqual(surface.slice(startIdx, endIdx + 1), shadowedSeqs)`，
 * 不满足即 `SessionFormatError: <type> shadowedSeqs do not name an exact current
 * surface span`，整份会话**无法加载**（历史面板显示「历史加载失败」）。
 *
 * ## 为什么会坏（实测语料 911 份中 8 份，2026-12-21）
 *
 * 生产者先算好一段 surface 快照、再落 `compaction/prune`；两次写入之间 surface
 * 变了（同一个 step 里插进来 steering 的 `user/message`、runtime-context 快照，
 * 或上一次 compaction 的替换节点顶掉了原节点），落盘的 `shadowedSeqs` 就成了
 * 过期快照。观测到的两种形态：
 * - **漏**：区间里多了记录中没有的节点（被后续折叠过）；
 * - **错位**：`shadowedRange.start` 已经不在 surface 上（被更早的替换 shadow 掉）。
 *
 * 判据口径必须与宿主一致：宿主 v4 校验用**已安装**事件类型集合（`KNOWN_SESSION_EVENT_TYPES`），
 * 不是 v3 发布集。用错集合会把 125 份健康日志误判成坏（实测），因此本门重放的 surface
 * 语义刻意与「缺省标记即 append」一致，并用真实语料交叉核对过 0 误报 / 0 漏报。
 *
 * ## 处置原则
 *
 * 只把 **`shadowedRange` / `shadowedSeqs` 两个字段**改写成「事件当时真实存在的那一段
 * surface」，其余字节原样保留；改写前整文件备份，改写后**重新解码复验**，复验不过
 * 立即回滚。区间只增不减地覆盖同一批节点（或按仍在 surface 上的记录节点收窄），
 * 不新造、不删除任何会话内容。
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { DecodedEvent, SessionLogRead } from './decode.ts'
import { decodeSessionLogFile } from './decode.ts'
import { readZstdLogText, rewriteZstdLogLines, splitLogLines } from './log-rewrite.ts'
import type { GateLevel } from './gates.ts'

/** 可进入 surface 的事件类型（与宿主 `SURFACE_TYPES` 一致）。 */
const SURFACE_TYPES: ReadonlySet<string> = new Set([
  'system/message',
  'user/message',
  'developer/message',
  'assistant/message',
  'tool/result',
])

/** 带区间记录的事件类型。 */
const SPAN_EVENT_TYPES: ReadonlySet<string> = new Set(['compaction/prune', 'compaction/summary'])

/** 备份后缀：清理工具可据此识别「本次改写前的副本」。 */
export const COMPACTION_SPAN_BACKUP_SUFFIX = '.pre-compactionspan-'

/** 一条记录的区间事实。 */
interface SpanRecord {
  start: number
  end: number
  seqs: number[]
}

/** 读出一条 compaction 事件的区间记录；字段缺失/形态不符返回 undefined。 */
function readSpanRecord(event: DecodedEvent): SpanRecord | undefined {
  const data = event.data as { shadowedRange?: unknown; shadowedSeqs?: unknown } | undefined
  if (data === undefined) return undefined
  const range = data.shadowedRange as { start?: unknown; end?: unknown } | undefined
  const seqs = data.shadowedSeqs
  if (typeof range !== 'object' || range === null || !Array.isArray(seqs)) return undefined
  const start = range.start
  const end = range.end
  if (typeof start !== 'number' || typeof end !== 'number') return undefined
  if (!seqs.every(seq => typeof seq === 'number' && Number.isSafeInteger(seq))) return undefined
  return { start, end, seqs: seqs as number[] }
}

/** 读出事件的替换区间（非替换返回 undefined）。 */
function readReplaceOp(event: DecodedEvent): { startSeq: number; endSeq: number } | undefined {
  const op = event.surfaceOp as unknown
  if (typeof op !== 'object' || op === null) return undefined
  const record = op as { startSeq?: unknown; endSeq?: unknown }
  if (typeof record.startSeq !== 'number' || typeof record.endSeq !== 'number') return undefined
  return { startSeq: record.startSeq, endSeq: record.endSeq }
}

/** 一条不可修的区间问题（如实上报，绝不静默跳过）。 */
export interface SpanUnrepairable {
  seq: number
  why: string
}

/** 一条可修的区间问题与它的改写计划。 */
export interface SpanOffender {
  seq: number
  type: 'compaction/prune' | 'compaction/summary'
  recordedRange: { start: number; end: number }
  recordedSeqs: number[]
  /** 事件当时真实的 surface 片段；区间本身已不在 surface 上时为 null。 */
  actualSeqs: number[] | null
  repairedRange: { start: number; end: number }
  repairedSeqs: number[]
  /** 记录里漏掉、但当时仍在 surface 上的节点（「漏」形态的诊断）。 */
  addedSeqs: number[]
  /** 记录里有、但当时已不在 surface 上的节点（「错位」形态的诊断）。 */
  droppedSeqs: number[]
}

/** 一个会话的区间事实。 */
export interface CompactionSpanFacts {
  /** 带区间记录的事件总数（分母：没有它不是「没问题」，是「无从判定」）。 */
  spanEvents: number
  /** 可修的问题（按事件顺序）。 */
  offenders: SpanOffender[]
  /** 不可修的问题（区间两端在 surface 上都找不到、或缺字段）。 */
  unrepairable: SpanUnrepairable[]
  /** surface 折叠遇到结构性损坏（替换区间不在 surface 上）时的说明。 */
  foldError?: string
  /** 日志 header 的格式代次。 */
  headerVersion?: number
}

/**
 * 重放 surface 并核对每条区间记录（只读）。
 *
 * 折叠规则与宿主一致：append 入尾部；replace 把 `[startSeq, endSeq]` 这一段
 * 原位替换为一个节点。折叠本身坏了（替换区间不在 surface 上）说明日志坏在别处，
 * 本门**不再给出改写计划**——否则会拿一个自己也对不上的 surface 去改历史。
 * @param log - 已解码的日志。
 */
export function readCompactionSpanFacts(log: SessionLogRead): CompactionSpanFacts {
  const surface: number[] = []
  let protectedHead: number | undefined
  const offenders: SpanOffender[] = []
  const unrepairable: SpanUnrepairable[] = []
  let spanEvents = 0
  let foldError: string | undefined
  const headerVersion = typeof log.header?.['version'] === 'number' ? log.header['version'] as number : undefined

  for (const event of log.events) {
    if (SURFACE_TYPES.has(event.type)) {
      const replace = readReplaceOp(event)
      if (replace === undefined) {
        // append：首次进入 surface 的 system/message 是受保护的头。
        if (event.type === 'system/message' && surface.length === 0 && protectedHead === undefined) {
          protectedHead = event.seq
        }
        surface.push(event.seq)
      } else {
        const first = surface.indexOf(replace.startSeq)
        const last = surface.indexOf(replace.endSeq)
        if (first < 0 || last < first) {
          foldError ??= `seq ${event.seq} 的替换区间 ${replace.startSeq}-${replace.endSeq} 不在当前 surface 上`
        } else {
          const removed = surface.slice(first, last + 1)
          if (protectedHead !== undefined && removed.includes(protectedHead)) protectedHead = event.seq
          surface.splice(first, removed.length, event.seq)
        }
      }
    }
    if (!SPAN_EVENT_TYPES.has(event.type)) continue
    spanEvents += 1
    const record = readSpanRecord(event)
    if (record === undefined) {
      unrepairable.push({ seq: event.seq, why: '缺少可读的 shadowedRange / shadowedSeqs' })
      continue
    }
    const startIdx = surface.indexOf(record.start)
    const endIdx = surface.indexOf(record.end)
    const actual = startIdx < 0 || endIdx < startIdx ? null : surface.slice(startIdx, endIdx + 1)
    const matches = actual !== null && actual.length === record.seqs.length
      && actual.every((seq, index) => seq === record.seqs[index])
    if (matches) continue

    const plan = planSpan(surface, record)
    if (plan === undefined) {
      unrepairable.push({
        seq: event.seq,
        why: `区间 ${record.start}-${record.end} 的两个端点都不在当前 surface 上，记录里的节点也只剩 ${
          record.seqs.filter(seq => surface.includes(seq)).length} 个可见`,
      })
      continue
    }
    if (protectedHead !== undefined && plan.seqs.includes(protectedHead)) {
      unrepairable.push({ seq: event.seq, why: `改写后会 shadow 受保护的 system 首消息（seq ${protectedHead}）` })
      continue
    }
    const added = plan.seqs.filter(seq => !record.seqs.includes(seq))
    const dropped = record.seqs.filter(seq => !plan.seqs.includes(seq))
    offenders.push({
      seq: event.seq,
      type: event.type as SpanOffender['type'],
      recordedRange: { start: record.start, end: record.end },
      recordedSeqs: record.seqs,
      actualSeqs: actual,
      repairedRange: { start: plan.start, end: plan.end },
      repairedSeqs: plan.seqs,
      addedSeqs: added,
      droppedSeqs: dropped,
    })
  }

  return {
    spanEvents,
    offenders,
    unrepairable,
    ...(foldError === undefined ? {} : { foldError }),
    ...(headerVersion === undefined ? {} : { headerVersion }),
  }
}

/**
 * 给一条错位记录找**当前 surface 上真实存在**的区间。
 *
 * 优先保住原声明的范围（两端都还在时直接取整段）；某一端已被更早的替换顶掉时，
 * 用「记录里仍在 surface 上的首/末节点」重新定位，并取这两点之间的**完整**片段
 * （中间漏掉的节点必须补上，否则仍然不是一段）。
 */
function planSpan(surface: readonly number[], record: SpanRecord): { start: number; end: number; seqs: number[] } | undefined {
  const startIdx = surface.indexOf(record.start)
  const endIdx = surface.indexOf(record.end)
  if (startIdx >= 0 && endIdx >= startIdx) {
    const seqs = surface.slice(startIdx, endIdx + 1)
    return seqs.length === 0 ? undefined : { start: record.start, end: record.end, seqs }
  }
  const present = record.seqs.filter(seq => surface.includes(seq))
  if (present.length === 0) return undefined
  const firstIdx = surface.indexOf(present[0] as number)
  const lastIdx = surface.indexOf(present[present.length - 1] as number)
  if (firstIdx < 0 || lastIdx < firstIdx) return undefined
  const seqs = surface.slice(firstIdx, lastIdx + 1)
  return { start: seqs[0] as number, end: seqs[seqs.length - 1] as number, seqs }
}

/** 门结果（与 gates.ts 的形状一致；此处独立定义避免循环依赖）。 */
export interface CompactionSpanGate {
  id: 'compaction-span'
  level: GateLevel
  evidence: string
  detail?: Record<string, unknown>
}

/**
 * gate 6：compaction 区间是否还能被宿主接受。
 *
 * 档位判据：
 * - 有可修/不可修问题且 header.version ≥ 4 → `fail`（宿主加载直接失败，属硬损坏）；
 * - 有可修问题但 header.version < 4 → `warn`：v3 及更早线由宿主 v3→v4 迁移负责，
 *   本插件不越权改写（与 source-kind 的版本线策略一致）；
 * - 区间全部核对通过 → `ok`；日志里没有区间记录 → `ok`（0 条，无需核对）；
 * - 日志读不出（解码失败）或无日志 → `skipped`（无从判定）。
 * @param facts - 区间事实；undefined 表示没有日志。
 */
export function gateCompactionSpan(facts: CompactionSpanFacts | undefined): CompactionSpanGate {
  if (facts === undefined) {
    return { id: 'compaction-span', level: 'skipped', evidence: '未提供日志读取结果，本门无从判定' }
  }
  const version = facts.headerVersion
  const detail = {
    headerVersion: version,
    spanEvents: facts.spanEvents,
    offenders: facts.offenders.map(entry => ({
      seq: entry.seq,
      type: entry.type,
      recordedRange: entry.recordedRange,
      repairedRange: entry.repairedRange,
      added: entry.addedSeqs.length,
      dropped: entry.droppedSeqs.length,
    })),
    unrepairable: facts.unrepairable,
    ...(facts.foldError === undefined ? {} : { foldError: facts.foldError }),
  }
  if (facts.foldError !== undefined) {
    return {
      id: 'compaction-span',
      level: 'skipped',
      evidence: `surface 折叠已被更早的结构损坏打断（${facts.foldError}），本门无从核对区间`,
      detail,
    }
  }
  if (facts.offenders.length === 0 && facts.unrepairable.length === 0) {
    return {
      id: 'compaction-span',
      level: 'ok',
      evidence: facts.spanEvents === 0
        ? '日志内没有 compaction/prune|summary 区间记录，无需核对'
        : `${facts.spanEvents} 条 compaction 区间记录均等于事件当时的 surface 片段`,
      detail,
    }
  }
  const first = facts.offenders[0] ?? facts.unrepairable[0]
  const fixable = facts.offenders.length
  const unfixable = facts.unrepairable.length
  const evidence = `${fixable + unfixable} 条 compaction 区间记录不等于事件当时的 surface 片段` +
    `（首条 seq ${first?.seq ?? '?'}：${'recordedRange' in (first ?? {}) ? `${(first as SpanOffender).recordedRange.start}-${(first as SpanOffender).recordedRange.end}` : '字段缺失'}）` +
    `；可改写 ${fixable} 条、不可改写 ${unfixable} 条。宿主加载该会话会直接报 ` +
    '"shadowedSeqs do not name an exact current surface span"'
  if (version !== undefined && version < 4) {
    return {
      id: 'compaction-span',
      level: 'warn',
      evidence: `格式代次 v${version}：${evidence}；该代次的迁移由宿主负责，本插件不改写`,
      detail,
    }
  }
  return { id: 'compaction-span', level: 'fail', evidence, detail }
}

/** 一次区间改写的处置结果。 */
export interface CompactionSpanRepairOutcome {
  ok: boolean
  sessionId: string
  path: string
  /** 改写前的完整副本（ok 且确有改写时必有）。 */
  backup?: string
  /** 改写的区间记录条数。 */
  repaired?: number
  /** 改写的明细（seq / 原区间 / 新区间）。 */
  entries?: { seq: number; type: string; from: string; to: string }[]
  /** 不可改写的记录（如实上报；有它时本次拒绝执行）。 */
  unrepairable?: SpanUnrepairable[]
  /** 复验结论：'ok' 表示改写后解码再核对已无区间问题。 */
  verify?: 'ok' | 'failed'
  error?: string
}

/**
 * 改写一个会话日志里的错位区间记录（v4 线专用；先备份、改后复验、不过即回滚）。
 *
 * 执行闸（任一不满足即拒绝，不写盘）：
 * 1. 当前代是 zstd 产物；
 * 2. 日志可整体解码（无问题清单、无撕裂尾帧）；
 * 3. header.version ≥ 4（v3 及更早由宿主迁移负责）；
 * 4. surface 折叠本身没坏；
 * 5. 没有「不可改写」的记录（有其他结构损坏时不改半份）。
 * @param sessionId - 会话 id（用于结果标注）。
 * @param logPath - 当前代日志路径。
 * @param log - 已解码的日志（复用体检结果）。
 * @param dshHome - DSH home（备份不依赖它，参数与其它处置保持一致）。
 * @param now - 时间源（备份后缀，测试可控）。
 */
export function repairCompactionSpan(
  sessionId: string,
  logPath: string,
  log: SessionLogRead,
  dshHome?: string,
  now: () => number = Date.now,
): CompactionSpanRepairOutcome {
  void dshHome
  const failure = (error: string): CompactionSpanRepairOutcome => ({ ok: false, sessionId, path: logPath, error })
  if (!logPath.endsWith('.zstd')) return failure(`非 zstd 产物，拒绝处理：${logPath}`)
  if (log.issues.length > 0) return failure(`日志存在 ${log.issues.length} 条完整性问题，拒绝改写（先解决 log-integrity 门）`)
  if (log.tornStart !== undefined) return failure('存在撕裂尾帧，拒绝改写（先让宿主完成提交）')
  const version = typeof log.header?.['version'] === 'number' ? log.header['version'] as number : undefined
  if (version === undefined) return failure('日志 header 无 version 字段，无法确认格式代次线，拒绝改写')
  if (version < 4) return failure(`格式代次 v${version}：该线由宿主迁移负责，本插件不改写（防过度操作）`)

  const facts = readCompactionSpanFacts(log)
  if (facts.foldError !== undefined) return failure(`surface 折叠已被更早的结构损坏打断：${facts.foldError}`)
  if (facts.unrepairable.length > 0) {
    return {
      ...failure(`存在 ${facts.unrepairable.length} 条不可改写的记录（首条 seq ${facts.unrepairable[0]?.seq}：${facts.unrepairable[0]?.why}），本次不改写`),
      unrepairable: facts.unrepairable,
    }
  }
  if (facts.offenders.length === 0) {
    return { ok: true, sessionId, path: logPath, repaired: 0, entries: [], verify: 'ok' }
  }

  let lines: string[]
  try {
    lines = splitLogLines(readZstdLogText(logPath))
  } catch (err) {
    return failure(`读取日志失败：${String(err instanceof Error ? err.message : err)}`)
  }
  const plans = new Map(facts.offenders.map(entry => [entry.seq, entry]))
  const entries: { seq: number; type: string; from: string; to: string }[] = []
  let changed = 0
  const rewritten = lines.map((line, index) => {
    if (index === 0) return line
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return line // 非法行交给 log-integrity 门报，这里不添乱
    }
    if (typeof parsed !== 'object' || parsed === null) return line
    const record = parsed as Record<string, unknown> & { seq?: unknown; data?: unknown }
    const plan = typeof record.seq === 'number' ? plans.get(record.seq) : undefined
    if (plan === undefined) return line
    const data = record.data
    if (typeof data !== 'object' || data === null) return line
    const nextData = { ...(data as Record<string, unknown>) }
    nextData['shadowedRange'] = { start: plan.repairedRange.start, end: plan.repairedRange.end }
    nextData['shadowedSeqs'] = [...plan.repairedSeqs]
    changed += 1
    entries.push({
      seq: plan.seq,
      type: plan.type,
      from: `${plan.recordedRange.start}-${plan.recordedRange.end}（${plan.recordedSeqs.length} 节点）`,
      to: `${plan.repairedRange.start}-${plan.repairedRange.end}（${plan.repairedSeqs.length} 节点）`,
    })
    return JSON.stringify({ ...record, data: nextData })
  })
  if (changed === 0) {
    return failure('磁盘上的记录与解码结果不一致（未匹配到任何区间行），拒绝改写')
  }

  let backup: string
  try {
    const result = rewriteZstdLogLines(logPath, rewritten, COMPACTION_SPAN_BACKUP_SUFFIX, now)
    backup = result.backup
  } catch (err) {
    return failure(`改写落盘失败（原文件未动）：${String(err instanceof Error ? err.message : err)}`)
  }

  // 复验：重新解码磁盘产物，用同一个判据再核对一次。不过就回滚——不能把
  // 「写完了但宿主仍然拒收」当成成功上报。
  const after = decodeSessionLogFile(logPath)
  const afterFacts = readCompactionSpanFacts(after)
  const verified = after.issues.length === 0
    && afterFacts.foldError === undefined
    && afterFacts.offenders.length === 0
    && afterFacts.unrepairable.length === 0
  if (!verified) {
    try {
      // 回滚用原始字节整体回写（备份就是改写前的完整副本）。
      restoreFromBackup(logPath, backup)
    } catch { /* 回滚失败时备份仍在，下面如实报错并给出备份路径 */ }
    return {
      ...failure(`改写后复验未通过（已从备份回滚，备份：${backup}）`),
      backup,
      repaired: 0,
      entries,
      unrepairable: afterFacts.unrepairable,
      verify: 'failed',
    }
  }

  return {
    ok: true,
    sessionId,
    path: logPath,
    backup,
    repaired: changed,
    entries,
    verify: 'ok',
  }
}

/** 原子回滚：备份字节写临时文件后 rename 覆盖目标（不留半成品）。 */
function restoreFromBackup(target: string, backup: string): void {
  const tmp = `${target}.rollback-tmp`
  writeFileSync(tmp, readFileSync(backup))
  renameSync(tmp, target)
}
