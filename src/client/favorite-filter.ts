/**
 * 管理台收藏过滤（纯函数，便于单测）。
 *
 * 可见性统一在 isSessionVisible：domain → showFavorites（关闭时收藏行完全不渲染）
 * → favoritesOnly（只看收藏）→ workspaceFilter。manageGroups 与 workspaceChips
 * 共用同一判定，避免列表与计数漂移。
 */
import { matchesTimeRanges, type TimeRanges } from './time-filter.ts'

/** 收藏可见性过滤状态。 */
export interface FavoriteFilterState {
  showFavorites: boolean
  favoritesOnly: boolean
}

/** 行可见性判定入参（只读）。 */
export interface FilterInput extends FavoriteFilterState {
  domain: 'all' | 'active' | 'archived'
  workspaceFilter: string
  favoriteIds: ReadonlySet<string>
  /** 时间区间（缺省=不做时间过滤）。 */
  timeRanges?: TimeRanges
}

/** 行可见性所需的最小字段。 */
export interface FilterableFavoriteSession {
  sessionId: string
  archived?: boolean
  cwd: string
  /** 会话创建时刻（旧宿主回退 updatedAt）。 */
  createdAt?: number
  updatedAt?: number
  /** 最后活跃时刻（缺失=未知）。 */
  lastActiveAt?: number
}

/**
 * 判定一行是否在管理台当前视图可见。
 * @param item - 待判定行。
 * @param f - 当前过滤状态。
 * @returns 是否可见；关闭「显示收藏」时收藏行恒不可见。
 */
export function isSessionVisible(item: FilterableFavoriteSession, f: FilterInput): boolean {
  if (f.domain === 'active' && item.archived === true) return false
  if (f.domain === 'archived' && item.archived !== true) return false
  const favorite = f.favoriteIds.has(item.sessionId)
  if (!f.showFavorites && favorite) return false
  if (f.favoritesOnly && !favorite) return false
  if (f.workspaceFilter !== '' && item.cwd !== f.workspaceFilter) return false
  if (f.timeRanges !== undefined && !matchesTimeRanges(item, f.timeRanges)) return false
  return true
}

/**
 * 关闭「显示收藏」时从选中集合剔除收藏 id；保留非收藏已选。
 * @param selected - 当前选中集合。
 * @param favoriteIds - 收藏集合。
 * @param showFavorites - 是否显示收藏。
 * @returns 清理后的集合（showFavorites 为真时原样返回）。
 */
export function pruneHiddenFavorites(
  selected: ReadonlySet<string>,
  favoriteIds: ReadonlySet<string>,
  showFavorites: boolean,
): ReadonlySet<string> {
  if (showFavorites) return selected
  const next = new Set<string>()
  for (const id of selected) if (!favoriteIds.has(id)) next.add(id)
  return next
}

/**
 * 批量条/确认弹层统一使用的有效选择：selected ∩ 当前可见行。
 * @param selected - 选中集合。
 * @param visibleIds - 当前可见行 id 集合。
 * @returns 交集（保持 selected 的插入顺序）。
 */
export function visibleSelection(
  selected: ReadonlySet<string>,
  visibleIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const next = new Set<string>()
  for (const id of selected) if (visibleIds.has(id)) next.add(id)
  return next
}

/**
 * 统计所选集合中的收藏数量。
 * @param ids - 待统计数据。
 * @param favoriteIds - 收藏集合。
 * @returns 收藏数量。
 */
export function countFavorites(ids: Iterable<string>, favoriteIds: ReadonlySet<string>): number {
  let count = 0
  for (const id of ids) if (favoriteIds.has(id)) count += 1
  return count
}
