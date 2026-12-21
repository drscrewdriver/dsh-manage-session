/**
 * 批量 compaction 区间改写（session-health-compaction-repair-batch）的回归。
 *
 * 钉住四件事：
 * 1. 一批多个坏会话逐条走同一套备份→改写→复验，坏的一个不漏、好的一个不动；
 * 2. 单条失败（不存在 / 不可改写）不连累其它会话，结果按条如实回报，ok=false；
 * 3. 已转好的会话再次提交批处理只跳过，不再产生备份、不再写盘；
 * 4. 不合法的 sessionIds 一律拒绝，不做任何写入。
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { handleMethod, type StewardRuntime } from '../src/index.ts'
import { decodeSessionLogFile } from '../src/host/health/decode.ts'
import { encodeZstdLogFrames } from '../src/host/health/log-rewrite.ts'
import { readCompactionSpanFacts } from '../src/host/health/compaction-span.ts'

type Row = Record<string, unknown>

let home = ''
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'ms-compaction-batch-'))
})
afterAll(() => {
  rmSync(home, { recursive: true, force: true })
})

function header(id: string): Row {
  return { type: 'session', version: 4, id, createdAt: 1, isSeeded: false, delegationDepth: 0 }
}

function surface(seq: number, type: string, op: 'append' | { op: 'replace'; startSeq: number; endSeq: number }, extra: Row = {}): Row {
  return { seq, time: seq + 1, type, surfaceOp: op, ...extra }
}

function msg(role: string): Row {
  return { data: { message: { role, content: [] } } }
}

function runtime(): StewardRuntime {
  return {
    config: () => ({ enabled: true, historyFiles: true, healthCheck: true, directDelete: false, columns: 3 }),
    dshHome: home,
    registry: () => ({ archivedSessionIds: [] }),
    projectionStateFor: () => undefined,
    attribute: () => undefined,
    log: () => {},
  } as unknown as StewardRuntime
}

function writeLog(id: string, rows: Row[]): string {
  const dir = join(home, 'sessions', '--batch--', id)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'session.v4.jsonl.zstd')
  const headerLine = JSON.stringify(rows[0])
  writeFileSync(path, encodeZstdLogFrames(headerLine, rows.slice(1).map(row => JSON.stringify(row))))
  return path
}

/** 坏：surface [2,3,4,5]，prune 漏了 4。 */
function widening(id: string): Row[] {
  return [
    header(id),
    surface(0, 'permission/preset', 'append'),
    surface(1, 'system/message', 'append', msg('system')),
    surface(2, 'user/message', 'append', msg('user')),
    surface(3, 'assistant/message', 'append', msg('assistant')),
    surface(4, 'user/message', 'append', msg('user')),
    surface(5, 'tool/result', 'append', msg('tool')),
    { seq: 6, time: 7, type: 'compaction/prune', data: { shadowedRange: { start: 2, end: 5 }, shadowedSeqs: [2, 3, 5], shadowedTokenCount: 100 } },
  ]
}

/** 坏：seq 5 顶掉 seq 2 后，prune 仍从 2 起算。 */
function narrowing(id: string): Row[] {
  return [
    header(id),
    surface(0, 'permission/preset', 'append'),
    surface(1, 'system/message', 'append', msg('system')),
    surface(2, 'user/message', 'append', msg('user')),
    surface(3, 'assistant/message', 'append', msg('assistant')),
    surface(4, 'tool/result', 'append', msg('tool')),
    surface(5, 'user/message', { op: 'replace', startSeq: 2, endSeq: 2 }, { sourceEventSeqs: [2], ...msg('user') }),
    { seq: 6, time: 7, type: 'compaction/prune', data: { shadowedRange: { start: 2, end: 4 }, shadowedSeqs: [2, 3, 4], shadowedTokenCount: 100 } },
  ]
}

/** 好：surface [2,3,4,5]，prune 精确覆盖。 */
function healthy(id: string): Row[] {
  return [
    header(id),
    surface(0, 'permission/preset', 'append'),
    surface(1, 'system/message', 'append', msg('system')),
    surface(2, 'user/message', 'append', msg('user')),
    surface(3, 'assistant/message', 'append', msg('assistant')),
    surface(4, 'user/message', 'append', msg('user')),
    surface(5, 'tool/result', 'append', msg('tool')),
    { seq: 6, time: 7, type: 'compaction/prune', data: { shadowedRange: { start: 2, end: 5 }, shadowedSeqs: [2, 3, 4, 5], shadowedTokenCount: 100 } },
  ]
}

interface BatchResult {
  ok: boolean
  total?: number
  repaired?: number
  repairedRecords?: number
  skipped?: number
  failed?: number
  error?: string
  items?: { sessionId: string; ok: boolean; status: string; error?: string; after?: { level: string; gates: { id: string; level: string }[] } }[]
}

