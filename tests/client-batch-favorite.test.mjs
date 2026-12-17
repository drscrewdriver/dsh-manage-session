#!/usr/bin/env node
/**
 * `batch-favorite.ts` 契约：串行不中断、失败明细、toast 三档文案与 ok 标志。
 *
 * Usage: node --import tsx tests/client-batch-favorite.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const { applyBatchFavorite, composeFavoriteToast } = await import('../src/client/batch-favorite.ts')

test('全成：逐条串行调用、allOk=true、okCount 正确', async () => {
  const calls = []
  const outcome = await applyBatchFavorite(['a', 'b'], true, async (id, favorite) => {
    calls.push([id, favorite])
    return { ok: true }
  })
  assert.deepEqual(calls, [['a', true], ['b', true]])
  assert.deepEqual(outcome, { okCount: 2, failed: [], allOk: true })
})

test('第 2 条失败：继续处理后续、收集失败、allOk=false', async () => {
  const outcome = await applyBatchFavorite(['a', 'b', 'c'], false, async (id) => {
    return id === 'b' ? { ok: false, error: 'boom' } : { ok: true }
  })
  assert.equal(outcome.okCount, 2)
  assert.deepEqual(outcome.failed, [{ sessionId: 'b', error: 'boom' }])
  assert.equal(outcome.allOk, false)
})

test('全失败：okCount=0，所有失败入列', async () => {
  const outcome = await applyBatchFavorite(['a', 'b'], true, async () => ({ ok: false }))
  assert.equal(outcome.okCount, 0)
  assert.equal(outcome.failed.length, 2)
  assert.equal(outcome.allOk, false)
})

test('空列表：不调用 writer，allOk=true', async () => {
  let called = false
  const outcome = await applyBatchFavorite([], true, async () => { called = true; return { ok: true } })
  assert.equal(called, false)
  assert.deepEqual(outcome, { okCount: 0, failed: [], allOk: true })
})

test('writer 抛错按失败收集，不中断后续', async () => {
  const outcome = await applyBatchFavorite(['a', 'b'], true, async (id) => {
    if (id === 'a') throw new Error('network')
    return { ok: true }
  })
  assert.equal(outcome.okCount, 1)
  assert.deepEqual(outcome.failed, [{ sessionId: 'a', error: 'network' }])
  assert.equal(outcome.allOk, false)
})

test('toast 全成：收藏/取消收藏各自用对应文案，ok=true', () => {
  const t = (key, params) => `${key}:${JSON.stringify(params ?? {})}`
  const fav = composeFavoriteToast({ okCount: 2, failed: [], allOk: true }, true, t)
  assert.match(fav.text, /^manage\.batch\.favoriteDone:/)
  assert.equal(fav.ok, true)
  const unfav = composeFavoriteToast({ okCount: 1, failed: [], allOk: true }, false, t)
  assert.match(unfav.text, /^manage\.batch\.unfavoriteDone:/)
  assert.equal(unfav.ok, true)
})

test('toast 部分失败/全失败：ok=false，带成功数与失败数', () => {
  const t = (key, params) => `${key}:${JSON.stringify(params ?? {})}`
  const partial = composeFavoriteToast({ okCount: 1, failed: [{ sessionId: 'b', error: 'x' }], allOk: false }, true, t)
  assert.match(partial.text, /^manage\.batch\.favoritePartial:/)
  assert.equal(partial.text.includes('"n":1'), true)
  assert.equal(partial.text.includes('"f":1'), true)
  assert.equal(partial.ok, false)
  const allFail = composeFavoriteToast({ okCount: 0, failed: [{ sessionId: 'a', error: 'x' }, { sessionId: 'b', error: 'y' }], allOk: false }, false, t)
  assert.match(allFail.text, /^manage\.batch\.unfavoritePartial:/)
  assert.equal(allFail.ok, false)
})
