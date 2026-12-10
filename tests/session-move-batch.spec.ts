/**
 * `session-move-batch` 路由层契约（批量移动）。
 *
 * 与 `session-move-route.spec.ts` 同一套纪律：真临时 dshHome + 真 zstd 日志，
 * 不 mock 磁盘——移动是写宿主私有存储的动作，桩化到那个程度就测不出真问题。
 *
 * 覆盖 checklist「host 批量方法」8 条：
 *  1. 在 ROW_ACTION_METHODS 内、只受 enabled 管
 *  2. 目标工区不存在 → 整批 ok:false、磁盘零改动
 *  3. sessionIds 空 / 全非法 → ok:false 且错误指名
 *  4. live 跳过进 failures，其余照搬
 *  5. 部分失败时 ok===true 且 moved+failures.length===requested
 *  6. 每条移动后 move-ledger.jsonl 各一行
 *  7. 多帧日志帧数不变、除首帧外字节不变
 *  8. 同源两条串行搬走后不误删仍在用的目录
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import {
  handleMethod, methodEnabled, moveSessionsToWorkspace, ROW_ACTION_METHODS, type StewardRuntime,
} from '../src/index.ts'
import { DEFAULT_CONFIG } from '../src/config.ts'
import { TitleMemo } from '../src/host/catalog/title-source.ts'
import { moveLedgerPath, projectKey, splitZstdFrames } from '../src/host/workspace/move.ts'

const S1 = 'session-aaaa1111-2222-3333-4444-555566667777'
const S2 = 'session-bbbb1111-2222-3333-4444-555566667777'
const S3 = 'session-cccc1111-2222-3333-4444-555566667777'
const SRC = 'E:\\test\\msb-src'
const DST = 'E:\\test\\msb-dst'

let root = ''
let dshHome = ''

/** 造一条会话日志；`frames > 1` 时写成多帧 zstd（issue #6 场景）。 */
function writeSession(id: string, opts: { frames?: number } = {}): void {
  const dir = join(dshHome, 'sessions', projectKey(SRC), id)
  mkdirSync(dir, { recursive: true })
  const header = JSON.stringify({ type: 'session', version: 4, id, createdAt: 1, cwd: SRC })
  // 首帧 = header + 第一段事件；其余帧各自独立压缩（宿主真实形态）。
  // 帧数 = max(1, frames)：frames=1 时只有首帧。
  const total = Math.max(1, opts.frames ?? 1)
  const events = Array.from({ length: total - 1 }, (_, i) =>
    JSON.stringify({ type: 'session/user', seq: i + 1, text: `event-${i}` }))
  const chunks: Buffer[] = []
  chunks.push(zstdCompressSync(Buffer.from([header, ''].join('\n'), 'utf8')))
  for (const ev of events) {
    chunks.push(zstdCompressSync(Buffer.from(`${ev}\n`, 'utf8')))
  }
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), Buffer.concat(chunks))
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ms-batch-'))
  dshHome = join(root, 'dsh')
  mkdirSync(join(dshHome, 'storages'), { recursive: true })
  mkdirSync(SRC, { recursive: true })
  mkdirSync(DST, { recursive: true })
  writeFileSync(join(dshHome, 'storages', 'workspace.json'), JSON.stringify({
    tables: {
      workspaces: {
        'w-src': { path: SRC, title: '源工区' },
        'w-dst': { path: DST, title: '目标工区' },
        'w-gone': { path: join(root, 'nope'), title: '已删目录' },
      },
    },
  }))
  writeSession(S1)
  writeSession(S2)
  writeSession(S3)
})

afterEach(() => {
  try { rmSync(root, { recursive: true, force: true }) } catch { /* noop */ }
  try { rmSync(SRC, { recursive: true, force: true }) } catch { /* noop */ }
  try { rmSync(DST, { recursive: true, force: true }) } catch { /* noop */ }
})

