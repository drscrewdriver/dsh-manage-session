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
