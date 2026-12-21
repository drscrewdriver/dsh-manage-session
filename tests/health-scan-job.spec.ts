/**
 * 宿主侧后台体检任务（HealthCache 状态机 + session-health-scan 快照协议）的回归。
 *
 * 钉住用户要的四件事：
 * 1. 扫描在宿主自己推进，客户端不轮询也会跑完（切页面/关面板不打断）；
 * 2. 进行中重新读快照能看到真实进度，重复 `start` 幂等、不重开也不重复计；
 * 3. 完成后 findings 留在宿主内存里，反复读都给同一份（重启前有效）；
 * 4. 失败如实报错；idle / running 绝不被当成「无异常」。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { handleMethod, HealthCache, startHealthScan, type StewardRuntime } from '../src/index.ts'
import { encodeZstdLogFrames } from '../src/host/health/log-rewrite.ts'
import { discoverSessions } from '../src/host/health/scan.ts'
import { buildSessionReport, collectSessionStatic, completeSessionReport } from '../src/host/health/gates.ts'
import type { SessionHealthReport } from '../src/host/health/gates.ts'

type Row = Record<string, unknown>

let home = ''
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'ms-health-job-'))
})
afterAll(() => {
  rmSync(home, { recursive: true, force: true })
})

function header(id: string): Row {
  return { type: 'session', version: 4, id, createdAt: 1, isSeeded: false, delegationDepth: 0 }
}

function surface(seq: number, type: string, extra: Row = {}): Row {
  return { seq, time: seq + 1, type, surfaceOp: 'append', ...extra }
}

function msg(role: string): Row {
  return { data: { message: { role, content: [] } } }
}

/** 一条 compaction-span 会报 fail 的 v4 会话（prune 漏了仍在 surface 上的 seq 4）。 */
function badRows(id: string): Row[] {
  return [
    header(id),
    surface(0, 'permission/preset'),
    surface(1, 'system/message', msg('system')),
    surface(2, 'user/message', msg('user')),
    surface(3, 'assistant/message', msg('assistant')),
    surface(4, 'user/message', msg('user')),
    surface(5, 'tool/result', msg('tool')),
    { seq: 6, time: 7, type: 'compaction/prune', data: { shadowedRange: { start: 2, end: 5 }, shadowedSeqs: [2, 3, 5], shadowedTokenCount: 100 } },
  ]
}

function writeLog(root: string, id: string): void {
  const dir = join(root, 'sessions', '--job--', id)
  mkdirSync(dir, { recursive: true })
  const rows = badRows(id)
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), encodeZstdLogFrames(JSON.stringify(rows[0]), rows.slice(1).map(row => JSON.stringify(row))))
}

function makeCorpus(count: number): string {
  const root = mkdtempSync(join(tmpdir(), 'ms-health-job-corpus-'))
  for (let i = 0; i < count; i += 1) writeLog(root, `session-job-${String(i).padStart(2, '0')}`)
  return root
}

function makeRuntime(root: string, cache: HealthCache = new HealthCache()): StewardRuntime {
  return {
    config: () => ({ enabled: true, historyFiles: true, healthCheck: true, directDelete: false, columns: 3 }),
    dshHome: root,
    registry: () => ({ archivedSessionIds: [] }),
    projectionStateFor: () => undefined,
    attribute: () => undefined,
    log: () => {},
    cache,
  } as unknown as StewardRuntime
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => { setTimeout(resolve, ms) })

async function waitSnapshot(
  runtime: StewardRuntime,
  predicate: (snapshot: Record<string, unknown>) => boolean,
  timeoutMs = 15_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const snap = await handleMethod('session-health-scan', {}, runtime) as Record<string, unknown>
    if (predicate(snap)) return snap
    if (Date.now() > deadline) throw new Error(`timeout waiting for snapshot: ${JSON.stringify(snap).slice(0, 300)}`)
    await sleep(25)
  }
}