/** 造运行时。 */
function runtime(input: {
  live?: string[]
  archived?: string[]
  registry?: StewardRuntime['registry']
} = {}): StewardRuntime {
  return {
    config: () => DEFAULT_CONFIG,
    dshHome,
    ctx: {
      get(name: string) {
        if (name === 'sessions') {
          // 宿主 0.2.x 真实形态：list(): Session[]
          return { list: () => (input.live ?? []).map(id => ({ id })) }
        }
        return undefined
      },
    },
    registry: input.registry ?? (() => ({ archivedSessionIds: input.archived ?? [] })),
    projectionStateFor: () => undefined,
    attribute: () => undefined,
    log: () => {},
    titles: new TitleMemo(),
  }
}

interface BatchResult {
  ok: boolean
  error?: string
  requested?: number
  moved?: number
  failures?: { sessionId: string; code?: string; reason: string }[]
  items?: { ok: boolean; sessionId: string; accounting?: string; healed?: number; pendingRestart?: boolean }[]
  accounting?: string
  pendingRestart?: boolean
}

/** 履历文件行数（不存在 = 0）。 */
function ledgerLines(): number {
  const p = moveLedgerPath(dshHome)
  if (!existsSync(p)) return 0
  return readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).length
}

describe('session-move-batch 方法注册面', () => {
  it('在 ROW_ACTION_METHODS 内，只受 enabled 管（不受 historyFiles/healthCheck 影响）', () => {
    expect(ROW_ACTION_METHODS).toContain('session-move-batch')
    expect(methodEnabled('session-move-batch', { ...DEFAULT_CONFIG, historyFiles: false, healthCheck: false })).toBe(true)
    expect(methodEnabled('session-move-batch', { ...DEFAULT_CONFIG, enabled: false })).toBe(false)
  })
})

describe('session-move-batch 入参校验', () => {
  it('sessionIds 为空 / 全非法 → ok:false 且错误指名', async () => {
    for (const body of [
      { sessionIds: [], targetWorkspaceId: 'w-dst' },
      { sessionIds: ['', ''], targetWorkspaceId: 'w-dst' },
      { sessionIds: [1, 2, 3], targetWorkspaceId: 'w-dst' },
      { targetWorkspaceId: 'w-dst' },
    ]) {
      const res = (await handleMethod('session-move-batch', body, runtime())) as BatchResult
      expect(res.ok).toBe(false)
      expect(res.error).toContain('sessionIds')
    }
  })

  it('缺 targetWorkspaceId → ok:false 且错误指名', async () => {
    const res = (await handleMethod('session-move-batch', { sessionIds: [S1] }, runtime())) as BatchResult
    expect(res.ok).toBe(false)
    expect(res.error).toContain('targetWorkspaceId')
  })
})

describe('session-move-batch 目标工区校验（整批失败，磁盘零改动）', () => {
  it('目标工区不存在 → 整批 ok:false，源日志原位、备份目录未创建、履历未写', async () => {
    const res = (await handleMethod('session-move-batch', {
      sessionIds: [S1, S2], targetWorkspaceId: 'nope',
    }, runtime())) as BatchResult
    expect(res.ok).toBe(false)
    expect(res.error).toContain('目标工区不存在')
    // 磁盘零改动
    expect(existsSync(join(dshHome, 'sessions', projectKey(SRC), S1))).toBe(true)
    expect(existsSync(join(dshHome, 'sessions', projectKey(SRC), S2))).toBe(true)
    expect(existsSync(join(dshHome, 'sessions', projectKey(DST)))).toBe(false)
    expect(existsSync(join(dshHome, 'storages', 'manage-session', 'move-backup'))).toBe(false)
    expect(ledgerLines()).toBe(0)
  })

  it('目标目录不存在 → 同样整批失败且零改动', async () => {
    const res = (await handleMethod('session-move-batch', {
      sessionIds: [S1], targetWorkspaceId: 'w-gone',
    }, runtime())) as BatchResult
    expect(res.ok).toBe(false)
    expect(res.error).toContain('目录不存在')
    expect(existsSync(join(dshHome, 'sessions', projectKey(SRC), S1))).toBe(true)
    expect(ledgerLines()).toBe(0)
  })
})

