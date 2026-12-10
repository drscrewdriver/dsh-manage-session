/**
 * `session-move-workspace` 路由层契约：拒绝条件、成功路径、履历落盘。
 *
 * 用真实临时 dshHome（真 zstd 日志 + 真 workspace.json），不 mock 磁盘 ——
 * 移动是写宿主私有存储的动作，桩化到那个程度就测不出真问题了。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { handleMethod, methodEnabled, ROW_ACTION_METHODS, type StewardRuntime } from '../src/index.ts'
import { DEFAULT_CONFIG } from '../src/config.ts'
import { TitleMemo } from '../src/host/catalog/title-source.ts'
import { moveLedgerPath, projectKey } from '../src/host/workspace/move.ts'

const SESSION = 'session-99998888-7777-6666-5555-444433332222'
const SRC = 'E:\\test\\ws-src'
const DST = 'E:\\test\\ws-dst'

let root = ''
let dshHome = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ms-route-'))
  dshHome = join(root, 'dsh')
  // 工区表：两个工区（含一个指向不存在目录的坏目标）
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
  // 会话日志
  const dir = join(dshHome, 'sessions', projectKey(SRC), SESSION)
  mkdirSync(dir, { recursive: true })
  const body = [
    JSON.stringify({ type: 'session', version: 4, id: SESSION, createdAt: 1, cwd: SRC }),
    JSON.stringify({ type: 'session/user', seq: 1, text: 'hi' }),
    '',
  ].join('\n')
  const payload = zstdCompressSync(Buffer.from(body, 'utf8'))
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), payload)
  beforeBytes = payload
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
          // 宿主 0.2.x 的真实形态：list(): Session[]（不是 { byId }）。
          // 按 byId 造桩会把 live 守卫的 bug 一起钉进断言里（issue #6）。
          return { list: () => (input.live ?? []).map(id => ({ id })) }
        }
        if (name === 'sessionController') return undefined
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

/** 移动前源日志字节（回滚断言用；beforeEach 里赋值）。 */
let beforeBytes: Buffer

/** 假工区实体：复刻宿主的「记账 ∩ cwd 校验」语义。 */
interface FakeEntity {
  id: string
  path: string
  record: { sessionIds: string[] }
  /** 宿主 getter 语义：按 sessionPaths 做 cwd 校验过滤。 */
  readonly sessionIds: readonly string[]
  attachSession(id: string): Promise<void>
  detachSession(id: string): Promise<void>
}

/** 假 registry + 观察面。 */
function fakeRegistry(opts: { failAttach?: boolean; onList?: () => void } = {}): {
  registry: NonNullable<ReturnType<StewardRuntime['registry']>>
  raw: (workspaceId: string) => readonly string[]
  attachCwdSeen: string[]
} {
  const headers = new Map<string, Record<string, unknown>>()
  const sessionPaths = new Map<string, string>([[SESSION, SRC]])
  headers.set(SESSION, { type: 'session', id: SESSION, cwd: SRC })
  const attachCwdSeen: string[] = []
  const make = (id: string, path: string, sessionIds: string[]): FakeEntity => ({
    id,
    path,
    record: { sessionIds },
    get sessionIds() {
      return this.record.sessionIds.filter(entry => sessionPaths.get(entry) === path)
    },
    async attachSession(sessionId: string) {
      const cwd = String(headers.get(sessionId)?.cwd)
      attachCwdSeen.push(cwd)
      if (opts.failAttach === true) throw new Error('attach boom')
      // 宿主语义：cwd 校验不过就抛（预热缺失时正是这条）
      if (cwd !== path) throw new Error(`cannot attach '${sessionId}': its cwd resolves to '${cwd}'`)
      if (!this.record.sessionIds.includes(sessionId)) this.record.sessionIds = [sessionId, ...this.record.sessionIds]
    },
    async detachSession(sessionId: string) {
      this.record.sessionIds = this.record.sessionIds.filter(entry => entry !== sessionId)
    },
  })
  const entities = [
    make('w-src', SRC, [SESSION]),
    make('w-dst', DST, []),
    make('w-gone', join(root, 'nope'), []),
  ]
  return {
    registry: {
      archivedSessionIds: [],
      list: () => {
        opts.onList?.()
        return entities
      },
      sessionPaths,
      headers,
      invalidSessionPaths: new Map(),
      missingSessionPaths: new Set(),
    },
    raw: (workspaceId: string) => entities.find(e => e.id === workspaceId)!.record.sessionIds,
    attachCwdSeen,
  }
}

describe('session-workspaces-list', () => {
  it('在册且返回 id/title/path', async () => {
    expect(ROW_ACTION_METHODS).toContain('session-workspaces-list')
    expect(methodEnabled('session-workspaces-list', { ...DEFAULT_CONFIG, historyFiles: false })).toBe(true)
    const res = (await handleMethod('session-workspaces-list', {}, runtime())) as {
      ok: boolean; items: { id: string; title: string; path: string }[]
    }
    expect(res.ok).toBe(true)
    expect(res.items).toHaveLength(3)
    expect(res.items.find(i => i.id === 'w-dst')).toMatchObject({ title: '目标工区', path: DST })
  })
})

