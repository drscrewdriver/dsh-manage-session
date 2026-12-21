/**
 * compaction-span 门与区间改写的测试。
 *
 * 锁住的不变量（宿主判据原样）：`compaction/prune|summary` 的 `shadowedSeqs`
 * 必须**逐字**等于事件当时「当前 surface」的那一段，否则整份会话无法加载
 * （`SessionFormatError: shadowedSeqs do not name an exact current surface span`）。
 *
 * 因此这里断言四件事：
 * 1. 两种坏形态都被识别（区间里漏了可见节点 / 声明的 start 已被更早替换顶掉）；
 * 2. 改写只动区间两个字段，其余行**逐字节不变**；
 * 3. 改写后重新解码复验通过，且首帧仍是 header 独帧（宿主读路径硬要求）；
 * 4. 红线闸（撕裂/问题清单/v3/存在不可修记录）一律拒绝改写。
 */
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decodeSessionLogFile, scanZstdFrames } from '../src/host/health/decode.ts'
import { encodeZstdLogFrames, readZstdLogText } from '../src/host/health/log-rewrite.ts'
import {
  COMPACTION_SPAN_BACKUP_SUFFIX,
  gateCompactionSpan,
  readCompactionSpanFacts,
  repairCompactionSpan,
} from '../src/host/health/compaction-span.ts'
import { migrateSessionSourceKind } from '../src/host/health/source-kind.ts'

const require = createRequire(import.meta.url)

let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'steward-compaction-span-'))
})
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

type Row = Record<string, unknown>

function header(version = 4): Row {
  return { type: 'session', version, id: 'session-test', createdAt: 1, isSeeded: false, delegationDepth: 0 }
}

/** 一个 surface 追加节点（seq 由调用方保证递增且等于行号）。 */
function surfaceRow(seq: number, type: string, surfaceOp: 'append' | { op: 'replace'; startSeq: number; endSeq: number }, extra: Row = {}): Row {
  return { seq, time: seq + 1, type, surfaceOp, ...extra }
}

function pruneRow(seq: number, start: number, end: number, seqs: number[], data: Row = {}): Row {
  return {
    seq,
    time: seq + 1,
    type: 'compaction/prune',
    data: { shadowedRange: { start, end }, shadowedSeqs: seqs, shadowedTokenCount: 100, ...data },
  }
}

/** 写一份日志文件（首帧 header 独帧、其余一帧），返回路径。 */
function writeLog(name: string, rows: Row[]): string {
  const path = join(dir, name)
  const headerLine = JSON.stringify(rows[0])
  writeFileSync(path, encodeZstdLogFrames(headerLine, rows.slice(1).map(row => JSON.stringify(row))))
  return path
}

/**
 * 「漏」形态：surface 是 [1,2,3,4,5]，prune 声明 2..5 却漏掉仍可见的 4。
 * 「错位」形态在同一条日志里由 seq 7 的替换 + seq 8 的 prune 制造。
 */
function wideningRows(): Row[] {
  return [
    header(),
    surfaceRow(0, 'permission/preset', 'append'),
    surfaceRow(1, 'system/message', 'append', { data: { message: { role: 'system', content: [] } } }),
    surfaceRow(2, 'user/message', 'append', { data: { message: { role: 'user', content: [] } } }),
    surfaceRow(3, 'assistant/message', 'append', { data: { message: { role: 'assistant', content: [] } } }),
    surfaceRow(4, 'user/message', 'append', { data: { message: { role: 'user', content: [] } } }),
    surfaceRow(5, 'tool/result', 'append', { data: { message: { role: 'tool', content: [] } } }),
    pruneRow(6, 2, 5, [2, 3, 5]),
  ]
}

function narrowingRows(): Row[] {
  return [
    header(),
    surfaceRow(0, 'permission/preset', 'append'),
    surfaceRow(1, 'system/message', 'append', { data: { message: { role: 'system', content: [] } } }),
    surfaceRow(2, 'user/message', 'append', { data: { message: { role: 'user', content: [] } } }),
    surfaceRow(3, 'assistant/message', 'append', { data: { message: { role: 'assistant', content: [] } } }),
    surfaceRow(4, 'tool/result', 'append', { data: { message: { role: 'tool', content: [] } } }),
    // seq 5 把 seq 2 顶掉：surface 变成 [1,5,3,4]。
    surfaceRow(5, 'user/message', { op: 'replace', startSeq: 2, endSeq: 2 }, {
      sourceEventSeqs: [2],
      data: { message: { role: 'user', content: [] } },
    }),
    // 声明的 start（2）已不在 surface 上；记录里 3、4 仍在。
    pruneRow(6, 2, 4, [2, 3, 4]),
  ]
}