describe('session-move-batch 每条移动前重读 live 快照（findings R2）', () => {
  it('批量执行期间刚打开的会话会被跳过（整批只读一次快照的实现会把它搬走）', async () => {
    // 造一个「每次调用都多一条 live」的快照源：模拟用户在第 1 条搬完后打开了 S2。
    // 逐条重读 → 第 2 条看到 S2 是 live 并跳过；整批读一次 → 快照里没有 S2，会被搬走。
    let calls = 0
    const growingRuntime: StewardRuntime = {
      ...runtime(),
      ctx: {
        get(name: string) {
          if (name !== 'sessions') return undefined
          calls += 1
          // 第 1 次（S1 之前）：无 live；此后 S2 出现在快照里
          return { list: () => (calls === 1 ? [] : [{ id: S2 }]) }
        },
      },
    }
    const res = (await handleMethod('session-move-batch', {
      sessionIds: [S1, S2], targetWorkspaceId: 'w-dst',
    }, growingRuntime)) as BatchResult

    expect(res.ok).toBe(true)
    // S1 搬走；S2 因为「执行期间被打开」被跳过
    expect(res.moved).toBe(1)
    expect(res.failures).toHaveLength(1)
    expect(res.failures![0]).toMatchObject({ sessionId: S2, code: 'session-live' })
    // 关键磁盘断言：S2 仍在源工区（没被过期快照搬走）
    expect(existsSync(join(dshHome, 'sessions', projectKey(SRC), S2))).toBe(true)
    expect(existsSync(join(dshHome, 'sessions', projectKey(DST), S2))).toBe(false)
    // 快照至少被读了 2 次（每条一次；整批读一次的实现只有 1 次）
    expect(calls).toBeGreaterThanOrEqual(2)
  })
})

describe('session-move-batch 全成功路径', () => {
  it('3 条全部搬走：moved=3、failures 空、履历 3 行、新位置 cwd 已改', async () => {
    const res = (await handleMethod('session-move-batch', {
      sessionIds: [S1, S2, S3], targetWorkspaceId: 'w-dst',
    }, runtime())) as BatchResult
    expect(res.ok).toBe(true)
    expect(res.requested).toBe(3)
    expect(res.moved).toBe(3)
    expect(res.failures).toEqual([])
    expect(res.items).toHaveLength(3)

    // 履历条数 == moved（checklist：每条移动后各一行）
    expect(ledgerLines()).toBe(3)

    // 新位置存在、旧位置清空、cwd 已改
    for (const id of [S1, S2, S3]) {
      const newDir = join(dshHome, 'sessions', projectKey(DST), id)
      expect(existsSync(join(newDir, 'session.v4.jsonl.zstd'))).toBe(true)
      expect(existsSync(join(dshHome, 'sessions', projectKey(SRC), id))).toBe(false)
      const header = JSON.parse(
        zstdDecompressSync(readFileSync(join(newDir, 'session.v4.jsonl.zstd'))).toString('utf8').split('\n')[0]!,
      ) as { cwd: string; id: string }
      expect(header.cwd).toBe(DST)
      expect(header.id).toBe(id)
    }
  })

  it('重复 id 去重后只搬一次', async () => {
    const res = (await handleMethod('session-move-batch', {
      sessionIds: [S1, S1, S1], targetWorkspaceId: 'w-dst',
    }, runtime())) as BatchResult
    expect(res.ok).toBe(true)
    expect(res.requested).toBe(1)
    expect(res.moved).toBe(1)
    expect(ledgerLines()).toBe(1)
  })
})

