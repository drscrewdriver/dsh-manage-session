/**
 * `host/workspace/accounting.ts` 契约（issue #7：移动后工区记账同步）。
 *
 * 假 registry 复刻宿主的两处关键语义：
 *  1. `sessionIds` getter 按 `sessionPaths` 做 cwd 校验过滤（F1/F2）；
 *  2. `attachSession` 校验 `headers.get(id).cwd`，预热没做就必失败（F3/F4）。
 * 第 2 条正是「去掉预热 → 用例 1 变红」的闸门。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  rawSessionIds,
  transferAccounting,
  type AccountingEntityFace,
  type AccountingRegistryFace,
} from '../src/host/workspace/accounting.ts'

const SESSION = 'session-77776666-5555-4444-3333-222211110000'
const SRC = 'E:\\test\\acc-src'
const DST = 'E:\\test\\acc-dst'

let root = ''
let dshHome = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ms-acct-'))
  dshHome = join(root, 'dsh')
  mkdirSync(join(dshHome, 'storages'), { recursive: true })
})
afterEach(() => {
  try { rmSync(root, { recursive: true, force: true }) } catch { /* noop */ }
})

/** 假工区实体：getter 按 `sessionPaths` 过滤，attach 校验 header 的 cwd。 */
class FakeEntity implements AccountingEntityFace {
  readonly record: { sessionIds: string[] }
  attachCalls: string[] = []
  detachCalls: string[] = []
  /** attach 那一刻看到的 header cwd（= 预热是否生效的证据）。 */
  cwdSeenAtAttach: string[] = []
  onAttach?: (id: string) => void
  onDetach?: (id: string) => void
  constructor(
    readonly id: string,
    readonly path: string,
    sessionIds: string[],
    private readonly face: { sessionPaths?: Map<string, string>; headers?: Map<string, Record<string, unknown>> },
  ) {
    this.record = { sessionIds: [...sessionIds] }
  }
  get sessionIds(): readonly string[] {
    const paths = this.face.sessionPaths
    if (paths === undefined) return this.record.sessionIds
    return this.record.sessionIds.filter(id => paths.get(id) === this.path)
  }
  async attachSession(id: string): Promise<void> {
    this.attachCalls.push(id)
    const header = this.face.headers?.get(id)
    this.cwdSeenAtAttach.push(String(header?.cwd))
    this.onAttach?.(id)
    // 宿主语义：cwd 校验不通过直接抛错（预热缺失时就是这条）
    if (header === undefined || header.cwd !== this.path) {
      throw new Error(`cannot attach '${id}' to '${this.path}': its cwd resolves to '${String(header?.cwd)}'`)
    }
    if (!this.record.sessionIds.includes(id)) this.record.sessionIds = [id, ...this.record.sessionIds]
  }
  async detachSession(id: string): Promise<void> {
    this.detachCalls.push(id)
    this.onDetach?.(id)
    this.record.sessionIds = this.record.sessionIds.filter(entry => entry !== id)
  }
}

/** v3 entity: no `path` at all; main directory lives on the default environment. */
class PathlessEntity implements AccountingEntityFace {
  readonly record: { sessionIds: string[] }
  readonly defaultEnvironmentId: string
  attachCalls: string[] = []
  detachCalls: string[] = []
  constructor(
    readonly id: string,
    defaultEnvironmentId: string,
    sessionIds: string[],
    private readonly face: { sessionPaths?: Map<string, string>; headers?: Map<string, Record<string, unknown>> },
    private readonly expectedPath?: string,
  ) {
    this.defaultEnvironmentId = defaultEnvironmentId
    this.record = { sessionIds: [...sessionIds] }
  }
  get sessionIds(): readonly string[] {
    if (this.expectedPath === undefined || this.face.sessionPaths === undefined) return this.record.sessionIds
    return this.record.sessionIds.filter(id => this.face.sessionPaths!.get(id) === this.expectedPath)
  }
  async attachSession(id: string): Promise<void> {
    this.attachCalls.push(id)
    if (this.expectedPath !== undefined) {
      const header = this.face.headers?.get(id)
      if (header === undefined || header.cwd !== this.expectedPath) {
        throw new Error(`cannot attach '${id}': cwd resolves to '${String(header?.cwd)}', expected '${this.expectedPath}'`)
      }
    }
    if (!this.record.sessionIds.includes(id)) this.record.sessionIds = [id, ...this.record.sessionIds]
  }
  async detachSession(id: string): Promise<void> {
    this.detachCalls.push(id)
    this.record.sessionIds = this.record.sessionIds.filter(entry => entry !== id)
  }
}