describe('session-move-workspace 拒绝条件', () => {
  const reject = async (input: Parameters<typeof runtime>[0], body: unknown) => {
    const res = (await handleMethod('session-move-workspace', body, runtime(input))) as {
      ok: boolean; code?: string; error?: string
    }
    expect(res.ok).toBe(false)
    return res
  }

  it('缺参 / 目标工区不存在 / 目标目录不存在', async () => {
    expect((await reject({}, { sessionId: SESSION })).error).toContain('targetWorkspaceId')
    expect((await reject({}, { targetWorkspaceId: 'w-dst' })).error).toContain('sessionId')
    expect((await reject({}, { sessionId: SESSION, targetWorkspaceId: 'nope' })).error).toContain('目标工区不存在')
    expect((await reject({}, { sessionId: SESSION, targetWorkspaceId: 'w-gone' })).error).toContain('目录不存在')
  })

  it('live 会话拒绝且不改盘', async () => {
    const res = await reject({ live: [SESSION] }, { sessionId: SESSION, targetWorkspaceId: 'w-dst' })
    expect(res.code).toBe('session-live')
    expect(existsSync(join(dshHome, 'sessions', projectKey(SRC), SESSION))).toBe(true)
    expect(existsSync(join(dshHome, 'sessions', projectKey(DST), SESSION))).toBe(false)
  })

  it('归档不再是拒绝条件，但归档 + live 仍按 live 拒（#4）', async () => {
    const res = await reject({ archived: [SESSION], live: [SESSION] }, { sessionId: SESSION, targetWorkspaceId: 'w-dst' })
    expect(res.code).toBe('session-live')
  })

  it('找不到日志 → log-not-found', async () => {
    rmSync(join(dshHome, 'sessions'), { recursive: true, force: true })
    const res = await reject({}, { sessionId: SESSION, targetWorkspaceId: 'w-dst' })
    expect(res.code).toBe('log-not-found')
  })
})