describe('readCompactionSpanFacts：两种坏形态', () => {
  it('「漏」→ 计划把区间补齐到真实的 surface 片段', () => {
    const log = decodeSessionLogFile(writeLog('widen.jsonl.zstd', wideningRows()))
    const facts = readCompactionSpanFacts(log)
    expect(facts.offenders).toHaveLength(1)
    const offender = facts.offenders[0]!
    expect(offender.seq).toBe(6)
    expect(offender.recordedSeqs).toEqual([2, 3, 5])
    expect(offender.actualSeqs).toEqual([2, 3, 4, 5])
    expect(offender.addedSeqs).toEqual([4])
    expect(offender.droppedSeqs).toEqual([])
    expect(offender.repairedRange).toEqual({ start: 2, end: 5 })
    expect(offender.repairedSeqs).toEqual([2, 3, 4, 5])
    expect(facts.unrepairable).toHaveLength(0)
  })

  it('「错位」→ 计划收窄到仍在 surface 上的那段（并如实报告被顶掉的节点）', () => {
    const log = decodeSessionLogFile(writeLog('narrow.jsonl.zstd', narrowingRows()))
    const facts = readCompactionSpanFacts(log)
    expect(facts.offenders).toHaveLength(1)
    const offender = facts.offenders[0]!
    expect(offender.actualSeqs).toBeNull()
    expect(offender.repairedRange).toEqual({ start: 3, end: 4 })
    expect(offender.repairedSeqs).toEqual([3, 4])
    expect(offender.droppedSeqs).toEqual([2])
    expect(offender.addedSeqs).toEqual([])
  })

  it('区间两端都找不到、记录里也没有可见节点 → 归入不可修（不猜）', () => {
    const rows = narrowingRows()
    rows.push(pruneRow(7, 2, 2, [2]))
    const log = decodeSessionLogFile(writeLog('unrepairable.jsonl.zstd', rows))
    const facts = readCompactionSpanFacts(log)
    expect(facts.unrepairable.map(entry => entry.seq)).toEqual([7])
  })

  it('区间正确时不产生问题（避免把好日志判成坏）', () => {
    const rows = wideningRows()
    rows[7] = pruneRow(6, 2, 5, [2, 3, 4, 5])
    const facts = readCompactionSpanFacts(decodeSessionLogFile(writeLog('clean.jsonl.zstd', rows)))
    expect(facts.offenders).toHaveLength(0)
    expect(facts.unrepairable).toHaveLength(0)
    expect(gateCompactionSpan(facts).level).toBe('ok')
  })
})

describe('gateCompactionSpan：档位', () => {
  it('v4 + 区间错位 → fail（宿主拒收，属硬损坏）', () => {
    const facts = readCompactionSpanFacts(decodeSessionLogFile(writeLog('gate-v4.jsonl.zstd', wideningRows())))
    const gate = gateCompactionSpan(facts)
    expect(gate.level).toBe('fail')
    expect(gate.evidence).toContain('shadowedSeqs do not name an exact current surface span')
    expect(gate.evidence).toContain('可改写 1 条')
  })

  it('v3 + 区间错位 → warn（该线由宿主迁移负责，本插件不越权改写）', () => {
    const rows = wideningRows()
    rows[0] = header(3)
    const facts = readCompactionSpanFacts(decodeSessionLogFile(writeLog('gate-v3.jsonl.zstd', rows)))
    const gate = gateCompactionSpan(facts)
    expect(gate.level).toBe('warn')
    expect(gate.evidence).toContain('v3')
  })

  it('没有日志 → skipped（无从判定，不是 ok）', () => {
    expect(gateCompactionSpan(undefined).level).toBe('skipped')
  })

  it('区间记录 0 条 → ok 且写明无需核对', () => {
    const rows = [header(), surfaceRow(0, 'permission/preset', 'append')]
    const facts = readCompactionSpanFacts(decodeSessionLogFile(writeLog('gate-none.jsonl.zstd', rows)))
    const gate = gateCompactionSpan(facts)
    expect(gate.level).toBe('ok')
    expect(gate.evidence).toContain('无需核对')
  })
})