interface Harness {
  registry: AccountingRegistryFace
  src: FakeEntity
  dst: FakeEntity
  other: FakeEntity
}

/** 造 registry：源工区记着会话（历史脏数据可多个），目标为空。 */
function harness(opts: { sources?: number } = {}): Harness {
  const face: { sessionPaths: Map<string, string>; headers: Map<string, Record<string, unknown>> } = {
    sessionPaths: new Map([[SESSION, SRC]]),
    headers: new Map([[SESSION, { type: 'session', id: SESSION, cwd: SRC }]]),
  }
  const sourceCount = opts.sources ?? 1
  const src = new FakeEntity('w-src', SRC, sourceCount >= 1 ? [SESSION] : [], face)
  const other = new FakeEntity('w-other', 'E:\\test\\acc-other', sourceCount >= 2 ? [SESSION] : [], face)
  const dst = new FakeEntity('w-dst', DST, [], face)
  const registry: AccountingRegistryFace = {
    archivedSessionIds: [],
    list: () => [src, other, dst],
    sessionPaths: face.sessionPaths,
    headers: face.headers,
    invalidSessionPaths: new Map(),
    missingSessionPaths: new Set(),
  }
  return { registry, src, dst, other }
}

/** 一次移动的输入（header 已是改写后的形态）。 */
function input(h: Harness, extra: Partial<Parameters<typeof transferAccounting>[0]> = {}) {
  return {
    registry: h.registry,
    dshHome,
    sessionId: SESSION,
    target: { id: h.dst.id, path: DST },
    header: { type: 'session', id: SESSION, cwd: DST },
    previousHeader: { type: 'session', id: SESSION, cwd: SRC },
    ...extra,
  }
}

describe('rawSessionIds（必须读原始记账，不能读 getter）', () => {
  it('优先 record.sessionIds，缺席退回 getter', () => {
    const face = { sessionPaths: new Map([[SESSION, SRC]]) }
    const entity = new FakeEntity('w-src', SRC, [SESSION], face)
    // getter 已按 cwd 过滤
    expect(entity.sessionIds).toEqual([SESSION])
    expect(rawSessionIds(entity)).toEqual([SESSION])
    // 把索引指到别处后 getter 过滤掉，raw 仍然读得到
    face.sessionPaths.set(SESSION, DST)
    expect(entity.sessionIds).toEqual([])
    expect(rawSessionIds(entity)).toEqual([SESSION])
    // 没有 record 的老实体退回 getter
    const legacy: AccountingEntityFace = { id: 'w', path: SRC, sessionIds: [SESSION] }
    expect(rawSessionIds(legacy)).toEqual([SESSION])
  })
})

