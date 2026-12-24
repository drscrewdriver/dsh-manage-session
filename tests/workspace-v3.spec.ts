/**
 * Workspace v3 compatibility: read workspace rows from environments, resolve a
 * pathless entity's main directory, keep the archive-registry subclass loadable on
 * alpha.1 (indexHeaders plural, no singular base method), and restore bookkeeping.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readWorkspaceRows } from '../src/host/workspace/move.ts'
import { entityPathFor } from '../src/index.ts'

const { FakeWorkspaceRegistry } = vi.hoisted(() => {
  class FakeWorkspaceRegistry {
    ctx: unknown
    headers = new Map<string, { id?: string; cwd?: string }>()
    constructor(ctx: unknown) { this.ctx = ctx }
    async sessionKnown(id: string): Promise<boolean> { return this.headers.has(id) }
    // alpha.1 base surface: plural only, no indexHeader singular.
    indexHeaders(headers: readonly { id?: string; cwd?: string }[]): void {
      for (const header of headers) if (header.id !== undefined) this.headers.set(header.id, header)
    }
    async listStoredHeaders() { return [...this.headers.values()] }
  }
  return { FakeWorkspaceRegistry }
})
vi.mock('@deepseek-ai/dsh-workspace', () => ({ WorkspaceRegistry: FakeWorkspaceRegistry }))

const roots: string[] = []
function tempRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}
afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* noop */ }
  }
})

describe('workspace v3 rows and entityPathFor', () => {
  it('readWorkspaceRows resolves defaultEnvironmentId → dir resource and skips unresolved rows', () => {
    const home = tempRoot('ms-v3-rows-')
    mkdirSync(join(home, 'storages'), { recursive: true })
    writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({
      tables: {
        workspaces: {
          wv3: { defaultEnvironmentId: 'env-v3', title: 'V3', sessionIds: ['s1'] },
          missing: { defaultEnvironmentId: 'gone', title: 'Gone', sessionIds: [] },
          legacy: { path: 'E:\\legacy', sessionIds: [] },
        },
        environments: {
          'env-v3': { resources: [{ kind: 'dir', path: 'E:\\v3-main' }] },
        },
      },
    }))
    expect(readWorkspaceRows(home)).toEqual([
      { id: 'legacy', path: 'E:\\legacy', title: 'E:\\legacy' },
      { id: 'wv3', path: 'E:\\v3-main', title: 'V3' },
    ])
  })

  it('entityPathFor prefers legacy path, then environments.mainDirectory(defaultEnvironmentId), then target.path', () => {
    const calls: string[] = []
    const runtime = {
      registry: () => ({
        list: () => [
          { id: 'legacy', path: 'E:/legacy/entity', sessionIds: [] },
          { id: 'v3', defaultEnvironmentId: 'env-v3', sessionIds: [] },
          { id: 'broken', defaultEnvironmentId: 'env-bad', sessionIds: [] },
        ],
        environments: {
          mainDirectory(id: string) {
            calls.push(id)
            if (id === 'env-v3') return 'E:/v3/from-env'
            throw new Error('environment vanished')
          },
        },
      }),
    } as never
    expect(entityPathFor(runtime, { id: 'legacy', path: 'E:/legacy/row', title: 'L' })).toBe('E:/legacy/entity')
    expect(entityPathFor(runtime, { id: 'v3', path: 'E:/v3/row', title: 'V' })).toBe('E:/v3/from-env')
    expect(entityPathFor(runtime, { id: 'broken', path: 'E:/broken/row', title: 'B' })).toBe('E:/broken/row')
    expect(calls).toContain('env-v3')
  })
})

describe('archive-registry subclass on alpha.1 (only base indexHeaders)', () => {
  it('loads, filters tombstoned headers, delegates to plural base, and sessionKnown/deleteSession do not throw', async () => {
    const modulePath = '../src/host/registry/archive-registry.ts'
    const { StewardWorkspaceRegistry } = await import(modulePath) as {
      StewardWorkspaceRegistry: new (ctx: unknown) => any,
    }
    const ctx = { get: () => undefined, logger: { info() {}, warn() {} } }
    const registry = new StewardWorkspaceRegistry(ctx)
    const parent = Object.getPrototypeOf(StewardWorkspaceRegistry.prototype)
    expect(Object.getOwnPropertyDescriptor(parent, 'indexHeader')).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(parent, 'indexHeaders')).toBeDefined()

    registry.headers.set('known', { id: 'known', cwd: '/srv/known' })
    expect(await registry.sessionKnown('known')).toBe(true)
    expect(await registry.sessionKnown('absent')).toBe(false)

    // Reverted super.indexHeader would throw here because the alpha.1 base has no such method.
    await registry.indexHeader({ id: 'fresh', cwd: '/srv/fresh' })
    expect(registry.headers.get('fresh')).toMatchObject({ cwd: '/srv/fresh' })
    registry.deletedSessionIds.add('dead')
    await registry.indexHeader({ id: 'dead', cwd: '/srv/dead' })
    expect(registry.headers.has('dead')).toBe(false)

    const unknown = await registry.deleteSession('absent')
    expect(unknown).toMatchObject({ ok: true, skipped: true })
    const known = await registry.deleteSession('known')
    expect(known).toMatchObject({ ok: true })
  })
})

describe('session-purge restoreBookkeeping on v3', () => {
  it('matches a workspace cwd through its env dir (and legacy path), without adding path fields', async () => {
    const home = tempRoot('ms-v3-purge-')
    mkdirSync(join(home, 'storages'), { recursive: true })
    const file = join(home, 'storages', 'workspace.json')
    writeFileSync(file, JSON.stringify({
      global: { archivedSessionIds: [] },
      tables: {
        workspaces: {
          wv3: { defaultEnvironmentId: 'env-v3', title: 'V3', sessionIds: ['session-keep'] },
          wlegacy: { path: 'E:/legacy', title: 'L', sessionIds: [] },
        },
        environments: {
          'env-v3': { resources: [{ kind: 'dir', path: 'E:/v3-main' }] },
        },
      },
    }))
    const oldHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
    try {
      const purgePath = '../scripts/session-purge.mjs'
      const purge = await import(purgePath) as { restoreBookkeeping: (ids: string[], cwdById: Map<string, string>) => void }
      purge.restoreBookkeeping(
        ['session-v3', 'session-legacy'],
        new Map([['session-v3', 'E:/v3-main'], ['session-legacy', 'E:/legacy']]),
      )
      const after = JSON.parse(readFileSync(file, 'utf8')) as {
        global: { archivedSessionIds: string[] },
        tables: { workspaces: Record<string, { sessionIds: string[]; path?: string; defaultEnvironmentId?: string }> },
      }
      expect(after.tables.workspaces.wv3!.sessionIds).toEqual(['session-keep', 'session-v3'])
      expect(after.tables.workspaces.wv3!.path).toBeUndefined()
      expect(after.tables.workspaces.wlegacy!.sessionIds).toEqual(['session-legacy'])
      expect(after.global.archivedSessionIds).toEqual(['session-legacy', 'session-v3'])
    } finally {
      if (oldHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = oldHome
    }
  })
})