describe('session-health-compaction-repair-batch', () => {
  it('批量修复多个坏会话，跳过好会话，单条缺失不连累其余', async () => {
    const badA = 'session-batch-a'
    const badB = 'session-batch-b'
    const good = 'session-batch-good'
    const pathA = writeLog(badA, widening(badA))
    const pathB = writeLog(badB, narrowing(badB))
    const pathG = writeLog(good, healthy(good))
    const bytesA = readFileSync(pathA)
    const bytesB = readFileSync(pathB)
    const bytesG = readFileSync(pathG)

    // 单条修复能识别的两处坏形态，批量同样能修。
    const res = await handleMethod('session-health-compaction-repair-batch', {
      sessionIds: [badA, badB, good, 'session-batch-missing'],
    }, runtime()) as BatchResult

    expect(res.ok).toBe(false) // 有一条缺失 → 整批不报全绿
    expect(res.total).toBe(4)
    expect(res.repaired).toBe(2)
    expect(res.repairedRecords).toBe(2)
    expect(res.skipped).toBe(1)
    expect(res.failed).toBe(1)
    const byId = new Map((res.items ?? []).map(item => [item.sessionId, item]))
    expect(byId.get(badA)?.status).toBe('repaired')
    expect(byId.get(badB)?.status).toBe('repaired')
    expect(byId.get(good)?.status).toBe('skipped')
    expect(byId.get('session-batch-missing')?.status).toBe('failed')
    expect(byId.get('session-batch-missing')?.error).toContain('未找到会话当前代日志')

    for (const [path, original, id] of [[pathA, bytesA, badA], [pathB, bytesB, badB]] as const) {
      const dir = join(path, '..')
      const backups = readdirSync(dir).filter(name => name.includes('.pre-compactionspan-'))
      expect(backups).toHaveLength(1)
      expect(Buffer.compare(readFileSync(join(dir, backups[0]!)), original)).toBe(0)
      const log = decodeSessionLogFile(path)
      expect(log.issues).toHaveLength(0)
      expect(readCompactionSpanFacts(log).offenders).toHaveLength(0)
      const item = byId.get(id)
      expect(item?.after?.gates.find(gate => gate.id === 'compaction-span')?.level).toBe('ok')
      expect(item?.after?.level).toBe('ok')
    }
    expect(Buffer.compare(readFileSync(pathG), bytesG)).toBe(0)
    expect(existsSync(`${pathG}.pre-compactionspan-`)).toBe(false)

    // 再次提交同一批（去掉缺失项）：全跳过，不再写盘/不再产生备份。
    const again = await handleMethod('session-health-compaction-repair-batch', {
      sessionIds: [badA, badB, good],
    }, runtime()) as BatchResult
    expect(again.ok).toBe(true)
    expect(again.repaired).toBe(0)
    expect(again.repairedRecords).toBe(0)
    expect(again.skipped).toBe(3)
    expect(again.failed).toBe(0)
    expect(readdirSync(join(pathA, '..')).filter(name => name.includes('.pre-compactionspan-'))).toHaveLength(1)
  })

  it('不可改写的会话如实失败，同批可改写的仍被修复', async () => {
    const bad = 'session-batch-c'
    const broken = 'session-batch-d'
    const pathBad = writeLog(bad, widening(bad))
    const pathBroken = writeLog(broken, narrowing(broken))
    // 撕裂/损坏日志：改写前会拒绝，不得写盘、不得留备份。
    writeFileSync(pathBroken, Buffer.concat([readFileSync(pathBroken), Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00])]))
    const brokenBefore = readFileSync(pathBroken)

    const res = await handleMethod('session-health-compaction-repair-batch', {
      sessionIds: [broken, bad],
    }, runtime()) as BatchResult
    expect(res.ok).toBe(false)
    expect(res.repaired).toBe(1)
    expect(res.failed).toBe(1)
    const byId = new Map((res.items ?? []).map(item => [item.sessionId, item]))
    expect(byId.get(bad)?.status).toBe('repaired')
    expect(byId.get(broken)?.status).toBe('failed')
    expect(Buffer.compare(readFileSync(pathBroken), brokenBefore)).toBe(0)
    expect(readdirSync(join(pathBroken, '..')).filter(name => name.includes('.pre-compactionspan-'))).toHaveLength(0)
    expect(readCompactionSpanFacts(decodeSessionLogFile(pathBad)).offenders).toHaveLength(0)
  })

  it('非法 sessionIds 直接拒绝，不写任何会话', async () => {
    for (const payload of [{}, { sessionIds: [] }, { sessionIds: 'session-x' }, { sessionIds: [1, 2] }]) {
      const res = await handleMethod('session-health-compaction-repair-batch', payload, runtime()) as BatchResult
      expect(res.ok).toBe(false)
      expect(res.error).toContain('缺少 sessionIds 数组')
    }
  })
})