describe('transferAccounting 主路径', () => {
  it('预热 → attach 头插 → detach 来源；返回 host-api 与 from', async () => {
    const h = harness()
    const res = await transferAccounting(input(h))

    expect(res).toMatchObject({ ok: true, mode: 'host-api', healed: 1 })
    expect(res.from).toEqual({ workspaceId: 'w-src', path: SRC })
    expect(res.pendingRestart).toBeUndefined()
    // 目标工区 raw 头插
    expect(rawSessionIds(h.dst)[0]).toBe(SESSION)
    // 源工区 raw 已清
    expect(rawSessionIds(h.src)).not.toContain(SESSION)
    // 预热在 attach 之前生效：attach 那一刻读到的 cwd 已是目标路径
    expect(h.dst.cwdSeenAtAttach).toEqual([DST])
    // 索引已刷成目标 canonical path
    expect(h.registry.sessionPaths?.get(SESSION)).toBe(DST)
  })

  it('历史脏数据（两个工区都记着）→ 两个都 detach，healed=2', async () => {
    const h = harness({ sources: 2 })
    const res = await transferAccounting(input(h))
    expect(res).toMatchObject({ ok: true, healed: 2 })
    expect(h.src.detachCalls).toEqual([SESSION])
    expect(h.other.detachCalls).toEqual([SESSION])
    expect(rawSessionIds(h.src)).not.toContain(SESSION)
    expect(rawSessionIds(h.other)).not.toContain(SESSION)
    expect(rawSessionIds(h.dst)).toEqual([SESSION])
  })

  it('v3 无 path 实体：用 target.path 预热，attach/detach 走公开方法并成功', async () => {
    const face = {
      sessionPaths: new Map<string, string>([[SESSION, SRC]]),
      headers: new Map<string, Record<string, unknown>>([[SESSION, { type: 'session', id: SESSION, cwd: SRC }]]),
    }
    const src = new PathlessEntity('w-src', 'env-src', [SESSION], face)
    const dst = new PathlessEntity('w-dst', 'env-dst', [], face, DST)
    const registry: AccountingRegistryFace = { list: () => [src, dst], sessionPaths: face.sessionPaths, headers: face.headers }

    const res = await transferAccounting({
      registry,
      dshHome,
      sessionId: SESSION,
      target: { id: 'w-dst', path: DST },
      header: { type: 'session', id: SESSION, cwd: DST },
      previousHeader: { type: 'session', id: SESSION, cwd: SRC },
    })
    expect(res).toMatchObject({ ok: true, mode: 'host-api', healed: 1 })
    expect(res.from).toEqual({ workspaceId: 'w-src' })
    expect(dst.attachCalls).toEqual([SESSION])
    expect(src.detachCalls).toEqual([SESSION])
    expect(rawSessionIds(dst)).toEqual([SESSION])
    expect(rawSessionIds(src)).toEqual([])
    expect(face.sessionPaths.get(SESSION)).toBe(DST)
    expect(face.headers.get(SESSION)?.cwd).toBe(DST)
  })
})

describe('transferAccounting 失败回滚', () => {
  it('attach 抛错 → 来源一个没变、目标未挂上、索引回到移动前', async () => {
    const h = harness()
    h.registry.invalidSessionPaths!.set(SESSION, 'stale reason')
    h.dst.onAttach = () => { throw new Error('attach boom') }
    const res = await transferAccounting(input(h))

    expect(res.ok).toBe(false)
    expect(res.error).toContain('attach boom')
    expect(rawSessionIds(h.src)).toEqual([SESSION])
    expect(rawSessionIds(h.dst)).toEqual([])
    expect(h.src.detachCalls).toEqual([])
    // 索引回到移动前：canonical path 是源、header 是旧 header
    expect(h.registry.sessionPaths?.get(SESSION)).toBe(SRC)
    expect(h.registry.headers?.get(SESSION)).toMatchObject({ cwd: SRC })
    expect(h.registry.invalidSessionPaths?.get(SESSION)).toBe('stale reason')
  })

  it('第二条 detach 抛错 → 第一条来源被重新 attach、目标被 detach、返回失败', async () => {
    const h = harness({ sources: 2 })
    // 第二个来源 detach 必炸
    h.other.onDetach = () => { throw new Error('detach boom') }
    const res = await transferAccounting(input(h))

    expect(res.ok).toBe(false)
    expect(res.error).toContain('detach boom')
    // 第一条来源被挂回去了
    expect(h.src.attachCalls).toEqual([SESSION])
    expect(rawSessionIds(h.src)).toEqual([SESSION])
    // 目标被撤销（来源恢复成功后才做）
    expect(h.dst.detachCalls).toEqual([SESSION])
    expect(rawSessionIds(h.dst)).toEqual([])
    // 索引回到移动前
    expect(h.registry.sessionPaths?.get(SESSION)).toBe(SRC)
    expect(h.registry.headers?.get(SESSION)).toMatchObject({ cwd: SRC })
  })

  it('来源恢复失败时不再 detach 目标（避免两边都没有）', async () => {
    const h = harness({ sources: 2 })
    h.other.onDetach = () => { throw new Error('detach boom') }
    h.src.onAttach = () => { throw new Error('reattach boom') }
    const res = await transferAccounting(input(h))
    expect(res.ok).toBe(false)
    expect(res.error).toContain('reattach boom')
    // 目标未被 detach（宁可双记账也不留「两边都没有」）
    expect(h.dst.detachCalls).toEqual([])
    expect(rawSessionIds(h.dst)).toEqual([SESSION])
  })
})