describe('repairCompactionSpan：改写 + 备份 + 复验', () => {
  it('只改区间两个字段，其余行逐字节不变；改后复验通过且首帧仍是 header 独帧', () => {
    const path = writeLog('repair-ok.jsonl.zstd', wideningRows())
    const beforeText = readFileSync(path)
    const log = decodeSessionLogFile(path)
    const outcome = repairCompactionSpan('session-test', path, log, undefined, () => 777)
    expect(outcome.ok).toBe(true)
    expect(outcome.repaired).toBe(1)
    expect(outcome.verify).toBe('ok')
    expect(outcome.backup?.endsWith(`${COMPACTION_SPAN_BACKUP_SUFFIX}777`)).toBe(true)
    // 备份是改写前的完整副本（字节级）。
    expect(readFileSync(outcome.backup!).equals(beforeText)).toBe(true)

    // 改后：门转 ok，磁盘上的区间就是真实的 surface 片段。
    const after = decodeSessionLogFile(path)
    expect(after.issues).toHaveLength(0)
    expect(readCompactionSpanFacts(after).offenders).toHaveLength(0)
    const pruneLine = after.events.find(event => event.seq === 6)
    expect(pruneLine?.data?.['shadowedSeqs']).toEqual([2, 3, 4, 5])

    // 首帧必须是 header 独帧（宿主 assertIndependentHeaderFrame 的硬要求）。
    const bytes = readFileSync(path)
    const { frames } = scanZstdFrames(bytes)
    const zlib = require('node:zlib') as typeof import('node:zlib')
    const firstPlain = zlib.zstdDecompressSync(bytes.subarray(frames[0]!.start, frames[0]!.end)).toString('utf8')
    expect(firstPlain).toBe(`${JSON.stringify(header())}\n`)

    // 行级差异必须恰好一行（就是那条 prune）：其余行逐字节原样，不做无谓重序列化。
    const beforeLines = readZstdLogText(path === undefined ? '' : outcome.backup!)
      .split('\n')
      .filter(line => line !== '')
    const afterLines = readZstdLogText(path).split('\n').filter(line => line !== '')
    expect(afterLines).toHaveLength(beforeLines.length)
    const changed = afterLines.filter((line, index) => line !== beforeLines[index])
    expect(changed).toHaveLength(1)
    expect(JSON.parse(changed[0] as string)).toMatchObject({ seq: 6, type: 'compaction/prune' })
  })

  it('没有可改写记录 → ok 且 repaired=0、不写盘', () => {
    const rows = wideningRows()
    rows[7] = pruneRow(6, 2, 5, [2, 3, 4, 5])
    const path = writeLog('repair-none.jsonl.zstd', rows)
    const before = readFileSync(path)
    const outcome = repairCompactionSpan('session-test', path, decodeSessionLogFile(path))
    expect(outcome.ok).toBe(true)
    expect(outcome.repaired).toBe(0)
    expect(readFileSync(path).equals(before)).toBe(true)
  })
})

describe('repairCompactionSpan：红线闸一律拒绝', () => {
  it('日志有完整性问题 → 拒绝（先解决 log-integrity）', () => {
    const path = writeLog('refuse-issues.jsonl.zstd', wideningRows())
    const log = decodeSessionLogFile(path)
    log.issues.push({ line: 2, why: 'seq gap (expected 1, got 9)' })
    const outcome = repairCompactionSpan('session-test', path, log)
    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('完整性问题')
  })

  it('撕裂尾帧 → 拒绝', () => {
    const path = writeLog('refuse-torn.jsonl.zstd', wideningRows())
    const log = decodeSessionLogFile(path)
    const outcome = repairCompactionSpan('session-test', path, { ...log, tornStart: 10 })
    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('撕裂尾帧')
  })

  it('v3 日志 → 拒绝（宿主迁移负责，防过度操作）', () => {
    const rows = wideningRows()
    rows[0] = header(3)
    const path = writeLog('refuse-v3.jsonl.zstd', rows)
    const outcome = repairCompactionSpan('session-test', path, decodeSessionLogFile(path))
    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('v3')
  })

  it('存在不可修记录 → 整体拒绝（不写半份）', () => {
    const rows = narrowingRows()
    rows.push(pruneRow(7, 2, 2, [2]))
    const path = writeLog('refuse-unrepairable.jsonl.zstd', rows)
    const before = readFileSync(path)
    const outcome = repairCompactionSpan('session-test', path, decodeSessionLogFile(path))
    expect(outcome.ok).toBe(false)
    expect(outcome.unrepairable).toHaveLength(1)
    expect(outcome.backup).toBeUndefined()
    expect(readFileSync(path).equals(before)).toBe(true)
  })

  it('非 zstd 产物 → 拒绝', () => {
    const outcome = repairCompactionSpan('session-test', join(dir, 'session.jsonl'), decodeSessionLogFile(writeLog('plain-ish.jsonl.zstd', wideningRows())))
    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('非 zstd')
  })
})

describe('署名转换的帧回归（共享底座）', () => {
  it('migrateSessionSourceKind 写出的首帧同样是 header 独帧', () => {
    const rows = [
      header(),
      surfaceRow(0, 'assistant/message', 'append', {
        data: { message: { role: 'assistant', content: [], source: { kind: 'plugin', plugin: 'memory' } } },
      }),
    ]
    const path = writeLog('source-migrate-frames.jsonl.zstd', rows)
    const outcome = migrateSessionSourceKind('session-test', path, decodeSessionLogFile(path), undefined, () => 999)
    expect(outcome.ok).toBe(true)
    expect(outcome.changedRows).toBe(1)
    expect(existsSync(`${path}.pre-sourcemigrate-999`)).toBe(true)
    const bytes = readFileSync(path)
    const { frames } = scanZstdFrames(bytes)
    const zlib = require('node:zlib') as typeof import('node:zlib')
    const firstPlain = zlib.zstdDecompressSync(bytes.subarray(frames[0]!.start, frames[0]!.end)).toString('utf8')
    expect(firstPlain.endsWith('\n')).toBe(true)
    expect(firstPlain.trimEnd().split('\n')).toHaveLength(1)
    // 改写后的署名是 producer-owned kind，其余字段保留。
    const after = decodeSessionLogFile(path)
    const message = (after.events[0]?.data as { message?: { source?: Record<string, unknown> } }).message
    expect(message?.source).toEqual({ kind: 'plugin:memory' })
  })
})
