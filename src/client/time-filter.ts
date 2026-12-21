/**
 * 管理台时间筛选纯函数（语义对齐 dsh-search-index R6，便于单测）。
 *
 * 口径：本地日界 00:00；起点含当日；终点含当日（次日 00:00 排他）；非法/空值静默忽略当不限；
 * 两组区间彼此 AND。未知时钟（0/undefined/NaN）：无界照常显示，有界一律不命中。
 */

/** 一对原生 date 输入（YYYY-MM-DD，空=不限）。 */
export interface DateRangeInput { from: string; to: string }

/** 管理台时间筛选状态（创建 + 最后活跃两组）。 */
export interface TimeFilterState { created: DateRangeInput; active: DateRangeInput }

/** 解析后的毫秒区间（from 含、to 排他；缺省=该侧无界）。 */
export interface TimeRangeMs { from?: number; to?: number }

/** 两组已解析区间。 */
export interface TimeRanges { created: TimeRangeMs; active: TimeRangeMs }

/** 空筛选（全部不限）。 */
export const EMPTY_TIME_FILTER: TimeFilterState = { created: { from: '', to: '' }, active: { from: '', to: '' } }

/** 严格 YYYY-MM-DD 正则。 */
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * 把一个 YYYY-MM-DD 解析成本地日界毫秒。
 * @param value - 原始输入；非法/不匹配返回 undefined。
 * @param endExclusive - true 时返回**次日** 00:00（终点排他）；false 返回当日 00:00。
 * @returns 本地日界毫秒；非法返回 undefined。
 */
export function dayBoundaryMs(value: string, endExclusive: boolean): number | undefined {
  const m = DATE_RE.exec(value)
  if (m === null) return undefined
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const date = new Date(y, mo - 1, d)
  // 0-99 会被 JS 映射到 1900+，setFullYear 归一；随后回卷校验（2026-02-30 非法）。
  date.setFullYear(y)
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return undefined
  // setDate(+1) 是历法日加法，DST 切换日仍得本地次日 00:00（不是固定 +86400000）。
  if (endExclusive) date.setDate(date.getDate() + 1)
  return date.getTime()
}

/**
 * 把一对输入解析成毫秒区间：from 含当日、to 次日排他；空/非法的边缺省（无界）。
 * @param input - 一对 from/to 输入。
 * @returns 毫秒区间（可能为空对象=两侧无界）。
 */
export function toTimeRange(input: DateRangeInput): TimeRangeMs {
  const range: TimeRangeMs = {}
  const from = dayBoundaryMs(input.from, false)
  if (from !== undefined) range.from = from
  const to = dayBoundaryMs(input.to, true)
  if (to !== undefined) range.to = to
  return range
}

/**
 * 解析整个筛选状态（useMemo 算一次）。
 * @param state - 当前筛选状态。
 * @returns 两组已解析区间。
 */
export function resolveTimeRanges(state: TimeFilterState): TimeRanges {
  return { created: toTimeRange(state.created), active: toTimeRange(state.active) }
}

/**
 * 是否设了任一时间筛选（任一原始输入非空）。
 * @param state - 当前筛选状态。
 * @returns 是否激活。
 */
export function hasActiveTimeFilter(state: TimeFilterState): boolean {
  return state.created.from !== '' || state.created.to !== '' || state.active.from !== '' || state.active.to !== ''
}

/**
 * 判定一个毫秒是否落在区间内。
 * 双无界 → true；有界且 ms 非有限或 <=0（未知）→ false；否则 from<=ms<to。
 * @param ms - 待判定毫秒（可能未知）。
 * @param range - 毫秒区间。
 * @returns 是否命中。
 */
export function msInRange(ms: number | undefined, range: TimeRangeMs): boolean {
  const from = range.from
  const to = range.to
  if (from === undefined && to === undefined) return true
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return false
  if (from !== undefined && ms < from) return false
  if (to !== undefined && ms >= to) return false
  return true
}

/**
 * 判定一行是否命中两组时间区间（AND）。
 * 创建看 createdAt ?? updatedAt（旧宿主回退）；最后活跃只看 lastActiveAt。
 * @param item - 行时间字段。
 * @param ranges - 两组已解析区间。
 * @returns 是否命中。
 */
export function matchesTimeRanges(
  item: { createdAt?: number; updatedAt?: number; lastActiveAt?: number },
  ranges: TimeRanges,
): boolean {
  const created = item.createdAt ?? item.updatedAt
  return msInRange(created, ranges.created) && msInRange(item.lastActiveAt, ranges.active)
}
