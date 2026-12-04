import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SESSION_DELETION_PROVIDER_SERVICE,
  SESSION_DELETION_PROVIDER_VERSION,
  SessionDeletionRefusal,
  createSessionDeletionProvider,
  type RetiredTombstoneLike,
  type SessionDeletionProviderDeps,
} from '../src/host/deletion/provider.ts'
import {
  SESSION_DELETION_PROVIDERS_VERSION,
  asSessionDeletionProviders,
  attachSessionDeletionProvider,
} from '../src/host/deletion/registry.ts'
import { STEWARD_PLUGIN_VERSION } from '../src/config.ts'

/** 造一个最小的 provider 环境；`activity` 为 `undefined` 表示宿主没有瀑布面。 */
function harness(options: {
  activity?: readonly { kind: string }[] | 'throw'
  remove?: SessionDeletionProviderDeps['remove']
  remains?: SessionDeletionProviderDeps['remains']
  canDelete?: () => boolean
} = {}) {
  const tombstones = new Map<string, RetiredTombstoneLike>()
  const ledger: RetiredTombstoneLike[] = []
  const invalidated: string[][] = []
  const logs: string[] = []
  const removed: string[] = []
  const deps: SessionDeletionProviderDeps = {
    ctx: options.activity === undefined
      ? {} // 没有 waterfall 面
      : {
        waterfall: async (_name, _payload, _next) => {
          if (options.activity === 'throw') throw new Error('探针炸了')
          return options.activity ?? []
        },
      },
    remove: options.remove ?? (async (id: string) => {
      removed.push(id)
      return {}
    }),
    canDelete: options.canDelete,
    log: (message) => logs.push(message),
    tombstones,
    appendTombstones: (records) => ledger.push(...records),
    invalidateTitles: (ids) => invalidated.push([...ids]),
    identities: async () => new Map([['s1', { createdAt: 1000, cwd: 'C:/w' }]]),
    remains: options.remains ?? (() => undefined),
  }
  const provider = createSessionDeletionProvider(deps, { name: 'dsh-manage-session', version: 'test' })
  return { provider, tombstones, ledger, invalidated, logs, removed }
}

/** 断言拒绝码；返回异常本身方便进一步断言。 */
async function refusalOf(promise: Promise<unknown>): Promise<SessionDeletionRefusal> {
  try {
    await promise
  } catch (err) {
    expect(err).toBeInstanceOf(SessionDeletionRefusal)
    return err as SessionDeletionRefusal
  }
  throw new Error('预期拒绝，但调用成功了')
}