describe('session-move-workspace 成功路径', () => {
  it('改 cwd + 搬目录 + 落履历 + 旧目录进备份', async () => {
    const res = (await handleMethod('session-move-workspace', {
      sessionId: SESSION, targetWorkspaceId: 'w-dst',
    }, runtime())) as {
      ok: boolean; to?: { workspaceId: string; path: string }; ledgerPath?: string; backupDir?: string
      bytes?: number; frames?: number; priorArchived?: boolean
    }
    expect(res.ok).toBe(true)
    expect(res.to).toMatchObject({ workspaceId: 'w-dst', path: DST })

    // 新位置日志 cwd 已改
    const newDir = join(dshHome, 'sessions', projectKey(DST), SESSION)
    const header = JSON.parse(
      zstdDecompressSync(readFileSync(join(newDir, 'session.v4.jsonl.zstd'))).toString('utf8').split('\n')[0]!,
    ) as { cwd: string; id: string }
    expect(header.cwd).toBe(DST)
    expect(header.id).toBe(SESSION)

    // 旧位置已清空
    expect(existsSync(join(dshHome, 'sessions', projectKey(SRC), SESSION))).toBe(false)

    // 履历文件已建且有记录
    expect(res.ledgerPath).toBe(moveLedgerPath(dshHome))
    const lines = readFileSync(moveLedgerPath(dshHome), 'utf8').trim().split('\n')
    expect(lines).toHaveLength(1)
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>
    expect(entry).toMatchObject({
      sessionId: SESSION,
      fromWorkspaceId: 'w-src',
      toWorkspaceId: 'w-dst',
      fromProjectKey: projectKey(SRC),
      toProjectKey: projectKey(DST),
    })
    expect(typeof entry.bytes).toBe('number')
    // 单帧日志也走帧校验；未归档会话的履历记 priorArchived=false
    expect(res.frames).toBe(1)
    expect(entry.priorArchived).toBe(false)

    // 备份目录里有旧日志
    expect(existsSync(join(res.backupDir!, SESSION, 'session.v4.jsonl.zstd'))).toBe(true)

    // 履历可经路由读回
    const ledger = (await handleMethod('session-move-ledger-list', {}, runtime())) as {
      ok: boolean; items: { sessionId: string }[]
    }
    expect(ledger.ok).toBe(true)
    expect(ledger.items[0]!.sessionId).toBe(SESSION)
  })

  it('归档会话可以移动，履历记 priorArchived（#4）', async () => {
    const res = (await handleMethod('session-move-workspace', {
      sessionId: SESSION, targetWorkspaceId: 'w-dst',
    }, runtime({ archived: [SESSION] }))) as { ok: boolean; priorArchived?: boolean; to?: { workspaceId: string } }
    expect(res.ok).toBe(true)
    expect(res.priorArchived).toBe(true)
    expect(res.to?.workspaceId).toBe('w-dst')
    const entry = JSON.parse(readFileSync(moveLedgerPath(dshHome), 'utf8').trim().split('\n')[0]!) as Record<string, unknown>
    expect(entry.priorArchived).toBe(true)
    expect(existsSync(join(dshHome, 'sessions', projectKey(DST), SESSION))).toBe(true)
  })

  it('成功路径同步宿主记账（issue #7）：目标头插、源清空、返回 accounting=host-api', async () => {
    const fake = fakeRegistry()
    const res = (await handleMethod('session-move-workspace', {
      sessionId: SESSION, targetWorkspaceId: 'w-dst',
    }, runtime({ registry: () => fake.registry }))) as {
      ok: boolean; accounting?: string; healed?: number; pendingRestart?: boolean
      from?: { workspaceId: string }; to?: { workspaceId: string }
    }
    expect(res.ok).toBe(true)
    expect(res.accounting).toBe('host-api')
    expect(res.healed).toBe(1)
    expect(res.pendingRestart).toBeUndefined()
    // from 由记账的原始槽位反查（不是 cwd 字符串比对）
    expect(res.from?.workspaceId).toBe('w-src')
    // 宿主内存记账：目标有、源无
    expect(fake.raw('w-dst')).toContain(SESSION)
    expect(fake.raw('w-src')).not.toContain(SESSION)
    // 预热用的是实体 canonical path，attach 那一刻 header.cwd 已是目标路径
    expect(fake.attachCwdSeen).toEqual([DST])
    // 履历带上记账诊断面
    const entry = JSON.parse(readFileSync(moveLedgerPath(dshHome), 'utf8').trim().split('\n')[0]!) as Record<string, unknown>
    expect(entry.accounting).toBe('host-api')
    expect(entry.healed).toBe(1)
    expect(entry.fromWorkspaceId).toBe('w-src')
  })

  it('记账失败 → 物理日志真回滚，code=accounting-failed，履历不写', async () => {
    const fake = fakeRegistry({ failAttach: true })
    const res = (await handleMethod('session-move-workspace', {
      sessionId: SESSION, targetWorkspaceId: 'w-dst',
    }, runtime({ registry: () => fake.registry }))) as { ok: boolean; code?: string; error?: string }
    expect(res.ok).toBe(false)
    expect(res.code).toBe('accounting-failed')
    expect(res.error).toContain('已回滚日志')
    // 日志回到原位，字节与移动前一致
    const back = join(dshHome, 'sessions', projectKey(SRC), SESSION, 'session.v4.jsonl.zstd')
    expect(existsSync(back)).toBe(true)
    expect(readFileSync(back).equals(beforeBytes)).toBe(true)
    // 目标位置无残留
    expect(existsSync(join(dshHome, 'sessions', projectKey(DST), SESSION))).toBe(false)
    // 记账没写成：源工区仍持有
    expect(fake.raw('w-src')).toContain(SESSION)
    // 失败不落履历
    expect(existsSync(moveLedgerPath(dshHome))).toBe(false)
  })

  it('记账失败且回滚也失败 → code=accounting-unrecoverable，错误含两边原因', async () => {
    // 记账开始时（list 那一刻）在旧位置放一个非空目录，模拟「有别的进程抢先占了原位」：
    // rollbackMoveLog 的 rename 目标非空 → 必然失败。
    const fake = fakeRegistry({
      failAttach: true,
      onList: () => {
        const squatter = join(dshHome, 'sessions', projectKey(SRC), SESSION)
        mkdirSync(squatter, { recursive: true })
        writeFileSync(join(squatter, 'squatter.txt'), 'occupied')
      },
    })
    const res = (await handleMethod('session-move-workspace', {
      sessionId: SESSION, targetWorkspaceId: 'w-dst',
    }, runtime({ registry: () => fake.registry }))) as { ok: boolean; code?: string; error?: string }
    expect(res.ok).toBe(false)
    expect(res.code).toBe('accounting-unrecoverable')
    expect(res.error).toContain('记账失败')
    expect(res.error).toContain('日志回滚也失败')
    // 不可恢复时不谎报成功，也不写履历
    expect(existsSync(moveLedgerPath(dshHome))).toBe(false)
  })

  it('移回原工区是第二次移动，履历累计两条', async () => {
    const rt = runtime()
    await handleMethod('session-move-workspace', { sessionId: SESSION, targetWorkspaceId: 'w-dst' }, rt)
    const back = (await handleMethod('session-move-workspace', { sessionId: SESSION, targetWorkspaceId: 'w-src' }, rt)) as {
      ok: boolean
    }
    expect(back.ok).toBe(true)
    const lines = readFileSync(moveLedgerPath(dshHome), 'utf8').trim().split('\n')
    expect(lines).toHaveLength(2)
    // 第三次读面板时标题 memo 已失效（host 侧 invalidate 被调用）
    expect(rt.titles?.get(SESSION)).toBeUndefined()
  })
})