describe('HealthCache 状态机', () => {
  const report = (id: string, level: SessionHealthReport['level']): SessionHealthReport =>
    ({ sessionId: id, level, gates: [], generatedAt: 1 } as unknown as SessionHealthReport)

  it('begin → running；append 走满 total 才成型为 done', () => {
    const cache = new HealthCache()
    expect(cache.status().status).toBe('idle')
    cache.begin(4)
    expect(cache.status()).toMatchObject({ status: 'running', done: 0, total: 4 })
    expect(cache.append([report('a', 'fail')], 2)).toBe(false)
    expect(cache.status()).toMatchObject({ status: 'running', done: 2, total: 4 })
    expect(cache.read()).toBeUndefined()
    expect(cache.append([], 2)).toBe(true)
    expect(cache.status()).toMatchObject({ status: 'done', done: 4, total: 4 })
    expect(cache.read()?.findings.map(item => item.sessionId)).toEqual(['a'])
  })

  it('fail 不留下半份结果；begin 替换旧结果', () => {
    const cache = new HealthCache()
    cache.begin(4)
    cache.append([report('a', 'fail')], 2)
    cache.fail('boom')
    expect(cache.status()).toMatchObject({ status: 'failed', error: 'boom' })
    expect(cache.read()).toBeUndefined()
    cache.begin(2)
    expect(cache.status().status).toBe('running')
    cache.append([report('b', 'warn')], 2)
    expect(cache.read()?.findings.map(item => item.sessionId)).toEqual(['b'])
  })

  it('patch 同时回写成型和进行中的列表：转好的摘掉，新坏的加入', () => {
    const cache = new HealthCache()
    cache.begin(4)
    cache.append([report('a', 'fail'), report('b', 'warn')], 2)
    expect(cache.patch(report('a', 'ok'))).toBe(true)
    expect(cache.patch(report('c', 'fail'))).toBe(true)
    cache.append([], 2)
    expect(cache.read()?.findings.map(item => item.sessionId)).toEqual(['b', 'c'])
  })

  it('扫描途中 patch 进来的行不会被后续批次重复追加', () => {
    const cache = new HealthCache()
    cache.begin(4)
    cache.patch(report('a', 'warn'))
    cache.append([report('a', 'fail')], 2)
    cache.append([report('b', 'warn')], 2)
    expect(cache.read()?.findings.map(item => item.sessionId)).toEqual(['a', 'b'])
    expect(cache.read()?.findings[0]?.level).toBe('fail')
  })
})