describe('会话删除 provider 契约（dsh-go 桥 fallback）', () => {
  it('导出契约常量：服务名固定、版本为 1', () => {
    expect(SESSION_DELETION_PROVIDER_SERVICE).toBe('sessionDeletionProvider')
    expect(SESSION_DELETION_PROVIDER_VERSION).toBe(1)
  })

  it('版本位与 package.json 一致（发版漂移防线）', () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as { version?: string }
    expect(pkg.version).toBe(STEWARD_PLUGIN_VERSION)
  })

  it('空闲会话：调物理删除、落墓碑、作废标题缓存', async () => {
    const h = harness()
    await h.provider.delete('s1')
    expect(h.removed).toEqual(['s1'])
    expect(h.tombstones.get('s1')?.state).toBe('deleted')
    // 身份随墓碑落账，供冷复用探针区分「同 id 新会话」。
    expect(h.ledger[0]).toMatchObject({ sessionId: 's1', createdAt: 1000, cwd: 'C:/w', source: 'dsh-go-provider' })
    expect(h.invalidated).toEqual([['s1']])
  })

  it('实体仍在 → pending-cleanup（不谎报删干净）', async () => {
    const h = harness({ remains: () => ({ dir: 'C:/sessions/s1' }) })
    await h.provider.delete('s1')
    expect(h.tombstones.get('s1')?.state).toBe('pending-cleanup')
    expect(h.tombstones.get('s1')?.reason).toContain('投影缓存仍在')
  })

  it('有排程 → session-related（不是 session-active）', async () => {
    const h = harness({ activity: [{ kind: 'turn' }, { kind: 'schedule' }] })
    const refusal = await refusalOf(h.provider.delete('s1'))
    expect(refusal.code).toBe('session-related')
    expect(h.removed).toEqual([])
  })

  it('回合进行中 → session-active，且绝不替调用方停会话', async () => {
    const h = harness({ activity: [{ kind: 'turn' }] })
    const refusal = await refusalOf(h.provider.delete('s1'))
    expect(refusal.code).toBe('session-active')
    expect(h.removed).toEqual([])
  })

  it('活动探针抛错 → failed（无法证明空闲就不做破坏性操作）', async () => {
    const h = harness({ activity: 'throw' })
    const refusal = await refusalOf(h.provider.delete('s1'))
    expect(refusal.code).toBe('failed')
    expect(h.removed).toEqual([])
  })

  it('宿主没有活动瀑布面 → 跳过判定并留日志（不谎报空闲）', async () => {
    const h = harness()
    await h.provider.delete('s1')
    expect(h.logs.some((line) => line.includes('无 session-activity'))).toBe(true)
    expect(h.removed).toEqual(['s1'])
  })

  it('会话不存在（remove 返回 skipped）→ not-found', async () => {
    const h = harness({ remove: async () => ({ skipped: true }) })
    expect((await refusalOf(h.provider.delete('s1'))).code).toBe('not-found')
  })

  it('写者占用 → writer-held', async () => {
    const h = harness({
      remove: async () => {
        const err = new Error('owned by another writer')
        err.name = 'SessionAlreadyOwnedError'
        throw err
      },
    })
    expect((await refusalOf(h.provider.delete('s1'))).code).toBe('writer-held')
  })

  it('未知会话异常 → not-found', async () => {
    const h = harness({
      remove: async () => {
        const err = new Error('unknown session')
        err.name = 'WorkspaceUnknownSessionError'
        throw err
      },
    })
    expect((await refusalOf(h.provider.delete('s1'))).code).toBe('not-found')
  })

  it('其它失败 → failed，且不写墓碑', async () => {
    const h = harness({ remove: async () => { throw new Error('磁盘炸了') } })
    expect((await refusalOf(h.provider.delete('s1'))).code).toBe('failed')
    expect(h.tombstones.size).toBe(0)
  })

  it('删除面缺席 → available=false，delete 报 unavailable', async () => {
    const h = harness({ canDelete: () => false })
    expect(await h.provider.available()).toBe(false)
    expect((await refusalOf(h.provider.delete('s1'))).code).toBe('unavailable')
  })

  it('非法 sessionId → failed（空串/超长都不进删除链路）', async () => {
    const h = harness()
    expect((await refusalOf(h.provider.delete(''))).code).toBe('failed')
    expect((await refusalOf(h.provider.delete('x'.repeat(257)))).code).toBe('failed')
    expect(h.removed).toEqual([])
  })

  it('available() 不看平台（Windows 由 dsh-go 自己短路）', async () => {
    const h = harness()
    expect(await h.provider.available()).toBe(true)
  })
})

describe('会话删除 provider 共享注册表（多实现，不独占）', () => {
  const face = (name: string) => ({
    version: SESSION_DELETION_PROVIDERS_VERSION,
    implementation: { name, version: 'test' },
    async available() { return true },
    async delete() {},
  })

  it('没有注册表时自建一份，并把 provider 放进去', () => {
    let provided: unknown
    const host = { get: () => undefined, provide: (_name: string, value: unknown) => { provided = value } }
    expect(attachSessionDeletionProvider(host, face('a'))).toBe(true)
    const registry = asSessionDeletionProviders(provided)!
    expect(registry.version).toBe(1)
    expect(registry.list().map((entry) => entry.implementation?.name)).toEqual(['a'])
  })

  it('已有别人的表时只追加，不替换它的形状', () => {
    const other = face('other')
    let provided: unknown
    const host = { get: () => ({ version: 1, list: () => [other], register: (p: any) => { host.list.push(p); return () => {} } }), provide: () => { provided = true } } as any
    host.list = [other]
    expect(attachSessionDeletionProvider(host, face('mine'))).toBe(true)
    expect(host.list.map((entry: any) => entry.implementation.name)).toEqual(['other', 'mine'])
    expect(provided).toBeUndefined() // 没抢名字
  })

  it('只读注册表（没有 register）如实返回失败，不抛也不顶掉', () => {
    const host = { get: () => ({ version: 1, list: () => [] }), provide: () => { throw new Error('已占用') } }
    expect(attachSessionDeletionProvider(host, face('a'))).toBe(false)
  })

  it('provide 竞态被别的插件抢先时，重新读表并追加', () => {
    const other = face('other')
    const table = { version: 1, list: () => [other], register: (p: any) => { table.list = () => [other, p]; return () => {} } }
    let calls = 0
    const host = {
      get: () => (calls++ === 0 ? undefined : table),
      provide: () => { throw new Error('已由另一个 fiber 提供') },
    }
    expect(attachSessionDeletionProvider(host, face('mine'))).toBe(true)
    expect(table.list().map((entry: any) => entry.implementation.name)).toEqual(['other', 'mine'])
  })

  it('协议版本不符的表不被当成注册表', () => {
    expect(asSessionDeletionProviders({ version: 2, list: () => [] })).toBeUndefined()
    expect(asSessionDeletionProviders({ version: 1 })).toBeUndefined()
    expect(asSessionDeletionProviders(null)).toBeUndefined()
    expect(asSessionDeletionProviders('x')).toBeUndefined()
  })
})