describe('transferAccounting 兜底（私有面缺席）', () => {
  /** 造一份真实 workspace.json。 */
  function seedWorkspaceFile(): void {
    writeFileSync(join(dshHome, 'storages', 'workspace.json'), JSON.stringify({
      unit: 'x',
      global: { archivedSessionIds: [] },
      tables: {
        workspaces: {
          'w-src': { path: SRC, title: '源工区', sessionIds: [SESSION, 'session-keep'], createdAt: 'c1' },
          'w-other': { path: 'E:\\test\\acc-other', title: '第三区', sessionIds: [SESSION] },
          'w-dst': { path: DST, title: '目标工区', sessionIds: ['session-other'], createdAt: 'c2' },
        },
      },
    }))
  }

  it('无 sessionPaths/headers → file-fallback + pendingRestart，全表恰好一次、目标 index 0', async () => {
    seedWorkspaceFile()
    const face = { sessionPaths: new Map<string, string>(), headers: new Map<string, Record<string, unknown>>() }
    const src = new FakeEntity('w-src', SRC, [SESSION], face)
    const dst = new FakeEntity('w-dst', DST, [], face)
    const registry: AccountingRegistryFace = { list: () => [src, dst] }

    const res = await transferAccounting(input({ registry, src, dst, other: src }))
    // 两个工区都记着该会话（历史脏数据），兜底把它们一起清掉
    expect(res).toMatchObject({ ok: true, mode: 'file-fallback', pendingRestart: true, healed: 2 })
    // 内存里的假实体没被动过（兜底只改文件）
    expect(rawSessionIds(dst)).toEqual([])

    const parsed = JSON.parse(readFileSync(join(dshHome, 'storages', 'workspace.json'), 'utf8')) as {
      unit: string
      global: unknown
      tables: { workspaces: Record<string, { sessionIds: string[]; title: string; createdAt?: string }> }
    }
    const table = parsed.tables.workspaces
    expect(table['w-dst']!.sessionIds[0]).toBe(SESSION)
    expect(table['w-src']!.sessionIds).toEqual(['session-keep'])
    expect(table['w-other']!.sessionIds).toEqual([])
    // 其它字段一个不动
    expect(table['w-dst']!.title).toBe('目标工区')
    expect(table['w-dst']!.createdAt).toBe('c2')
    expect(parsed.unit).toBe('x')
    // 全表恰好一次
    const holders = Object.entries(table).filter(([, row]) => row.sessionIds.includes(SESSION))
    expect(holders.map(([id]) => id)).toEqual(['w-dst'])
    // 备份存在（editWorkspaceDocument 的协议）
    expect(readdirSync(join(dshHome, 'storages')).some(name => name.startsWith('workspace.json.bak-'))).toBe(true)
  })

  it('registry 整个缺席也走兜底（老宿主）', async () => {
    seedWorkspaceFile()
    const res = await transferAccounting({
      registry: undefined,
      dshHome,
      sessionId: SESSION,
      target: { id: 'w-dst', path: DST },
      header: { type: 'session', id: SESSION, cwd: DST },
      previousHeader: { type: 'session', id: SESSION, cwd: SRC },
    })
    expect(res).toMatchObject({ ok: true, mode: 'file-fallback', pendingRestart: true })
  })

  it('目标工区不在工区表里 → 兜底返回失败而非假成功', async () => {
    seedWorkspaceFile()
    const res = await transferAccounting({
      registry: { list: () => [] },
      dshHome,
      sessionId: SESSION,
      target: { id: 'w-missing', path: DST },
      header: { type: 'session', id: SESSION, cwd: DST },
      previousHeader: { type: 'session', id: SESSION, cwd: SRC },
    })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('w-missing')
    // 文件没被写坏
    const parsed = JSON.parse(readFileSync(join(dshHome, 'storages', 'workspace.json'), 'utf8')) as {
      tables: { workspaces: Record<string, { sessionIds: string[] }> }
    }
    expect(parsed.tables.workspaces['w-src']!.sessionIds).toContain(SESSION)
  })
})