describe('session-move-batch live 跳过', () => {
  it('live 会话进 failures（code=session-live），其余照搬，不整批中止', async () => {
    const res = (await handleMethod('session-move-batch', {
      sessionIds: [S1, S2, S3], targetWorkspaceId: 'w-dst',
    }, runtime({ live: [S2] }))) as BatchResult
    expect(res.ok).toBe(true)
    expect(res.moved).toBe(2)
    expect(res.failures).toHaveLength(1)
    expect(res.failures![0]).toMatchObject({ sessionId: S2, code: 'session-live' })
    // 部分失败口径：moved + failures.length === requested
    expect(res.moved! + res.failures!.length).toBe(res.requested)

    // live 那条原地未动，另外两条已搬
    expect(existsSync(join(dshHome, 'sessions', projectKey(SRC), S2))).toBe(true)
    expect(existsSync(join(dshHome, 'sessions', projectKey(DST), S2))).toBe(false)
    expect(existsSync(join(dshHome, 'sessions', projectKey(DST), S1))).toBe(true)
    expect(existsSync(join(dshHome, 'sessions', projectKey(DST), S3))).toBe(true)
    // 履历只记真正搬走的
    expect(ledgerLines()).toBe(2)
  })

  it('全部 live → ok:true、moved=0、failures 覆盖全部（部分失败口径不变）', async () => {
    const res = (await handleMethod('session-move-batch', {
      sessionIds: [S1, S2], targetWorkspaceId: 'w-dst',
    }, runtime({ live: [S1, S2] }))) as BatchResult
    expect(res.ok).toBe(true)
    expect(res.moved).toBe(0)
    expect(res.failures).toHaveLength(2)
    expect(ledgerLines()).toBe(0)
  })
})

describe('session-move-batch 日志缺失', () => {
  it('找不到日志的进 failures，其余继续', async () => {
    rmSync(join(dshHome, 'sessions', projectKey(SRC), S2), { recursive: true, force: true })
    const res = (await handleMethod('session-move-batch', {
      sessionIds: [S1, S2], targetWorkspaceId: 'w-dst',
    }, runtime())) as BatchResult
    expect(res.ok).toBe(true)
    expect(res.moved).toBe(1)
    expect(res.failures).toHaveLength(1)
    expect(res.failures![0]).toMatchObject({ sessionId: S2, code: 'log-not-found' })
  })
})

describe('session-move-batch 多帧日志守护（issue #6 回退闸）', () => {
  it('多帧日志搬走后帧数不变、除首帧外字节完全不变', async () => {
    const FRAMED = 'session-dddd1111-2222-3333-4444-555566667777'
    writeSession(FRAMED, { frames: 4 })
    const srcFile = join(dshHome, 'sessions', projectKey(SRC), FRAMED, 'session.v4.jsonl.zstd')
    const before = splitZstdFrames(readFileSync(srcFile))
    expect(before).toHaveLength(4)

    const res = (await handleMethod('session-move-batch', {
      sessionIds: [FRAMED], targetWorkspaceId: 'w-dst',
    }, runtime())) as BatchResult
    expect(res.ok).toBe(true)
    expect(res.moved).toBe(1)

    const dstFile = join(dshHome, 'sessions', projectKey(DST), FRAMED, 'session.v4.jsonl.zstd')
    const after = splitZstdFrames(readFileSync(dstFile))
    // 帧数不变
    expect(after).toHaveLength(4)
    // 除首帧（cwd 被改写）外字节完全一致
    for (let i = 1; i < before.length; i += 1) {
      expect(after[i]!.equals(before[i]!)).toBe(true)
    }
    // 首帧解出来 cwd 是目标
    const header = JSON.parse(
      zstdDecompressSync(after[0]!).toString('utf8').split('\n')[0]!,
    ) as { cwd: string }
    expect(header.cwd).toBe(DST)
  })
})

