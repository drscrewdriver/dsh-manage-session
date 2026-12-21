#!/usr/bin/env node
/**
 * `favorite-filter.ts` 契约：显示收藏开关、domain、workspaceFilter、只选可见、收藏计数。
 *
 * Usage: node --import tsx tests/client-favorite-filter.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const { isSessionVisible, pruneHiddenFavorites, visibleSelection, countFavorites } = await import('../src/client/favorite-filter.ts')

const row = (sessionId, extra = {}) => ({ sessionId, cwd: 'E:/ws', ...extra })
const base = { domain: 'all', workspaceFilter: '', favoriteIds: new Set(), showFavorites: true, favoritesOnly: false }

test('默认视图三域都可见', () => {
  assert.equal(isSessionVisible(row('a'), base), true)
  assert.equal(isSessionVisible(row('a', { archived: true }), base), true)
})

test('domain 过滤活跃/归档', () => {
  const active = { ...base, domain: 'active' }
  const archived = { ...base, domain: 'archived' }
  assert.equal(isSessionVisible(row('a', { archived: true }), active), false)
  assert.equal(isSessionVisible(row('a', { archived: true }), archived), true)
  assert.equal(isSessionVisible(row('a'), archived), false)
})

test('关闭「显示收藏」后收藏行隐藏，非收藏保留', () => {
  const f = { ...base, showFavorites: false, favoriteIds: new Set(['fav']) }
  assert.equal(isSessionVisible(row('fav'), f), false)
  assert.equal(isSessionVisible(row('plain'), f), true)
})

test('只看收藏仅保留收藏行', () => {
  const f = { ...base, favoritesOnly: true, favoriteIds: new Set(['fav']) }
  assert.equal(isSessionVisible(row('fav'), f), true)
  assert.equal(isSessionVisible(row('plain'), f), false)
})

test('workspaceFilter 精确匹配 cwd', () => {
  assert.equal(isSessionVisible(row('a'), { ...base, workspaceFilter: 'E:/ws' }), true)
  assert.equal(isSessionVisible(row('a'), { ...base, workspaceFilter: 'E:/other' }), false)
})

test('pruneHiddenFavorites 剔除收藏 id、保留非收藏已选', () => {
  const selected = new Set(['fav', 'plain'])
  const favoriteIds = new Set(['fav'])
  assert.deepEqual([...pruneHiddenFavorites(selected, favoriteIds, false)], ['plain'])
  assert.equal(pruneHiddenFavorites(selected, favoriteIds, true), selected)
})

test('visibleSelection 只保留当前可见行', () => {
  const selected = new Set(['a', 'b', 'c'])
  const visible = new Set(['b', 'c'])
  assert.deepEqual([...visibleSelection(selected, visible)], ['b', 'c'])
})

test('countFavorites 只数收藏', () => {
  assert.equal(countFavorites(['a', 'b', 'c'], new Set(['b', 'c'])), 2)
  assert.equal(countFavorites([], new Set(['b'])), 0)
})

// ---- task_8：时间区间与归档域/收藏/workspace 的 AND 串联 ----
const { resolveTimeRanges } = await import('../src/client/time-filter.ts')

const localMidnight = (y, m, d) => new Date(y, m - 1, d).getTime()

// 创建与最后活跃都限定在 2026-03 的有界区间
const timeRanges = resolveTimeRanges({
  created: { from: '2026-03-01', to: '2026-03-31' },
  active: { from: '2026-03-01', to: '2026-03-31' },
})
const inTime = { createdAt: localMidnight(2026, 3, 15), lastActiveAt: localMidnight(2026, 3, 15) }
const outTime = { createdAt: localMidnight(2026, 5, 15), lastActiveAt: localMidnight(2026, 5, 15) }

test('时间 ∩ 归档域 ∩ 收藏 ∩ workspace 全 AND', () => {
  const f = { ...base, timeRanges }
  // 时间命中 + 域命中 + 收藏命中 + workspace 命中 → 可见
  assert.equal(isSessionVisible(row('a', { ...inTime, archived: true }), { ...f, domain: 'archived', favoriteIds: new Set(['a']) }), true)
  // 时间命中但域不符 → 不可见
  assert.equal(isSessionVisible(row('a', { ...inTime, archived: false }), { ...f, domain: 'archived' }), false)
  // 时间不命中但其它全符 → 不可见
  assert.equal(isSessionVisible(row('a', { ...outTime, archived: true }), { ...f, domain: 'archived', favoriteIds: new Set(['a']) }), false)
  // 时间命中但 workspace 不符 → 不可见（需显式设 workspaceFilter 才触发该闸）
  assert.equal(isSessionVisible(row('a', { ...inTime, cwd: 'E:/other' }), { ...f, workspaceFilter: 'E:/ws' }), false)
  // workspace 相符 → 可见
  assert.equal(isSessionVisible(row('a', inTime), { ...f, workspaceFilter: 'E:/ws' }), true)
})

test('只有时间命中但被收藏排除 → 不可见；反之亦然', () => {
  const f = { ...base, timeRanges, favoritesOnly: true, favoriteIds: new Set(['fav']) }
  // 时间命中但非收藏 → 不可见
  assert.equal(isSessionVisible(row('plain', inTime), f), false)
  // 收藏但时间不命中 → 不可见
  assert.equal(isSessionVisible(row('fav', outTime), f), false)
  // 收藏且时间命中 → 可见
  assert.equal(isSessionVisible(row('fav', inTime), f), true)
})

test('有界时间区间排除未知时钟行', () => {
  const f = { ...base, timeRanges }
  // 行无 createdAt/lastActiveAt（未知）→ 有界排除
  assert.equal(isSessionVisible(row('a'), f), false)
})

test('不传 timeRanges 时旧结果逐项相同', () => {
  const rows = [row('a'), row('b', { archived: true }), row('c', { cwd: 'E:/other' })]
  for (const domain of ['all', 'active', 'archived']) {
    const f = { ...base, domain }
    for (const r of rows) {
      // timeRanges 缺省 = 旧行为（逐项相同）
      assert.equal(isSessionVisible(r, f), isSessionVisible(r, { ...f, timeRanges: undefined }))
    }
  }
})

