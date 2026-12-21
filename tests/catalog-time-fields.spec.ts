/**
 * session-catalog 语料时间字段（createdAt / lastActiveAt）回归。
 *
 * 钉住四件事：
 * 1. lastPromptAt 三级解析：live > cache 服务 > 缓存文件（与宿主 list_session 同口径）；
 * 2. lastActiveAt = max(createdAt, lastPromptAt)；非法值（0/null/NaN/字符串）当未知；
 * 3. 元数据全缺回落 createdAt（同官方 ?? 0）；孤立归档项 0/0；
 * 4. updatedAt 保持原值（= header.createdAt），只加字段不改旧字段。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { handleMethod, type CatalogItem, type StewardRuntime } from '../src/index.ts'

const cleanups: string[] = []
afterEach(() => {
  while (cleanups.length > 0) rmSync(cleanups.pop()!, { recursive: true, force: true })
})

function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'ms-time-fields-'))
  cleanups.push(home)
  return home
}

function baseRuntime(overrides: Partial<StewardRuntime>, home: string): StewardRuntime {
  return {
    config: () => ({ enabled: true, historyFiles: true, healthCheck: true, directDelete: false, columns: 3 }),
    dshHome: home,
    projectionStateFor: () => undefined,
    attribute: () => undefined,
    log: () => {},
    ...overrides,
    registry: overrides.registry!,
  }
}

/** 造一个只有指定服务的假上下文（get 抛错/缺席都当服务缺）。 */
function fakeCtx(services: Record<string, unknown>): { get(name: string): unknown } {
  return { get: (name: string) => services[name] }
}

function record(id: string, createdAt: number) {
  return { header: { id, version: 1, createdAt, cwd: 'X' }, live: false, persisted: true }
}

async function catalogItems(runtime: StewardRuntime): Promise<CatalogItem[]> {
  const res = await handleMethod('session-catalog', {}, runtime) as { ok: boolean; items?: CatalogItem[]; error?: string }
  expect(res.ok).toBe(true)
  return res.items!
}

describe('session-catalog 时间字段：三级解析', () => {
  it('live 命中：lastActiveAt = max(createdAt, lastPromptAt)，updatedAt 不变', async () => {
    const home = tempHome()
    const runtime = baseRuntime({
      registry: () => ({ archivedSessionIds: [] }),
      sessionQuery: () => ({
        listSessions: async () => [record('session-a', 1000)],
        getListMetadata: () => ({ lastPromptAt: 5000 }),
      }),
      ctx: fakeCtx({ sessions: { get: () => ({ id: 'session-a' }) } }),
    }, home)
    const items = await catalogItems(runtime)
    const a = items.find(i => i.sessionId === 'session-a')!
    expect(a.createdAt).toBe(1000)
    expect(a.lastActiveAt).toBe(5000)
    expect(a.updatedAt).toBe(1000)
  })

  it('cache 服务命中：getProjectionsFromCache 的 sessionListMetadata.lastPromptAt', async () => {
    const home = tempHome()
    const runtime = baseRuntime({
      registry: () => ({ archivedSessionIds: [] }),
      sessionQuery: () => ({
        listSessions: async () => [record('session-b', 1000)],
      }),
      ctx: fakeCtx({
        sessions: { get: () => undefined },
        sessionProjections: {
          getProjectionsFromCache: () => ({ values: { sessionListMetadata: { lastPromptAt: 7000 } } }),
        },
      }),
    }, home)
    const items = await catalogItems(runtime)
    const b = items.find(i => i.sessionId === 'session-b')!
    expect(b.lastActiveAt).toBe(7000)
  })

  it('文件回退命中：服务缺席时读逐条投影缓存文件', async () => {
    const home = tempHome()
    const dir = join(home, 'storages', 'session_projcache', 'sessions')
    mkdirSync(dir, { recursive: true })
    // catalog 的 id 带 session- 前缀，缓存文件名不带 —— 归一化后必须命中。
    writeFileSync(join(dir, 'abc123.json'), JSON.stringify({ record: { rows: { sessionListMetadata: { val: { lastPromptAt: 9000 } } } } }))
    const runtime = baseRuntime({
      registry: () => ({ archivedSessionIds: [] }),
      sessionQuery: () => ({
        listSessions: async () => [record('session-abc123', 1000)],
      }),
      ctx: fakeCtx({}),
    }, home)
    const items = await catalogItems(runtime)
    const c = items.find(i => i.sessionId === 'session-abc123')!
    expect(c.lastActiveAt).toBe(9000)
  })

  it('元数据全缺 → lastActiveAt 回落 createdAt', async () => {
    const home = tempHome()
    const runtime = baseRuntime({
      registry: () => ({ archivedSessionIds: [] }),
      sessionQuery: () => ({
        listSessions: async () => [record('session-d', 1000)],
      }),
      ctx: fakeCtx({}),
    }, home)
    const items = await catalogItems(runtime)
    const d = items.find(i => i.sessionId === 'session-d')!
    expect(d.createdAt).toBe(1000)
    expect(d.lastActiveAt).toBe(1000)
  })

  it('孤立归档项（只在归档集合）→ createdAt/lastActiveAt 0/0，仍列出', async () => {
    const home = tempHome()
    const runtime = baseRuntime({
      registry: () => ({ archivedSessionIds: ['session-orphan'] }),
      sessionQuery: () => ({
        listSessions: async () => [],
      }),
      ctx: fakeCtx({}),
    }, home)
    const items = await catalogItems(runtime)
    const o = items.find(i => i.sessionId === 'session-orphan')!
    expect(o.createdAt).toBe(0)
    expect(o.lastActiveAt).toBe(0)
    expect(o.archived).toBe(true)
  })

  it('lastPromptAt 非法值（0/null/字符串）当未知，回落 createdAt', async () => {
    const home = tempHome()
    const runtime = baseRuntime({
      registry: () => ({ archivedSessionIds: [] }),
      sessionQuery: () => ({
        listSessions: async () => [record('session-e1', 1000), record('session-e2', 1000), record('session-e3', 1000)],
        getListMetadata: (session: unknown) => {
          const id = (session as { id: string }).id
          if (id === 'session-e1') return { lastPromptAt: 0 }
          if (id === 'session-e2') return { lastPromptAt: null }
          // 字符串非法值：运行时行为测试，类型上 cast 成 number 以过 SwitchSessionQuery 契约。
          return { lastPromptAt: 'not-a-number' as unknown as number }
        },
      }),
      ctx: fakeCtx({ sessions: { get: (id: string) => ({ id }) } }),
    }, home)
    const items = await catalogItems(runtime)
    for (const id of ['session-e1', 'session-e2', 'session-e3']) {
      const item = items.find(i => i.sessionId === id)!
      expect(item.lastActiveAt).toBe(1000)
    }
  })
})
