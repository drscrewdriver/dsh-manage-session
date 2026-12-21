#!/usr/bin/env node
/**
 * `time-filter.ts` 契约：本地日界、区间解析、AND 串联、未知时钟、hasActive。
 *
 * Usage: node --import tsx tests/time-filter.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const {
  EMPTY_TIME_FILTER,
  dayBoundaryMs,
  toTimeRange,
  resolveTimeRanges,
  hasActiveTimeFilter,
  msInRange,
  matchesTimeRanges,
} = await import('../src/client/time-filter.ts')

/** 本地某日 00:00 的毫秒。 */
const localMidnight = (y, m, d) => new Date(y, m - 1, d).getTime()

test('空/空白 → 不限', () => {
  assert.deepEqual(toTimeRange({ from: '', to: '' }), {})
  assert.equal(msInRange(12345, {}), true)
  assert.equal(msInRange(undefined, {}), true)
  // 纯空白不匹配严格正则 → 同样不限
  assert.deepEqual(toTimeRange({ from: '  ', to: ' ' }), {})
})

test('本地日界：起点含当日、终点含当日（次日 00:00 排他）', () => {
  const range = toTimeRange({ from: '2026-03-15', to: '2026-03-15' })
  assert.equal(range.from, localMidnight(2026, 3, 15))
  assert.equal(range.to, localMidnight(2026, 3, 16))
  // 结束日 23:59:59.999 含
  assert.equal(msInRange(localMidnight(2026, 3, 15) + 86399999, range), true)
  // 次日 00:00 不含
  assert.equal(msInRange(localMidnight(2026, 3, 16), range), false)
})

test('次日边界用 setDate(+1)：次日仍为本地 00:00（非固定 +24h）', () => {
  // dayBoundaryMs(date, true) 必须等于次日的本地 00:00 —— 钉住 setDate(+1) 语义。
  // 该断言与 TZ 无关（setDate 是历法日加法）。
  assert.equal(dayBoundaryMs('2026-03-08', true), dayBoundaryMs('2026-03-09', false))
  assert.equal(dayBoundaryMs('2026-11-01', true), dayBoundaryMs('2026-11-02', false))
  // 完整 DST 日长核对（拨快日 23h / 拨慢日 25h）需可改 TZ；本环境为 Asia/Shanghai（无 DST），
  // 按 checklist 保留不依赖 TZ 的本地日界断言，不静默删测。
})

test('非法日期返回 undefined，单边非法不整体禁用', () => {
  assert.equal(dayBoundaryMs('abc', false), undefined)
  assert.equal(dayBoundaryMs('2026-2-3', false), undefined)
  assert.equal(dayBoundaryMs('2026-02-30', false), undefined)
  assert.equal(dayBoundaryMs('2026-13-01', false), undefined)
  const range = toTimeRange({ from: 'bad', to: '2026-03-15' })
  assert.deepEqual(range, { to: localMidnight(2026, 3, 16) })
})

test('from > to → 零命中、不抛错', () => {
  const range = toTimeRange({ from: '2026-03-15', to: '2026-03-10' })
  assert.equal(msInRange(localMidnight(2026, 3, 12), range), false)
  assert.equal(msInRange(localMidnight(2026, 3, 15), range), false)
})

test('未知时钟：有界排除、无界保留', () => {
  const bounded = { from: localMidnight(2026, 3, 1), to: localMidnight(2026, 4, 1) }
  assert.equal(msInRange(0, bounded), false)
  assert.equal(msInRange(undefined, bounded), false)
  assert.equal(msInRange(NaN, bounded), false)
  assert.equal(msInRange(-5, bounded), false)
  const unbounded = {}
  assert.equal(msInRange(0, unbounded), true)
  assert.equal(msInRange(undefined, unbounded), true)
})

test('两组区间 AND', () => {
  const ranges = {
    created: { from: localMidnight(2026, 1, 1), to: localMidnight(2026, 2, 1) },
    active: { from: localMidnight(2026, 3, 1), to: localMidnight(2026, 4, 1) },
  }
  // 创建在 1 月、活跃在 3 月 → 命中
  assert.equal(matchesTimeRanges({ createdAt: localMidnight(2026, 1, 15), lastActiveAt: localMidnight(2026, 3, 15) }, ranges), true)
  // 创建在 1 月但活跃在 2 月 → 不命中
  assert.equal(matchesTimeRanges({ createdAt: localMidnight(2026, 1, 15), lastActiveAt: localMidnight(2026, 2, 15) }, ranges), false)
})

test('created 回退 updatedAt（旧宿主）', () => {
  const ranges = { created: { from: localMidnight(2026, 1, 1), to: localMidnight(2026, 2, 1) }, active: {} }
  assert.equal(matchesTimeRanges({ updatedAt: localMidnight(2026, 1, 15) }, ranges), true)
  assert.equal(matchesTimeRanges({ updatedAt: localMidnight(2026, 5, 15) }, ranges), false)
})

test('hasActiveTimeFilter：任一原始输入非空即激活', () => {
  assert.equal(hasActiveTimeFilter(EMPTY_TIME_FILTER), false)
  assert.equal(hasActiveTimeFilter({ ...EMPTY_TIME_FILTER, created: { from: '2026-01-01', to: '' } }), true)
  assert.equal(hasActiveTimeFilter({ ...EMPTY_TIME_FILTER, active: { from: '', to: '2026-01-01' } }), true)
})

test('resolveTimeRanges：两组都解析', () => {
  const ranges = resolveTimeRanges({ created: { from: '2026-01-01', to: '' }, active: { from: '', to: '' } })
  assert.equal(ranges.created.from, localMidnight(2026, 1, 1))
  assert.deepEqual(ranges.active, {})
})