describe('session-move-batch 同源串行（findings F2 的误删守护）', () => {
  it('同源工区两条串行搬走后，旧 projectKey 目录被清理且不误删在用目录', async () => {
    const res = (await handleMethod('session-move-batch', {
      sessionIds: [S1, S2], targetWorkspaceId: 'w-dst',
    }, runtime())) as BatchResult
    expect(res.ok).toBe(true)
    expect(res.moved).toBe(2)

    // 两条都到了目标工区，且在同一目录下（不互相覆盖）
    const dstDir = join(dshHome, 'sessions', projectKey(DST))
    const names = readdirSync(dstDir)
    expect(names).toContain(S1)
    expect(names).toContain(S2)

    // 旧 projectKey 目录：S1/S2 已搬空，但同源的 S3 还在用 → 目录必须留着
    const srcDir = join(dshHome, 'sessions', projectKey(SRC))
    expect(existsSync(srcDir)).toBe(true)
    // 关键：仍在用的 S3 目录没被「清空判定」误删（findings F2 的核心风险）
    expect(readdirSync(srcDir)).toEqual([S3])
    expect(existsSync(join(srcDir, S3, 'session.v4.jsonl.zstd'))).toBe(true)
    // 关键：目标目录里两条日志都完整（没被对方的清理误删）
    for (const id of [S1, S2]) {
      const f = join(dstDir, id, 'session.v4.jsonl.zstd')
      expect(existsSync(f)).toBe(true)
      expect(readFileSync(f).length).toBeGreaterThan(0)
    }
  })
})

describe('session-move-batch 归档会话可移动（#4 口径不回归）', () => {
  it('归档会话照搬，履历记 priorArchived=true', async () => {
    const res = (await handleMethod('session-move-batch', {
      sessionIds: [S1], targetWorkspaceId: 'w-dst',
    }, runtime({ archived: [S1] }))) as BatchResult
    expect(res.ok).toBe(true)
    expect(res.moved).toBe(1)
    const entry = JSON.parse(readFileSync(moveLedgerPath(dshHome), 'utf8').trim().split('\n')[0]!) as {
      priorArchived: boolean
    }
    expect(entry.priorArchived).toBe(true)
  })
})

describe('moveSessionsToWorkspace 直接调用（不经路由）', () => {
  it('返回体形状与路由一致', async () => {
    const res = (await moveSessionsToWorkspace(runtime(), {
      sessionIds: [S1], targetWorkspaceId: 'w-dst',
    })) as BatchResult
    expect(res).toMatchObject({ ok: true, requested: 1, moved: 1, failures: [] })
    expect(res.items).toHaveLength(1)
  })
})