describe('session-health-scan 宿主后台任务', () => {
  it('不轮询也会自己跑完；完成结果留在内存里反复可读', async () => {
    const root = makeCorpus(12)
    try {
      const runtime = makeRuntime(root)
      const started = await handleMethod('session-health-scan', { start: true }, runtime) as Record<string, unknown>
      expect(started.ok).toBe(true)
      expect(started.status).toBe('running')
      expect(started.total).toBe(12)
      expect(started.findings).toEqual([])

      // 模拟「切走页面」：这里不调用任何接口，只等宿主自己推进。
      await sleep(1500)
      const done = await handleMethod('session-health-scan', {}, runtime) as Record<string, unknown>
      expect(done.status).toBe('done')
      expect(done.cached).toBe(true)
      expect(done.total).toBe(12)
      expect(done.scanned).toBe(12)
      expect((done.findings as SessionHealthReport[]).length).toBe(12)
      expect((done.findings as SessionHealthReport[]).every(item => item.gates.some(g => g.id === 'compaction-span' && g.level === 'fail'))).toBe(true)

      // 反复读：同一份结果，不重扫。
      const again = await handleMethod('session-health-scan', {}, runtime) as Record<string, unknown>
      expect(again.status).toBe('done')
      expect(again.generatedAt).toBe(done.generatedAt)
      expect((again.findings as SessionHealthReport[]).map(item => item.sessionId)).toEqual((done.findings as SessionHealthReport[]).map(item => item.sessionId))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('进行中重复 start 幂等：不重开、不重复记录', async () => {
    const root = makeCorpus(12)
    try {
      const runtime = makeRuntime(root)
      const first = await handleMethod('session-health-scan', { start: true }, runtime) as Record<string, unknown>
      const second = await handleMethod('session-health-scan', { start: true }, runtime) as Record<string, unknown>
      expect(first.status).toBe('running')
      expect(second.status).toBe('running')
      const done = await waitSnapshot(runtime, snap => snap.status === 'done')
      expect((done.findings as SessionHealthReport[]).length).toBe(12)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('完成后再次 start 会开新的一轮并替换结果', async () => {
    const root = makeCorpus(3)
    try {
      const runtime = makeRuntime(root)
      await handleMethod('session-health-scan', { start: true }, runtime)
      const first = await waitSnapshot(runtime, snap => snap.status === 'done')
      const restarted = await handleMethod('session-health-scan', { start: true }, runtime) as Record<string, unknown>
      expect(restarted.status).toBe('running')
      const second = await waitSnapshot(runtime, snap => snap.status === 'done')
      expect((second.findings as SessionHealthReport[]).length).toBe(3)
      expect(typeof second.generatedAt).toBe('number')
      expect(typeof first.generatedAt).toBe('number')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('空语料：状态走到 failed 并如实报错，不冒充「无异常」', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ms-health-job-empty-'))
    try {
      const runtime = makeRuntime(root)
      const started = await handleMethod('session-health-scan', { start: true }, runtime) as Record<string, unknown>
      expect(started.status).toBe('running')
      const failed = await waitSnapshot(runtime, snap => snap.status === 'failed')
      expect(String(failed.error)).toContain('未发现任何会话日志')
      expect(failed.findings).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('空闲快照保持 idle 且不偷偷发起扫描', async () => {
    const root = makeCorpus(2)
    try {
      const runtime = makeRuntime(root)
      const idle = await handleMethod('session-health-scan', {}, runtime) as Record<string, unknown>
      expect(idle.status).toBe('idle')
      expect(idle.findings).toEqual([])
      await sleep(100)
      const still = await handleMethod('session-health-scan', {}, runtime) as Record<string, unknown>
      expect(still.status).toBe('idle')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('后台体检的性能红线：单次枚举 + 时间预算分片', () => {
  it('语料只枚举一次：扫描中新增的会话不进本轮；快照轮询不重复枚举/计数', async () => {
    const root = makeCorpus(12)
    try {
      const cache = new HealthCache()
      const runtime = makeRuntime(root, cache)
      let discoverCalls = 0
      let countCalls = 0
      const host = {
        dshHome: root,
        cache,
        discover: (home?: string) => { discoverCalls += 1; return discoverSessions(home) },
        countCorpus: (home?: string) => { countCalls += 1; return discoverSessions(home).length },
      }
      const started = startHealthScan(host, { budgetMs: 0 })
      expect(started.status).toBe('running')
      expect(started.total).toBe(12)
      expect(discoverCalls).toBe(1)

      // 扫描途中语料变化：新增一条会话。本轮分母与结果必须仍是开扫时的那一份。
      writeLog(root, 'session-job-latecomer')
      const done = await waitSnapshot(runtime, snap => snap.status === 'done') as Record<string, unknown>
      expect(done.total).toBe(12)
      expect(done.scanned).toBe(12)
      expect(discoverCalls).toBe(1)
      expect((done.findings as SessionHealthReport[]).map(item => item.sessionId)).not.toContain('session-job-latecomer')

      // done 之后的轮询只读内存：语料计数走 5s TTL，不会每次调用都遍历目录。
      const countsAfterDone = countCalls
      for (let i = 0; i < 20; i += 1) await handleMethod('session-health-scan', {}, runtime)
      expect(countCalls).toBe(countsAfterDone)
      expect(discoverCalls).toBe(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('预算到点就让出：budgetMs=0 时每个 tick 只推进 1 个会话，中间进度逐条可见', async () => {
    const root = makeCorpus(12)
    try {
      const cache = new HealthCache()
      const runtime = makeRuntime(root, cache)
      const seen: number[] = []
      startHealthScan({ dshHome: root, cache }, { budgetMs: 0 })
      let snap = await handleMethod('session-health-scan', {}, runtime) as Record<string, unknown>
      while (snap.status === 'running') {
        if (typeof snap.scanned === 'number' && snap.scanned > 0) seen.push(snap.scanned)
        await new Promise<void>(resolve => { setImmediate(resolve) })
        snap = await handleMethod('session-health-scan', {}, runtime) as Record<string, unknown>
      }
      expect(snap.status).toBe('done')
      expect(snap.scanned).toBe(12)
      // 旧实现固定 5 个/tick（可见值只会有 5、10）；现在每一片只处理 1 个会话。
      for (const expected of [1, 4, 8, 11]) expect(seen).toContain(expected)
      for (let i = 1; i < seen.length; i += 1) expect(seen[i]! - seen[i - 1]!).toBeLessThanOrEqual(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('静态门 / 宿主补齐 的分工（worker 回传契约）', () => {
  it('静态部分可结构化克隆；补齐后的报告与 buildSessionReport 完全一致', () => {
    const root = makeCorpus(2)
    try {
      const session = discoverSessions(root)[0]!
      const part = collectSessionStatic({
        sessionId: session.sessionId,
        ...(session.logPath === undefined ? {} : { logPath: session.logPath }),
        generations: session.generations,
      })
      // worker 只回传可克隆的纯数据：过一遍 JSON 往返后仍能补齐。
      const wire = JSON.parse(JSON.stringify(part)) as typeof part
      expect(wire.hasLog).toBe(true)
      expect(wire.gates.map(gate => gate.id)).toEqual(['generation', 'log-integrity', 'compaction-span', 'cold-read', 'source-kind'])
      expect(wire.gates.some(gate => gate.id === 'projection-cache' || gate.id === 'lossless-json')).toBe(false)

      const now = () => 1_700_000_000_000
      const state = { demo: { val: { ok: true } } }
      const attribute = (projection: string) => ({ projection, package: 'demo-pkg' })
      const expected = buildSessionReport({
        sessionId: session.sessionId,
        ...(session.logPath === undefined ? {} : { logPath: session.logPath }),
        generations: session.generations,
        dshHome: root,
        projectionState: state,
        attribute,
        now,
      })
      const completed = completeSessionReport(wire, { dshHome: root, projectionState: state, attribute, now })
      expect(completed).toEqual(expected)
      expect(completed.gates.map(gate => gate.id)).toEqual([
        'generation', 'log-integrity', 'compaction-span', 'projection-cache', 'lossless-json', 'cold-read', 'source-kind',
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
