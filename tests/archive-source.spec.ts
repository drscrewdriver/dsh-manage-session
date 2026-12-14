/**
 * 官方归档集合读写单测（host 侧，只依赖 node:fs）。
 *
 * 三条口径都是踩过的坑：
 *  - 读必须**存储文件优先**（prune 只能改文件；以 registry 为准会出现
 *    「文件在瘦身、列表纹丝不动」）；
 *  - 写必须走同一入口并留备份（没改就不写、不产生垃圾备份）；
 *  - registry 只做兜底与诊断（registryIds）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  archiveArchiveFile, createArchiveSource, editWorkspaceDocument,
  pruneArchiveFile, readArchiveSet, storageFileCandidates,
} from '../src/host/history/archive-source.ts'

function seed(path: string, archived: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: [], archivedSessionIds: archived },
    tables: { workspaces: {} },
  }, null, 2) + '\n', 'utf8')
}

const readArchived = (path: string): string[] =>
  (JSON.parse(readFileSync(path, 'utf8')) as { global: { archivedSessionIds: string[] } }).global.archivedSessionIds

const backupsOf = (path: string): string[] =>
  readdirSync(join(path, '..')).filter(name => name.startsWith('workspace.json.bak-'))

describe('storageFileCandidates', () => {
  it('规范存储文件是 ~/.dsh/storages/workspace.json（单一路径，不撒网）', () => {
    const paths = storageFileCandidates()
    expect(paths).toHaveLength(1)
    expect(paths[0].endsWith(join('.dsh', 'storages', 'workspace.json'))).toBe(true)
  })
})

describe('readArchiveSet', () => {
  let home = ''
  let file = ''
  beforeAll(() => {
    home = join(tmpdir(), `steward-archive-source-${Math.random().toString(36).slice(2)}`)
    mkdirSync(home, { recursive: true })
    file = join(home, 'storages', 'workspace.json')
    seed(file, ['session-a', 'session-b', 42])
  })
  afterAll(() => { rmSync(home, { recursive: true, force: true }) })

  it('文件存在时以文件为准（registry 不同步也不影响 ids），并只保留字符串 id', () => {
    const read = readArchiveSet({ archivedSessionIds: ['stale-only'] }, [file])
    expect(read.source).toBe('storage-file')
    expect(read.ids).toEqual(['session-a', 'session-b'])
    // registry 仍作为诊断面回传（差集 = 已出文件、仍在内存里的悬挂项）
    expect(read.registryIds).toEqual(['stale-only'])
  })

  it('文件缺失时回退 registry', () => {
    const read = readArchiveSet({ archivedSessionIds: ['session-r'] }, [join(home, 'nope.json')])
    expect(read.source).toBe('registry')
    expect(read.ids).toEqual(['session-r'])
    expect(read.registryIds).toEqual(['session-r'])
  })

  it('文件与 registry 都没有 → 空集合 + source=none（不抛错）', () => {
    const read = readArchiveSet(undefined, [join(home, 'nope.json')])
    expect(read.source).toBe('none')
    expect(read.ids).toEqual([])
    expect(read.registryIds).toBeUndefined()
  })

  it('文件畸形时降级到 registry，而不是把坏文件当空集合', () => {
    const broken = join(home, 'broken.json')
    writeFileSync(broken, '{ not json', 'utf8')
    const read = readArchiveSet({ archivedSessionIds: ['session-r'] }, [broken])
    expect(read.source).toBe('registry')
    expect(read.ids).toEqual(['session-r'])
  })

  it('JSON 合法但缺 global.archivedSessionIds → 也降级 registry', () => {
    const noArray = join(home, 'no-array.json')
    writeFileSync(noArray, JSON.stringify({ global: { archivedSessionIds: 'nope' } }), 'utf8')
    const read = readArchiveSet({ archivedSessionIds: ['session-r'] }, [noArray])
    expect(read.source).toBe('registry')
    expect(read.ids).toEqual(['session-r'])
  })
})

describe('editWorkspaceDocument', () => {
  let home = ''
  let file = ''
  beforeAll(() => {
    home = join(tmpdir(), `steward-edit-${Math.random().toString(36).slice(2)}`)
    mkdirSync(home, { recursive: true })
    file = join(home, 'storages', 'workspace.json')
    seed(file, ['session-a'])
  })
  afterAll(() => { rmSync(home, { recursive: true, force: true }) })

  it('文件不存在 → ok:false 并给出原因（不抛错）', () => {
    const outcome = editWorkspaceDocument(join(home, 'missing.json'), () => true)
    expect(outcome.ok).toBe(false)
    if (outcome.ok === false) expect(outcome.reason).toContain('存储文件不存在')
  })

  it('edit 返回 false（无变化）→ 不写文件、不产生备份', () => {
    const before = backupsOf(file).length
    const outcome = editWorkspaceDocument(file, () => false)
    expect(outcome).toMatchObject({ ok: true, changed: false })
    expect(backupsOf(file)).toHaveLength(before)
  })

  it('真的改动 → 备份原件 + 原子替换，内容被序列化写回', () => {
    const before = backupsOf(file).length
    const outcome = editWorkspaceDocument(file, (document) => {
      document.marker = 'edited'
      return true
    })
    expect(outcome).toMatchObject({ ok: true, changed: true, file })
    expect(backupsOf(file)).toHaveLength(before + 1)
    expect(readFileSync(file, 'utf8')).toContain('"marker": "edited"')
    // 原文件的归档集合仍在（不是整份文档被覆盖丢字段）
    expect(readArchived(file)).toEqual(['session-a'])
  })

  it('edit 抛错 → ok:false 且不改文件', () => {
    const outcome = editWorkspaceDocument(file, () => { throw new Error('boom') })
    expect(outcome.ok).toBe(false)
    expect(readArchived(file)).toEqual(['session-a'])
  })
})

describe('pruneArchiveFile', () => {
  let home = ''
  let file = ''
  beforeAll(() => {
    home = join(tmpdir(), `steward-prune-${Math.random().toString(36).slice(2)}`)
    mkdirSync(home, { recursive: true })
    file = join(home, 'storages', 'workspace.json')
    seed(file, ['session-a', 'session-b', 'session-c'])
  })
  afterAll(() => { rmSync(home, { recursive: true, force: true }) })

  it('移除指定 id，返回 removed/remaining 并写回文件', () => {
    const result = pruneArchiveFile(['session-a', 'session-c'], undefined, [file])
    expect(result).toMatchObject({ removed: 2, remaining: 1, file })
    expect(readArchived(file)).toEqual(['session-b'])
  })

  it('要移除的 id 都不在集合里 → removed=0、文件不动（不产生新备份）', () => {
    const before = backupsOf(file).length
    const result = pruneArchiveFile(['session-zzz'], undefined, [file])
    expect(result).toMatchObject({ removed: 0, remaining: 1 })
    expect(backupsOf(file)).toHaveLength(before)
    expect(readArchived(file)).toEqual(['session-b'])
  })

  it('文件全都不存在 → 抛错（调用方必须看到失败，不是静默 0）', () => {
    expect(() => pruneArchiveFile(['session-b'], undefined, [join(home, 'nope.json')])).toThrow()
  })
})

describe('archiveArchiveFile', () => {
  let home = ''
  let file = ''
  beforeAll(() => {
    home = join(tmpdir(), `steward-archive-${Math.random().toString(36).slice(2)}`)
    mkdirSync(home, { recursive: true })
    file = join(home, 'storages', 'workspace.json')
    seed(file, ['session-a'])
  })
  afterAll(() => { rmSync(home, { recursive: true, force: true }) })

  it('已在集合中的 id 不再追加（added 只算新增的）', () => {
    const result = archiveArchiveFile(['session-a', 'session-d'], undefined, [file])
    expect(result).toMatchObject({ added: 1, total: 2, file })
    expect(readArchived(file)).toEqual(['session-a', 'session-d'])
  })

  it('全部已存在 → added=0、集合不变', () => {
    const result = archiveArchiveFile(['session-a'], undefined, [file])
    expect(result).toMatchObject({ added: 0, total: 2 })
    expect(readArchived(file)).toEqual(['session-a', 'session-d'])
  })
})

describe('createArchiveSource', () => {
  it('诊断面记录最近一次读取的来源与条数（未读时为 none/0）', () => {
    const source = createArchiveSource(() => ({ archivedSessionIds: ['session-x'] }))
    expect(source.diagnostics()).toEqual({ source: 'none', ids: 0 })
    const read = source.read()
    // 落地环境不同（本机可能已有 workspace.json），只锁「诊断面与本次读取一致」
    expect(source.diagnostics()).toEqual({ source: read.source, ids: read.ids.length })
    expect(source.diagnostics().source).not.toBe('none')
  })

  it('惰性取 registry：每次 read 都重新问一次来源面', () => {
    let held: string[] = ['session-one']
    const source = createArchiveSource(() => ({ archivedSessionIds: held }))
    source.read()
    held = ['session-one', 'session-two']
    const again = source.read()
    expect(again.registryIds === undefined || again.registryIds.length === 2 || again.source === 'storage-file').toBe(true)
    expect(source.diagnostics().ids).toBe(again.ids.length)
  })
})