describe('session-move-batch 记账同步（issue #7）', () => {
  /** 假 registry：复刻宿主「记账 ∩ cwd 校验」语义，每个工区 raw 可读。 */
  function fakeRegistry(initial: Record<string, string[]>): {
    registry: NonNullable<ReturnType<StewardRuntime['registry']>>
    raw: (workspaceId: string) => readonly string[]
  } {
    const headers = new Map<string, Record<string, unknown>>()
    const sessionPaths = new Map<string, string>()
    const paths: Record<string, string> = { 'w-src': SRC, 'w-dst': DST, 'w-gone': join(root, 'nope') }
    const entities = Object.entries(paths).map(([id, path]) => ({
      id,
      path,
      record: { sessionIds: [...(initial[id] ?? [])] },
      get sessionIds() {
        return this.record.sessionIds.filter((entry: string) => sessionPaths.get(entry) === path)
      },
      async attachSession(sessionId: string) {
        const cwd = String(headers.get(sessionId)?.cwd)
        if (cwd !== path) throw new Error(`cannot attach '${sessionId}': its cwd resolves to '${cwd}'`)
        if (!this.record.sessionIds.includes(sessionId)) this.record.sessionIds = [sessionId, ...this.record.sessionIds]
      },
      async detachSession(sessionId: string) {
        this.record.sessionIds = this.record.sessionIds.filter(entry => entry !== sessionId)
      },
    }))
    for (const [id, ids] of Object.entries(initial)) {
      for (const sessionId of ids) {
        sessionPaths.set(sessionId, paths[id]!)
        headers.set(sessionId, { type: 'session', id: sessionId, cwd: paths[id] })
      }
    }
    return {
      registry: {
        archivedSessionIds: [],
        list: () => entities,
        sessionPaths,
        headers,
        invalidSessionPaths: new Map(),
        missingSessionPaths: new Set(),
      },
      raw: (workspaceId: string) => entities.find(e => e.id === workspaceId)!.record.sessionIds,
    }
  }

  it('批量全部搬成：每条带 accounting=host-api，记账跟着走', async () => {
    const fake = fakeRegistry({ 'w-src': [S1, S2, S3], 'w-dst': [] })
    const res = (await handleMethod('session-move-batch', {
      sessionIds: [S1, S2, S3], targetWorkspaceId: 'w-dst',
    }, runtime({ registry: () => fake.registry }))) as BatchResult

    expect(res.ok).toBe(true)
    expect(res.moved).toBe(3)
    expect(res.items?.every(item => item.accounting === 'host-api')).toBe(true)
    expect(res.pendingRestart).toBeUndefined()
    // 宿主内存记账：目标三条、源清空
    expect(fake.raw('w-dst')).toEqual([S3, S2, S1])
    expect(fake.raw('w-src')).toEqual([])
  })

  it('批量混合 live：被跳过的那条记账原地不动，搬成的各记一条', async () => {
    const fake = fakeRegistry({ 'w-src': [S1, S2, S3], 'w-dst': [] })
    const res = (await handleMethod('session-move-batch', {
      sessionIds: [S1, S2, S3], targetWorkspaceId: 'w-dst',
    }, runtime({ live: [S2], registry: () => fake.registry }))) as BatchResult

    expect(res.ok).toBe(true)
    expect(res.moved).toBe(2)
    expect(res.failures).toHaveLength(1)
    expect(res.failures![0]).toMatchObject({ sessionId: S2, code: 'session-live' })
    // 口径不变
    expect(res.moved! + res.failures!.length).toBe(res.requested)
    // live 那条仍记在源工区，且日志原位
    expect(fake.raw('w-src')).toEqual([S2])
    expect(fake.raw('w-dst')).toEqual([S3, S1])
    expect(existsSync(join(dshHome, 'sessions', projectKey(SRC), S2))).toBe(true)
    // 履历只记真正搬走的两条
    expect(ledgerLines()).toBe(2)
  })

  it('私有面缺席（老宿主）→ 每条 file-fallback，顶层 pendingRestart:true', async () => {
    // 工区表带 sessionIds，兜底才能算出 healed
    writeFileSync(join(dshHome, 'storages', 'workspace.json'), JSON.stringify({
      tables: {
        workspaces: {
          'w-src': { path: SRC, title: '源工区', sessionIds: [S1, S2] },
          'w-dst': { path: DST, title: '目标工区', sessionIds: [] },
        },
      },
    }))
    const res = (await handleMethod('session-move-batch', {
      sessionIds: [S1, S2], targetWorkspaceId: 'w-dst',
    }, runtime())) as BatchResult

    expect(res.ok).toBe(true)
    expect(res.moved).toBe(2)
    expect(res.pendingRestart).toBe(true)
    expect(res.items?.every(item => item.accounting === 'file-fallback')).toBe(true)
    expect(res.items?.every(item => item.pendingRestart === true)).toBe(true)
    // 文件里目标头插、源清空
    const parsed = JSON.parse(readFileSync(join(dshHome, 'storages', 'workspace.json'), 'utf8')) as {
      tables: { workspaces: Record<string, { sessionIds: string[] }> }
    }
    expect(parsed.tables.workspaces['w-dst']!.sessionIds).toEqual([S2, S1])
    expect(parsed.tables.workspaces['w-src']!.sessionIds).toEqual([])
  })
})
