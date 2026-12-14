#!/usr/bin/env node
/**
 * `session-filter.ts` 契约：README 里承诺的「按工作区搜索」必须真的成立。
 *
 * Usage: node --import tsx tests/client-filter.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const { matchesCatalogText } = await import('../src/client/session-filter.ts')

const row = {
  sessionId: '5f6cc95d-1234-4abc-9def-0123456789ab',
  title: '归档清理',
  cwd: 'E:\\test\\doresearch',
}

test('空串不过滤', () => {
  assert.equal(matchesCatalogText(row, ''), true)
  assert.equal(matchesCatalogText(row, '   '), true)
})

test('普通子串比标题与 cwd（大小写折叠）', () => {
  assert.equal(matchesCatalogText(row, '归档'), true)
  assert.equal(matchesCatalogText(row, 'DORESEARCH'), true)
  assert.equal(matchesCatalogText(row, '不存在'), false)
})

test('`工作区:` 前缀只比 cwd', () => {
  assert.equal(matchesCatalogText(row, '工作区:research'), true)
  assert.equal(matchesCatalogText(row, '工作区:e:\\test'), true)
  // 标题里有「归档」，但工作区前缀只比 cwd → 不命中
  assert.equal(matchesCatalogText(row, '工作区:归档'), false)
})

test('`workspace:` 英文前缀等价，全角冒号也认', () => {
  assert.equal(matchesCatalogText(row, 'workspace: research'), true)
  assert.equal(matchesCatalogText(row, 'workspace：research'), true)
  assert.equal(matchesCatalogText(row, '工作区：'), true)
})

test('前缀后为空 = 不过滤', () => {
  assert.equal(matchesCatalogText(row, '工作区:'), true)
  assert.equal(matchesCatalogText(row, 'workspace:   '), true)
})

test('普通分支命中完整 UUID 与短名', () => {
  assert.equal(matchesCatalogText(row, '5f6cc95d-1234-4abc-9def-0123456789ab'), true)
  assert.equal(matchesCatalogText(row, '5f6cc95d'), true)
  assert.equal(matchesCatalogText(row, '4ABC'), true)
  assert.equal(matchesCatalogText(row, '00000000'), false)
})

test('带 session- / session_ 前缀的 UUID 查询剥前缀后命中', () => {
  assert.equal(matchesCatalogText(row, 'session-5f6cc95d-1234-4abc-9def-0123456789ab'), true)
  assert.equal(matchesCatalogText(row, 'session-5f6cc95d'), true)
  assert.equal(matchesCatalogText(row, 'SESSION_5F6CC95D'), true)
})

test('`工作区:` 前缀只比 cwd，不命中标题与 UUID', () => {
  assert.equal(matchesCatalogText(row, '工作区:5f6cc95d'), false)
  assert.equal(matchesCatalogText(row, 'workspace:归档'), false)
})