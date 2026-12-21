/**
 * 批量管理台（workspace 视角）—— 管家面板「管理」页签的主体。
 *
 * beta.5 评审:管理是管家职能,不该出现在搜索面板的模式切换里;本组件从
 * search/panel.tsx 抽出,挂在 StewardPanel 第三页签。样式自带注入（幂等）,
 * 与搜索面板是否启用解耦。
 *
 * 数据面:list-sessions 读统一索引语料（活跃+归档,archived 随行）;
 * 动作面:session-history-archive / prune / purge（写官方存储文件,重启后
 * 侧栏完全生效——宿主半在成功路径上已同步联动索引）。
 */
import { createElement, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { callHostAny, callSteward, callStewardItems, streamCatalogTitles, type HostSessionItem, type OpenSessionOutcome } from './host-api.ts'
import { DEFAULT_COLUMNS, normalizeColumns, resolveColumns, type ColumnChoice } from './columns.ts'
import { translate, type LocaleKey } from './manage-locales.ts'
import { MovePickerOverlay } from './move-picker.tsx'
import { composeMoveToast } from './move-toast.ts'
import {
  iconBtn, iconPin, iconRename, iconClone, iconCopy, iconFolder, iconGit, iconMove, iconTrash,
} from './manage-icons.tsx'
import { matchesCatalogText } from './session-filter.ts'
import { isSessionVisible, pruneHiddenFavorites, visibleSelection, countFavorites } from './favorite-filter.ts'
import { EMPTY_TIME_FILTER, resolveTimeRanges, hasActiveTimeFilter, type TimeFilterState } from './time-filter.ts'
import { applyBatchFavorite, composeFavoriteToast } from './batch-favorite.ts'
import { FavoriteBatchConfirm } from './favorite-confirm-dialog.tsx'
import { injectManageStyles } from './manage-styles.ts'
import {
  readPinnedIds, readArchivedIds, readLiveIds,
  capabilitiesOf, sortPinnedFirst,
  togglePin, renameSession, forkSession,
  type ServiceGetter,
} from './session-actions.ts'
import {
  fetchOpenInApps, pickExplorerApp, pickGitApp, launchOpenInApp,
} from './open-in-app.ts'

/** 管理台字典面（search 子域命名空间的键集）。 */
export type ManageTranslate = (key: LocaleKey, params?: Record<string, unknown>) => string

/** 剪贴板失败后的 textarea 内回退。 */
function fallbackCopy(text: string, onOk: () => void): void {
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'; ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    document.body.removeChild(ta)
    onOk()
  } catch { /* 失败不抛 */ }
}

/** 最近一次跳转失败的原因（跨重挂保留：退页失败后恢复面板页时还能看到）。 */
let lastOpenError: string | null = null

/** 批量管理台主体（自持语料/勾选/批量状态）。 */
export function ManageConsole({ t, open, deferOpen = false, services, columns }: {
  t?: ManageTranslate
  /** 打开会话：返回结果（失败由本组件就地提示，绝不抛错/白屏）。 */
  open: (sessionId: string, options?: { defer?: boolean; onError?: (message: string) => void }) => OpenSessionOutcome
  /** 整页形态：先退页、下一帧再导航（否则第一次点击只关页）。 */
  deferOpen?: boolean
  /** 官方服务 getter（缺省 = () => undefined，动作按钮不渲染）。 */
  services?: ServiceGetter
  /**
   * 每行显示几个会话（1–6）。由设置快照透传，设置一改就重排；缺省时回落
   * 一次性读取 `session-health-status` 的 switches.columns。
   */
  columns?: number
}): ReactElement {
  const [sessions, setSessions] = useState<HostSessionItem[] | null>(null)
  const [sessionsError, setSessionsError] = useState<string | null>(null)
  // 跳转失败的就地提示（会话已删/宿主导航服务缺席/服务抛错）——面板保持不变，不异常跳出。
  // 模块级余留：整页形态下“退页 + 恢复页”会重挂本组件，局部 state 会丢，失败原因靠它带回来。
  const [openError, setOpenError] = useState<string | null>(lastOpenError)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [batch, setBatch] = useState<{ busy: boolean; message: string; ok: boolean }>({ busy: false, message: '', ok: true })
  const [confirmPurge, setConfirmPurge] = useState(false)
  // 单击只选中（高亮），**不跳转**：避免误点一下就被抛出管理台。
  const [activeId, setActiveId] = useState<string | null>(null)
  // 检索域过滤（全部/活跃/归档）——与搜索面板同一组 chip 语义。
  const [domain, setDomain] = useState<'all' | 'active' | 'archived'>('all')
  // 收藏（R6）:host 侧 JSON 域,挂载取一次,星标切换就地更新。
  const [favorites, setFavorites] = useState<ReadonlySet<string>>(new Set())
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  // 「显示收藏」默认勾选；仅组件内状态，不持久化（issue #8 R3）。
  const [showFavorites, setShowFavorites] = useState(true)
  // 含收藏的批量删除/归档确认（null = 未弹）。
  const [favoriteConfirm, setFavoriteConfirm] = useState<null | { kind: 'purge' | 'archive'; n: number }>(null)
  // workspace 定位（Quest 板布局）:'' = 全部;选中的组单独显示。文本框过滤标题/路径。
  const [workspaceFilter, setWorkspaceFilter] = useState('')
  const [textFilter, setTextFilter] = useState('')
  // 时间筛选（创建/最后活跃两组日期区间；空=不限）。
  const [timeFilter, setTimeFilter] = useState<TimeFilterState>(EMPTY_TIME_FILTER)
  const [showAllWorkspaces, setShowAllWorkspaces] = useState(false)
  // 分组收拢:勾选的组键(cwd);定位 chip 选中时该组自动展开。
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(new Set())

  // ── 订阅官方服务的置顶/归档/live 集合 ────────────────────────────────────
  // 用 useState+useEffect，不用 useSyncExternalStore：readXxx 每次返回新 Set，
  // 作 getSnapshot 会触发 React「快照引用不稳定 → 无限重渲染」崩溃（白屏）。
  // 改由订阅回调仅在服务变化时 setState；缺席即空集/undefined，绝不抛错。
  const get = services ?? (() => undefined)
  const [pinnedIds, setPinnedIds] = useState<ReadonlySet<string>>(() => readPinnedIds(get))
  const [archivedIds, setArchivedIds] = useState<ReadonlySet<string>>(() => readArchivedIds(get))
  const [liveIds, setLiveIds] = useState<ReadonlySet<string> | undefined>(() => readLiveIds(get))
  useEffect(() => {
    let alive = true
    const refresh = (): void => {
      if (!alive) return
      setPinnedIds(readPinnedIds(get))
      setArchivedIds(readArchivedIds(get))
      setLiveIds(readLiveIds(get))
    }
    refresh() // 补一次：服务可能晚于本组件挂载就绪
    let offWs: (() => void) | undefined
    let offSess: (() => void) | undefined
    try {
      const ws = get('workspaces') as { subscribe?: (l: () => void) => () => void } | undefined
      offWs = ws?.subscribe?.(refresh)
    } catch { /* 服务缺席 */ }
    try {
      const sess = get('sessions') as { subscribe?: (l: () => void) => () => void } | undefined
      offSess = sess?.subscribe?.(refresh)
    } catch { /* 服务缺席 */ }
    return () => { alive = false; try { offWs?.() } catch { /* */ } try { offSess?.() } catch { /* */ } }
  }, [])

  // ── open-in-app 可用应用集合（挂载取一次） ──────────────────────────────
  const [openApps, setOpenApps] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    let cancelled = false
    void fetchOpenInApps().then((apps) => { if (!cancelled) setOpenApps(apps) })
    return () => { cancelled = true }
  }, [])
  const explorerApp = pickExplorerApp({ apps: [...openApps] })
  const gitApp = pickGitApp({ apps: [...openApps] })

  // ── 行内改名状态 ──────────────────────────────────────────────────────────
  const [editing, setEditing] = useState<{ id: string; draft: string } | null>(null)
  /** 有效列数（设置值 × 容器宽度，由 resolveColumns 裁决）。 */
  const [cols, setCols] = useState<ColumnChoice>(DEFAULT_COLUMNS)
  /** 用户设置里的每行个数（来自设置面 `columns`）。 */
  const [colSetting, setColSetting] = useState<number>(() => normalizeColumns(columns ?? DEFAULT_COLUMNS))
  const gridHostRef = useRef<HTMLDivElement | null>(null)
  /** 移动目标选择浮层（null = 关闭）。集合形态：单条行内移动传 `[id]`，批量传 `[...selected]`。 */
  const [movePicker, setMovePicker] = useState<{
    sessionIds: string[]
    title: string
    rows: { id: string; title: string; path: string }[]
  } | null>(null)
  /** 行内删除的两步确认（存正等待第二次点击的会话 id）。 */
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null)

  // ── 就地提示（成功/失败 3s 自动消失） ────────────────────────────────────
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showToast = (text: string, ok: boolean): void => {
    if (toastTimer.current !== null) clearTimeout(toastTimer.current)
    setToast({ text, ok })
    toastTimer.current = setTimeout(() => { setToast(null); toastTimer.current = null }, 3000)
  }
  useEffect(() => () => { if (toastTimer.current !== null) clearTimeout(toastTimer.current) }, [])

  // 收藏集合:挂载取一次。
  useEffect(() => {
    let cancelled = false
    void callSteward<{ favorites?: string[] }>('session-history-favorites-list', {}).then((res) => {
      if (cancelled || !res.ok || !Array.isArray(res.favorites)) return
      setFavorites(new Set(res.favorites))
    })
    return () => { cancelled = true }
  }, [])

  /** 星标切换:写 host 收藏域,就地更新本地集合。 */
  const toggleFavorite = (sessionId: string): void => {
    const next = !favorites.has(sessionId)
    setFavorites(prev => {
      const copy = new Set(prev)
      if (next) copy.add(sessionId)
      else copy.delete(sessionId)
      return copy
    })
    void callSteward('session-history-favorite-set', { sessionId, favorite: next })
  }

  // 标题分帧流句柄：重取/卸载时必须 abort（否则宿主会接着把日志读完）。
  const titleStream = useRef<{ abort: () => void } | null>(null)

  // 语料：挂载取一次;批量成功后 setSessions(null) 重取（宿主半已联动索引）。
  // 首屏只拿得到零 I/O 的标题（live/checkpoint）；剩下的 `pending` 行由
  // session-catalog-stream 逐条补齐，就地替换该行标题（不整表重渲染）。
  useEffect(() => {
    if (sessions !== null) return
    let cancelled = false
    callStewardItems<HostSessionItem>('session-catalog', {}).then((res) => {
      if (cancelled) return
      if (res.ok) {
        setSessions(res.items); setSelected(new Set()); setConfirmPurge(false)
        const pending = res.items
          .filter(item => item.titleSource === 'pending')
          .map(item => item.sessionId)
        titleStream.current?.abort()
        titleStream.current = null
        if (pending.length === 0) return
        titleStream.current = streamCatalogTitles(pending, {
          onTitle: (event) => {
            setSessions(prev => prev === null ? prev : prev.map(row => (row.sessionId === event.sessionId
              ? {
                  ...row,
                  ...(typeof event.title === 'string' && event.title !== '' ? { title: event.title } : {}),
                  titleSource: (event.source === 'prefix'
                    ? 'cache'
                    : event.source === 'none' ? 'none' : row.titleSource) as HostSessionItem['titleSource'],
                }
              : row)))
          },
          onError: () => {
            // 流失败（网络断/宿主不支持）：列表保持可用，待定行降为「无标题」，
            // 不得保持 pending 状态——否则每次重渲染都会再起一条流。
            setSessions(prev => prev === null ? prev : prev.map(row => (row.titleSource === 'pending'
              ? { ...row, titleSource: 'none' }
              : row)))
          },
        })
      } else setSessionsError(res.error ?? '读取会话列表失败')
    })
    return () => {
      // 只丢弃本次取数的结果；**不 abort 流**——`sessions` 每次就地替换都会重跑
      // 本 effect，在这里 abort 等于「收到第一条标题就掐断整条流」。流的生命周期
      // 归 unmount（见下方空依赖 effect）与显式重取（runBatch）管。
      cancelled = true
    }
  }, [sessions])

  // 卸载即停读：面板关闭 / 页面跳转后宿主不得继续解压日志。
  useEffect(() => () => {
    titleStream.current?.abort()
    titleStream.current = null
  }, [])

  // workspace（cwd）分组,未分组排最后;域过滤（archived 缺省按活跃对待,兼容旧宿主半）。
  /** 时间区间解析（useMemo 算一次）+ 是否激活 + 单字段更新帮助函数。 */
  const timeRanges = useMemo(() => resolveTimeRanges(timeFilter), [timeFilter])
  const timeActive = hasActiveTimeFilter(timeFilter)
  const setRange = (clock: 'created' | 'active', edge: 'from' | 'to', value: string) => {
    setTimeFilter(prev => ({ ...prev, [clock]: { ...prev[clock], [edge]: value } }))
  }

  const manageGroups = useMemo<{ cwd: string; items: HostSessionItem[] }[]>(() => {
    if (sessions === null) return []
    const byCwd = new Map<string, HostSessionItem[]>()
    const filter = { domain, workspaceFilter, favoriteIds: favorites, showFavorites, favoritesOnly, timeRanges }
    for (const item of sessions) {
      if (!isSessionVisible(item, filter)) continue
      const list = byCwd.get(item.cwd)
      if (list === undefined) byCwd.set(item.cwd, [item])
      else list.push(item)
    }
    return [...byCwd.entries()]
      .sort((a, b) => (a[0] === '' ? 1 : 0) - (b[0] === '' ? 1 : 0) || a[0].localeCompare(b[0]))
      .map(([cwd, items]) => ({ cwd, items: sortPinnedFirst(items, pinnedIds) }))
  }, [sessions, domain, favoritesOnly, favorites, showFavorites, workspaceFilter, pinnedIds, timeRanges])

  /** workspace chip 数据:全部/各 workspace 计数,按计数降序,未分组最后。 */
  const workspaceChips = useMemo<{ cwd: string; label: string; count: number }[]>(() => {
    if (sessions === null) return []
    const counts = new Map<string, number>()
    const filter = { domain, workspaceFilter: '', favoriteIds: favorites, showFavorites, favoritesOnly, timeRanges }
    for (const item of sessions) {
      if (!isSessionVisible(item, filter)) continue
      counts.set(item.cwd, (counts.get(item.cwd) ?? 0) + 1)
    }
    return [...counts.entries()]
      .sort((a, b) => (a[0] === '' ? 1 : 0) - (b[0] === '' ? 1 : 0) || (b[1] - a[1]))
      .map(([cwd, count]) => ({
        cwd,
        count,
        label: cwd === '' ? translate(t, 'manage.group.nocwd') : (cwd.split(/[\/]/).pop() ?? cwd),
      }))
  }, [sessions, domain, favoritesOnly, favorites, showFavorites, t, timeRanges])

  /** chip 折叠:默认最多 8 个,超出折叠进「还有 N 个」。 */
  const visibleChips = useMemo(() => {
    if (showAllWorkspaces) return { chips: workspaceChips, hidden: 0 }
    return { chips: workspaceChips.slice(0, 8), hidden: Math.max(0, workspaceChips.length - 8) }
  }, [workspaceChips, showAllWorkspaces])

  /** 文本过滤：支持 `工作区:` / `workspace:` 前缀（只比 cwd）；其余按标题/cwd 子串。 */
  const matchesText = (item: HostSessionItem): boolean => matchesCatalogText(item, textFilter)

  /** 当前组内可见行（文本过滤后）。 */
  const visibleGroupItems = (items: readonly HostSessionItem[]): HostSessionItem[] => items.filter(item => matchesText(item))
  /** 当前可见行（收藏/域/工作区过滤 + 文本过滤），用于有效选择与空态。 */
  const visibleRows = useMemo(
    () => manageGroups.flatMap(group => group.items.filter(item => matchesCatalogText(item, textFilter))),
    [manageGroups, textFilter],
  )
  const visibleIdSet = useMemo(() => new Set(visibleRows.map(item => item.sessionId)), [visibleRows])
  const effectiveSelected = useMemo(() => visibleSelection(selected, visibleIdSet), [selected, visibleIdSet])

  const toggleCollapsed = (key: string): void => {
    setCollapsedGroups(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const setAllCollapsed = (collapsed: boolean): void => {
    setCollapsedGroups(collapsed ? new Set(manageGroups.map(group => group.cwd)) : new Set())
  }

  // 定位 chip 选中某 workspace 时自动展开该组。
  useEffect(() => {
    if (workspaceFilter === '') return
    setCollapsedGroups(prev => {
      if (!prev.has(workspaceFilter)) return prev
      const next = new Set(prev)
      next.delete(workspaceFilter)
      return next
    })
  }, [workspaceFilter])

  // 列设置：优先由设置快照 prop 驱动——设置卡一改，本组件立刻重排（原来只在
  // 挂载时读一次 `session-health-status`，所以「设置写了、网格不跟」）。
  // prop 缺省（老宿主/裸挂载）时保留一次性读取兜底。
  useEffect(() => {
    if (columns !== undefined) {
      setColSetting(normalizeColumns(columns))
      return undefined
    }
    let alive = true
    void callSteward<{ switches?: Record<string, unknown> }>('session-health-status', {}).then((res) => {
      if (!alive || !res.ok) return
      const raw = res.switches?.columns
      if (typeof raw === 'number') setColSetting(normalizeColumns(raw))
    }).catch(() => { /* 读不到就用缺省 */ })
    return () => { alive = false }
  }, [columns])

  // 宽度变化 → 重算有效列数（窄屏强制 1 列，中屏最多 2 列）。
  useEffect(() => {
    const host = gridHostRef.current
    if (host === null || typeof ResizeObserver === 'undefined') {
      setCols(resolveColumns(colSetting, typeof window === 'undefined' ? Number.NaN : window.innerWidth))
      return
    }
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? host.clientWidth
      setCols(resolveColumns(colSetting, width))
    })
    observer.observe(host)
    return () => { observer.disconnect() }
  }, [colSetting])

  /** 行标题：`pending` 先占位（会被流覆盖），`none` 就是真的无标题。 */
  const rowTitle = (item: HostSessionItem): string => {
    if (item.title !== '') return item.title
    if (item.titleSource === 'pending') return translate(t, 'manage.title.pending')
    return translate(t, 'panel.untitled')
  }

  /** 批量动作入口：先做收藏保护与删除两步确认，再交给 executeBatch。 */
  const runBatch = (kind: 'archive' | 'unarchive' | 'purge' | 'move'): void => {
    // 'move' 不发单批请求：先弹目标选择浮层，选中后走 `handleMove`（session-move-batch）。
    if (kind === 'move') { if (batch.busy) return; openMovePickerBatch(); return }
    const ids = [...effectiveSelected]
    if (ids.length === 0 || batch.busy) return
    if (kind === 'purge' || kind === 'archive') {
      const n = countFavorites(ids, favorites)
      if (n > 0) { setFavoriteConfirm({ kind, n }); return }
    }
    if (kind === 'purge' && !confirmPurge) { setConfirmPurge(true); return }
    executeBatch(kind)
  }

  /** 执行已确认的批量动作（runBatch / 收藏确认浮层共用）。 */
  const executeBatch = (kind: 'archive' | 'unarchive' | 'purge'): void => {
    const ids = [...effectiveSelected]
    if (ids.length === 0 || batch.busy) return
    setConfirmPurge(false)
    setBatch({ busy: true, message: '', ok: true })
    const method = kind === 'archive'
      ? 'session-history-archive'
      : kind === 'unarchive' ? 'session-history-prune' : 'session-history-purge'
    void callSteward<{
      added?: number
      removed?: number
      purged?: number
      requested?: number
      requiresRestart?: boolean
      failures?: { sessionId: string; reason: string }[]
      archiveFailures?: { sessionId: string; reason: string }[]
      pendingCleanup?: string[]
    }>(method, { sessionIds: ids }).then((res) => {
      const failures = [...(res.failures ?? []), ...(res.archiveFailures ?? [])]
      const pending = res.pendingCleanup ?? []
      const base = !res.ok
        ? translate(t, 'manage.done.error', { error: res.error ?? '?' })
        : kind === 'archive'
          ? translate(t, 'manage.done.archive', { n: res.added ?? ids.length })
          : kind === 'unarchive'
            ? translate(t, 'manage.done.unarchive', { n: res.removed ?? ids.length })
            : translate(t, 'manage.done.purge', { n: res.purged ?? ids.length })
      // 逐条失败必须可见：只报成功数会让「活跃会话被拒」看起来像没反应；
      // 没删干净的单独提示（那些行留在墓碑区，脚本 tombstones 可清理/重试）。
      const withFailures = res.ok === true && (failures.length > 0 || pending.length > 0)
        ? `${base}`
          + `${failures.length > 0 ? translate(t, 'manage.done.failed', { n: failures.length, reason: failures[0]?.reason ?? '?' }) : ''}`
          + `${pending.length > 0 ? translate(t, 'manage.done.pending', { n: pending.length }) : ''}`
        : base
      // 及时性如实呈现:内存路径即时生效;文件降级路径才需要重启。
      const message = res.ok === true && res.requiresRestart === true
        ? `${withFailures} ${translate(t, 'manage.done.restart')}`
        : withFailures
      setBatch({ busy: false, message, ok: res.ok === true })
      if (res.ok) {
        setSelected(new Set())
        // 重取前先掐旧流：旧列表即将作废，继续读只是白耗磁盘。
        titleStream.current?.abort()
        titleStream.current = null
        setSessions(null)
      }
    })
  }

  const toggleOne = (sessionId: string): void => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(sessionId)) next.delete(sessionId)
      else next.add(sessionId)
      return next
    })
  }

  /**
   * 打开会话的唯一入口（双击 / 键盘 Enter）。
   *
   * 单击**不**调这里：用户定标「双击才允许跳转」，单击只做选中——
   * 鼠标滑一下就把人抛出管理台正是上一轮的痛点。
   */
  const navigate = (item: HostSessionItem): void => {
    const label = item.title !== '' ? item.title : item.sessionId
    const fail = (reason: string): void => {
      const text = reason === ''
        ? translate(t, 'manage.open.failed', { id: label })
        : `${translate(t, 'manage.open.failed', { id: label })}：${reason}`
      lastOpenError = text
      setOpenError(text)
    }
    try {
      const outcome = open(item.sessionId, {
        defer: deferOpen,
        onError: reason => { fail(reason) },
      })
      if (outcome.ok === true) {
        lastOpenError = null
        setOpenError(null)
        return
      }
      fail(outcome.error ?? '')
    } catch (err) {
      fail(String(err instanceof Error ? err.message : err))
    }
  }

  const toggleGroup = (items: readonly HostSessionItem[]): void => {
    setSelected(prev => {
      const next = new Set(prev)
      const allIn = items.every(item => next.has(item.sessionId))
      for (const item of items) {
        if (allIn) next.delete(item.sessionId)
        else next.add(item.sessionId)
      }
      return next
    })
  }

  // ── 行内动作处理 ─────────────────────────────────────────────────────────

  const handlePin = (item: HostSessionItem): void => {
    const isPinned = pinnedIds.has(item.sessionId)
    void togglePin(get, item.sessionId, !isPinned).then((res) => {
      if (res.ok) showToast(translate(t, isPinned ? 'row.unpin' : 'row.pin'), true)
      else showToast(res.error ?? translate(t, 'row.pinFailed'), false)
    })
  }

  const handleRename = (item: HostSessionItem, draft: string): void => {
    void renameSession(get, item.sessionId, draft).then((res) => {
      if (res.ok) {
        setEditing(null)
        // 不再只做乐观更新：宿主侧 memo 已在 host 半身失效，重取才是唯一可信来源。
        // （旧实现直接改本地数组，任何一次重取都会把旧标题带回来 —— 那就是「改名存不住」。）
        setSessions(null)
        showToast(translate(t, 'row.rename'), true)
      } else {
        showToast(res.error ?? translate(t, 'row.renameFailed'), false)
      }
    })
  }

  // ── 移动工作区（Phase2）─────────────────────────────────────────────────

  /**
   * 打开移动目标选择浮层：拉一次工区表（`session-workspaces-list`）。
   * 会话已在别的工区 → 该工区标灰（移过去等于原地不动；批量时不标灰，见渲染处）。
   * @param sessionIds - 要移动的会话集合（单条行内传 `[id]`，批量传勾选集合）。
   * @param title - 浮层副标题（单条传会话标题，批量传「已选 N 个」）。
   */
  const openMovePicker = (sessionIds: readonly string[], title: string): void => {
    if (sessionIds.length === 0) return
    void callStewardItems<{ id: string; title: string; path: string }>('session-workspaces-list', {}).then((res) => {
      if (!res.ok) {
        showToast(translate(t, 'move.loadFailed', { error: res.error ?? '?' }), false)
        return
      }
      setMovePicker({ sessionIds: [...sessionIds], title, rows: res.items })
    })
  }

  /** 行内单条入口：集合只有一个元素。 */
  const openMovePickerOne = (item: HostSessionItem): void => {
    openMovePicker([item.sessionId], rowTitle(item))
  }

  /** 批量入口：勾选集合 + 「已选 N 个」副标题。 */
  const openMovePickerBatch = (): void => {
    const ids = [...effectiveSelected]
    openMovePicker(ids, translate(t, 'move.pickerSubBatch', { n: ids.length }))
  }

  /** 批量收藏/取消收藏：串行写 host，逐条收集失败，随后重取收藏集合并 toast。 */
  const runBatchFavorite = (favorite: boolean): void => {
    const ids = [...effectiveSelected]
    if (ids.length === 0 || batch.busy) return
    setBatch({ busy: true, message: '', ok: true })
    void applyBatchFavorite(ids, favorite, (sessionId, flag) =>
      callSteward<{ error?: string }>('session-history-favorite-set', { sessionId, favorite: flag })
        .then(res => ({ ok: res.ok === true, error: res.error })))
      .then((outcome) => {
        const toast = composeFavoriteToast(outcome, favorite, (key, params) => translate(t, key as LocaleKey, params))
        void callSteward<{ favorites?: string[] }>('session-history-favorites-list', {}).then((res) => {
          if (res.ok && Array.isArray(res.favorites)) setFavorites(new Set(res.favorites))
        }).catch(() => {})
        setBatch({ busy: false, message: toast.text, ok: toast.ok })
        showToast(toast.text, toast.ok)
      })
  }

  /**
   * 真执行移动（单条与批量共用）：成功后重取列表 + toast（含履历已记）。
   *
   * 走 `session-move-batch`（host 侧串行逐条搬盘，一次往返拿回逐条结果）——
   * 单条只是集合长度为 1 的特例，不需要第二条链路。
   * **不做乐观更新**：部分失败时面板必须显示真位置（R1）。
   */
  const handleMove = (targetWorkspaceId: string): void => {
    const picker = movePicker
    if (picker === null) return
    setMovePicker(null)
    const requested = picker.sessionIds.length
    const target = picker.rows.find(row => row.id === targetWorkspaceId)
    const targetTitle = target?.title ?? targetWorkspaceId
    void callHostAny<{
      moved?: number
      requested?: number
      failures?: { sessionId: string; reason?: string; code?: string }[]
    }>('session-move-batch', {
      sessionIds: picker.sessionIds,
      targetWorkspaceId,
    }).then((res) => {
      if (res.ok !== true) {
        showToast(translate(t, 'move.failed', { error: res.error ?? '?' }), false)
        return
      }
      const moved = res.moved ?? 0
      // 文案规则在 move-toast.ts（纯函数，可单测）：全成 / 部分失败 / 一条没成
      // / live 跳过 / 多条失败各自的措辞都在那里。
      const toast = composeMoveToast({
        requested,
        moved,
        failures: res.failures ?? [],
        targetTitle,
        t: (key, params) => translate(t, key as LocaleKey, params),
      })
      showToast(toast.text, toast.ok)
      // 移动是写宿主私有存储：无论成败都重取（成功的那些行位置已经变了）。
      titleStream.current?.abort()
      titleStream.current = null
      setSessions(null)
      setSelected(new Set())
    })
  }

  /**
   * 行内删除（两步确认）。
   *
   * 复用批量清理同一条链路（归档 → 删 → 墓碑 → 备份）；活跃会话由 host 侧
   * `stopActivity` 处理。**不受 `directDelete` 开关限制** —— 那个开关只管侧栏
   * 菜单入口，面板即管理端（与既有「管理端批量删除不受限」同口径）。
   */
  const handleDeleteRow = (item: HostSessionItem): void => {
    if (deleteConfirm !== item.sessionId) {
      setDeleteConfirm(item.sessionId)
      return
    }
    setDeleteConfirm(null)
    setBatch({ busy: true, message: '', ok: true })
    void callSteward<{ purged?: number }>('session-history-purge', { sessionIds: [item.sessionId] }).then((res) => {
      setBatch({
        busy: false,
        message: res.ok
          ? translate(t, 'manage.done.purge', { n: res.purged ?? 1 })
          : translate(t, 'manage.done.error', { error: res.error ?? '?' }),
        ok: res.ok,
      })
      if (res.ok) {
        titleStream.current?.abort()
        titleStream.current = null
        setSessions(null)
      }
    })
  }

  const handleFork = (item: HostSessionItem): void => {    void forkSession(get, item.sessionId).then((res) => {
      if (res.ok) {
        titleStream.current?.abort()
        titleStream.current = null
        setSessions(null) // 重取列表
        showToast(translate(t, 'row.clone', { id: res.childId ?? '' }), true)
      } else {
        showToast(res.error ?? translate(t, 'row.cloneFailed'), false)
      }
    })
  }

  const handleCopyUUID = (sessionId: string): void => {
    const doCopy = (): void => {
      showToast(translate(t, 'row.idCopied'), true)
    }
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      navigator.clipboard.writeText(sessionId).then(doCopy).catch(() => {
        fallbackCopy(sessionId, doCopy)
      })
    } else {
      fallbackCopy(sessionId, doCopy)
    }
  }

  const handleOpenInApp = (app: string | undefined, cwd: string): void => {
    if (!app) return
    void launchOpenInApp(app, cwd).then((res) => {
      if (!res.ok) showToast(res.error ?? translate(t, 'row.openFailed'), false)
    })
  }

  useEffect(() => { injectManageStyles() }, [])

  if (sessionsError !== null) {
    return createElement('div', { className: 'dmss_error' }, sessionsError)
  }
  if (sessions === null) {
    return createElement('div', { className: 'dmss_status' }, translate(t, 'panel.loadingSessions'))
  }
  const children: ReactElement[] = [
    createElement('input', {
      key: 'search',
      className: 'dmss_search',
      style: { margin: '8px 10px 0', flex: 'none' },
      type: 'text',
      placeholder: translate(t, 'manage.search'),
      value: textFilter,
      onChange: (e: { target: { value: string } }) => { setTextFilter(e.target.value) },
    }),
    createElement('div', { key: 'wsChips', className: 'dmss_chips', role: 'group', 'aria-label': translate(t, 'workspace.label') }, [
      createElement('span', { key: 'label', style: { flex: 'none', fontSize: '12px', color: 'var(--dsw-alias-label-caption)' } }, translate(t, 'workspace.label')),
      createElement('button', {
        key: 'all',
        type: 'button',
        className: `dmss_chip${workspaceFilter === '' ? ' dmss_chipActive' : ''}`,
        'aria-pressed': workspaceFilter === '',
        onClick: () => { setWorkspaceFilter('') },
      }, `${translate(t, 'domain.all')} (${workspaceChips.reduce((s, c) => s + c.count, 0)})`),
      ...visibleChips.chips.map(chip => createElement('button', {
        key: chip.cwd === '' ? '(nocwd)' : chip.cwd,
        type: 'button',
        className: `dmss_chip${workspaceFilter === chip.cwd ? ' dmss_chipActive' : ''}`,
        'aria-pressed': workspaceFilter === chip.cwd,
        onClick: () => { setWorkspaceFilter(current => (current === chip.cwd ? '' : chip.cwd)) },
      }, `${chip.label} (${chip.count})`)),
      visibleChips.hidden > 0 && createElement('button', {
        key: 'more', type: 'button', className: 'dmss_chip',
        onClick: () => { setShowAllWorkspaces(true) },
      }, translate(t, 'workspace.more', { n: visibleChips.hidden })),
      showAllWorkspaces && workspaceChips.length > 8 && createElement('button', {
        key: 'less', type: 'button', className: 'dmss_chip',
        onClick: () => { setShowAllWorkspaces(false) },
      }, translate(t, 'workspace.less')),
      createElement('span', { key: 'gap', style: { flex: 1 } }),
      manageGroups.length > 1 && createElement('button', {
        key: 'collapseAll', type: 'button', className: 'dmss_chip',
        onClick: () => { setAllCollapsed(true) },
      }, translate(t, 'group.collapseAll')),
      manageGroups.length > 1 && createElement('button', {
        key: 'expandAll', type: 'button', className: 'dmss_chip',
        onClick: () => { setAllCollapsed(false) },
      }, translate(t, 'group.expandAll')),
    ]),
    createElement('div', { key: 'chips', className: 'dmss_chips', role: 'group', 'aria-label': translate(t, 'domain.all') }, [
      ...(['all', 'active', 'archived'] as const).map(id => createElement('button', {
        key: id,
        type: 'button',
        className: `dmss_chip${domain === id ? ' dmss_chipActive' : ''}`,
        'aria-pressed': domain === id,
        onClick: () => { setDomain(id) },
      }, translate(t, `domain.${id}` as LocaleKey))),
      createElement('button', {
        key: 'favorites',
        type: 'button',
        className: `dmss_chip${favoritesOnly ? ' dmss_chipActive' : ''}`,
        'aria-pressed': favoritesOnly,
        disabled: !showFavorites,
        onClick: () => { if (showFavorites) setFavoritesOnly(v => !v) },
      }, `★ ${translate(t, 'filter.favorites')}`),
      createElement('label', {
        key: 'showFavorites',
        className: 'dmss_filterToggle',
        title: translate(t, 'filter.showFavorites'),
      }, [
        createElement('input', {
          type: 'checkbox',
          checked: showFavorites,
          onChange: (e: { target: { checked: boolean } }) => {
            setShowFavorites(e.target.checked)
            if (!e.target.checked) { setFavoritesOnly(false); setSelected(prev => pruneHiddenFavorites(prev, favorites, false)) }
          },
        }),
        createElement('span', null, translate(t, 'filter.showFavorites')),
      ]),
    ]),
    createElement('div', { key: 'timeChips', className: 'dmss_chips', role: 'group', 'aria-label': translate(t, 'time.label') }, [
      createElement('span', { key: 'label', style: { flex: 'none', fontSize: '12px', color: 'var(--dsw-alias-label-caption)' } }, translate(t, 'time.label')),
      createElement('span', { key: 'createdLabel', className: 'dmss_timeLabel' }, translate(t, 'time.created')),
      createElement('input', { key: 'createdFrom', type: 'date', className: 'dmss_date', value: timeFilter.created.from, title: translate(t, 'time.created.from'), 'aria-label': translate(t, 'time.created.from'), onChange: (e: { target: { value: string } }) => { setRange('created', 'from', e.target.value) } }),
      createElement('span', { key: 'sep1', className: 'dmss_timeSep' }, '–'),
      createElement('input', { key: 'createdTo', type: 'date', className: 'dmss_date', value: timeFilter.created.to, title: translate(t, 'time.created.to'), 'aria-label': translate(t, 'time.created.to'), onChange: (e: { target: { value: string } }) => { setRange('created', 'to', e.target.value) } }),
      createElement('span', { key: 'activeLabel', className: 'dmss_timeLabel' }, translate(t, 'time.active')),
      createElement('input', { key: 'activeFrom', type: 'date', className: 'dmss_date', value: timeFilter.active.from, title: translate(t, 'time.active.from'), 'aria-label': translate(t, 'time.active.from'), onChange: (e: { target: { value: string } }) => { setRange('active', 'from', e.target.value) } }),
      createElement('span', { key: 'sep2', className: 'dmss_timeSep' }, '–'),
      createElement('input', { key: 'activeTo', type: 'date', className: 'dmss_date', value: timeFilter.active.to, title: translate(t, 'time.active.to'), 'aria-label': translate(t, 'time.active.to'), onChange: (e: { target: { value: string } }) => { setRange('active', 'to', e.target.value) } }),
      timeActive && createElement('button', { key: 'clearTime', type: 'button', className: 'dmss_chip', onClick: () => { setTimeFilter(EMPTY_TIME_FILTER) } }, translate(t, 'time.clear')),
    ]),
    createElement('div', { key: 'hint', className: 'dmss_manageHint' }, [
      translate(t, 'manage.hint'),
      createElement('span', { key: 'sep', style: { display: 'block', marginTop: '2px' } }, translate(t, 'manage.restartHint')),
      createElement('span', { key: 'openHint', style: { display: 'block', marginTop: '2px' } }, translate(t, 'manage.hint.open')),
    ]),
    // 跳转失败的容错带：面板与勾选/滚动位置全部保留，只多这一行提示。
    ...(openError === null ? [] : [createElement('div', { key: 'openError', className: 'dmss_openError', role: 'alert' }, [
      createElement('span', { key: 'text', className: 'dmss_openErrorText', title: openError }, openError),
      createElement('button', {
        key: 'close',
        type: 'button',
        className: 'dmss_openErrorClose',
        title: translate(t, 'manage.open.dismiss'),
        onClick: () => { lastOpenError = null; setOpenError(null) },
      }, '×'),
    ])]),
    // 就地成功/失败提示（3s 自动消失）
    ...(toast === null ? [] : [createElement('div', {
      key: 'toast',
      className: `dmss_toast${toast.ok ? ' dmss_toastOk' : ' dmss_toastErr'}`,
      role: 'status',
    }, toast.text)]),
    ...(visibleRows.length === 0 ? [createElement('div', { key: 'empty', className: 'dmss_empty' },
      (workspaceFilter !== '' || textFilter.trim() !== '' || domain !== 'all' || favoritesOnly || !showFavorites || timeActive)
        ? translate(t, 'panel.noMatch')
        : translate(t, 'panel.noSessions'))] : []),
    createElement('div', { key: 'groups', className: 'dmss_manageList' },
      ...manageGroups.map(group => createElement('div', { key: group.cwd === '' ? '(nocwd)' : group.cwd, className: 'dmss_group' }, [
        createElement('div', {
          key: 'head',
          className: 'dmss_groupHead',
          title: translate(t, 'group.collapse'),
          onClick: () => { toggleCollapsed(group.cwd) },
        }, [
          createElement('span', { key: 'chev', style: { flex: 'none', fontSize: '10px', color: 'var(--dsw-alias-label-caption)', transition: 'transform .15s', transform: collapsedGroups.has(group.cwd) ? 'rotate(0deg)' : 'rotate(90deg)' } }, '▶'),
          createElement('span', { key: 'check', className: 'dmss_check' },
            createElement('input', {
              type: 'checkbox',
              checked: visibleGroupItems(group.items).length > 0 && visibleGroupItems(group.items).every(item => selected.has(item.sessionId)),
              onChange: () => { toggleGroup(visibleGroupItems(group.items)) },
              onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation() },
              title: translate(t, 'manage.selectGroup'),
            })),
          createElement('span', { key: 'title', className: 'dmss_groupTitle' }, group.cwd === '' ? translate(t, 'manage.group.nocwd') : group.cwd),
          createElement('span', { key: 'count', className: 'dmss_groupCount' }, `${visibleGroupItems(group.items).length}/${group.items.length}`),
          // explorer / git 按钮：只在 cwd 非空且 app 可用时渲染
          (group.cwd !== '' && (explorerApp !== undefined || gitApp !== undefined))
            ? createElement('div', { key: 'groupActs', className: 'dmss_groupActions' }, [
                explorerApp !== undefined
                  ? iconBtn('explorer', translate(t, 'row.explorer'),
                      iconFolder(),
                      false, '',
                      () => { handleOpenInApp(explorerApp, group.cwd) })
                  : null,
                gitApp !== undefined
                  ? iconBtn('git', translate(t, 'row.git'),
                      iconGit(),
                      false, '',
                      () => { handleOpenInApp(gitApp, group.cwd) })
                  : null,
              ])
            : null,
        ]),
        ...(collapsedGroups.has(group.cwd) ? [] : [createElement('div', {
          key: 'grid',
          className: `dmss_grid${cols === 1 ? ' dmss_gridOne' : ''}`,
        }, visibleGroupItems(group.items).map(item => createElement('div', {
          key: item.sessionId,
          role: 'button',
          tabIndex: 0,
          className: `dmss_row${activeId === item.sessionId ? ' dmss_rowActive' : ''}${favorites.has(item.sessionId) ? ' dmss_rowFav' : ''}`,
          title: translate(t, 'manage.row.openHint', { title: rowTitle(item) }),
          // 单击：只选中高亮（不跳转）——双击才打开，避免误触被抛出管理台。
          onClick: () => { setActiveId(item.sessionId) },
          onDoubleClick: () => { navigate(item) },
          // 键盘是明确意图：Enter / 空格 直接打开。
          onKeyDown: (e: { key: string }) => { if (e.key === 'Enter' || e.key === ' ') navigate(item) },
        }, [
          createElement('span', { key: 'line', className: 'dmss_rowTitle' }, [
            pinnedIds.has(item.sessionId)
              ? createElement('span', { key: 'pin', className: 'dmss_pinnedIcon', 'aria-hidden': true, title: translate(t, 'row.pin') }, iconPin(true))
              : null,
            createElement('span', { key: 'check', className: 'dmss_check' },
              createElement('input', {
                type: 'checkbox',
                checked: selected.has(item.sessionId),
                onChange: () => { toggleOne(item.sessionId) },
                onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation() },
                // 双击星标/勾选框不得连带打开会话（dblclick 会绕过 click 的 stopPropagation）。
                onDoubleClick: (e: { stopPropagation: () => void }) => { e.stopPropagation() },
              })),
            createElement('button', {
              key: 'star',
              type: 'button',
              className: `dmss_star${favorites.has(item.sessionId) ? ' dmss_starOn' : ''}`,
              title: translate(t, favorites.has(item.sessionId) ? 'star.on' : 'star.off'),
              onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation(); toggleFavorite(item.sessionId) },
              onDoubleClick: (e: { stopPropagation: () => void }) => { e.stopPropagation() },
            }, favorites.has(item.sessionId) ? '★' : '☆'),
            // 改名模式：如果当前行在编辑中则显示输入框
            editing?.id === item.sessionId
              ? createElement('input', {
                  key: 'edit',
                  autoFocus: true,
                  className: 'dmss_search',
                  style: { flex: '1 1 auto', minWidth: 0, height: '20px', fontSize: '12px' },
                  value: editing.draft,
                  onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation() },
                  onDoubleClick: (e: { stopPropagation: () => void }) => { e.stopPropagation() },
                  onChange: (e: { target: { value: string } }) => { setEditing(prev => prev === null ? prev : { ...prev, draft: e.target.value }) },
                  onKeyDown: (e: { key: string; stopPropagation: () => void }) => {
                    e.stopPropagation()
                    if (e.key === 'Enter') { void handleRename(item, editing.draft) }
                    else if (e.key === 'Escape') { setEditing(null) }
                  },
                })
              : createElement('span', { key: 'x', className: 'dmss_titleText' }, rowTitle(item)),
            item.archived === true && createElement('span', { key: 'arch', className: 'dmss_tagArch' }, translate(t, 'tag.archived')),
            createElement('span', { key: 'tag', className: 'dmss_tag', title: `${translate(t, 'time.created')}: ${fmtFull(item.createdAt ?? item.updatedAt)} · ${translate(t, 'time.active')}: ${fmtFull(item.lastActiveAt)}` }, fmtTime(item.lastActiveAt || (item.createdAt ?? item.updatedAt))),
          ]),
          // 元信息行：短 id + 悬浮全 id + 复制按钮
          createElement('span', { key: 'meta', className: 'dmss_meta' }, [
            createElement('span', { key: 'uuid', className: 'dmss_uuid', title: item.sessionId }, item.sessionId.slice(0, 13)),
            iconBtn('copyId', translate(t, 'row.copyId'),
              iconCopy(),
              false, '',
              () => { handleCopyUUID(item.sessionId) }),
          ]),
          // 行内动作区（hover/focus 显示）
          createElement('div', { key: 'acts', className: 'dmss_rowActions', onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation() }, onDoubleClick: (e: { stopPropagation: () => void }) => { e.stopPropagation() } }, [
            iconBtn('pinBtn', translate(t, pinnedIds.has(item.sessionId) ? 'row.unpinAction' : 'row.pinAction'),
              iconPin(pinnedIds.has(item.sessionId)),
              !capabilitiesOf({ archived: item.archived === true || archivedIds.has(item.sessionId), live: liveIds === undefined ? undefined : liveIds.has(item.sessionId) }).pin,
              translate(t, 'row.archivedHint'),
              () => { handlePin(item) }),
            iconBtn('renameBtn', translate(t, 'row.renameAction'),
              iconRename(),
              !capabilitiesOf({ archived: item.archived === true || archivedIds.has(item.sessionId), live: liveIds === undefined ? undefined : liveIds.has(item.sessionId) }).rename,
              translate(t, 'row.archivedHint'),
              () => { setEditing({ id: item.sessionId, draft: item.title }) }),
            iconBtn('cloneBtn', translate(t, 'row.cloneAction'),
              iconClone(),
              !capabilitiesOf({ archived: item.archived === true || archivedIds.has(item.sessionId), live: liveIds === undefined ? undefined : liveIds.has(item.sessionId) }).fork,
              translate(t, 'row.archivedHint'),
              () => { handleFork(item) }),
            // 移动工区：host 侧只拒 live 会话（#4 起归档会话可移动 —— 归档集合是
            // global 平铺列表，按 session id 记账，与工区无关），这里用同一条件灰掉。
            iconBtn('moveBtn', translate(t, 'move.action'),
              iconMove(),
              liveIds !== undefined && liveIds.has(item.sessionId),
              translate(t, 'move.liveHint'),
              () => { openMovePickerOne(item) }),
            // 删除：两步确认（第一次点变红，第二次真删）。
            iconBtn('delBtn', translate(t, deleteConfirm === item.sessionId ? 'row.deleteConfirm' : 'row.deleteAction'),
              iconTrash(),
              false, '',
              () => { handleDeleteRow(item) }),
          ]),
        ])))]),
      ])),
    ),
  ]

  if (movePicker !== null) {
    // 当前所在工区：单条移动时置灰；批量（≥2）不置灰（集合里可能有的在、有的不在，
    // 置灰会误伤 —— spec §B）。
    const pickerCwd = movePicker.sessionIds.length === 1
      ? (sessions ?? []).find(s2 => s2.sessionId === movePicker.sessionIds[0])?.cwd
      : undefined
    children.push(createElement(MovePickerOverlay, {
      key: 'movePicker',
      title: translate(t, 'move.action'),
      subtitle: movePicker.title,
      rows: movePicker.rows,
      isDisabled: (row) => pickerCwd !== undefined && row.path === pickerCwd,
      onPick: (row) => { handleMove(row.id) },
      onCancel: () => { setMovePicker(null) },
      cancelLabel: translate(t, 'row.moveCancel'),
      emptyLabel: translate(t, 'move.submenuEmpty'),
    }))
  }

  if (favoriteConfirm !== null) {
    const purge = favoriteConfirm.kind === 'purge'
    children.push(createElement(FavoriteBatchConfirm, {
      key: 'favoriteConfirm',
      title: translate(t, purge ? 'confirm.batch.purgeTitle' : 'confirm.batch.archiveTitle'),
      message: translate(t, purge ? 'confirm.batch.purgeFavorites' : 'confirm.batch.archiveFavorites', { n: favoriteConfirm.n }),
      confirmLabel: translate(t, purge ? 'confirm.batch.purgeGo' : 'confirm.batch.archiveGo'),
      cancelLabel: translate(t, 'confirm.batch.cancel'),
      danger: purge,
      onConfirm: () => { const kind = favoriteConfirm.kind; setFavoriteConfirm(null); executeBatch(kind) },
      onCancel: () => { setFavoriteConfirm(null) },
    }))
  }

  if (effectiveSelected.size > 0) {
    children.push(createElement('div', { key: 'batch', className: 'dmss_batchBar' }, [
      createElement('span', { key: 'info', className: 'dmss_batchInfo' }, batch.message !== ''
        ? batch.message
        : translate(t, 'manage.selected', { n: effectiveSelected.size })),
      createElement('button', {
        key: 'archive', type: 'button', className: 'dmss_actBtn', disabled: batch.busy,
        onClick: () => { runBatch('archive') },
      }, translate(t, 'manage.batch.archive')),
      createElement('button', {
        key: 'unarchive', type: 'button', className: 'dmss_actBtn', disabled: batch.busy,
        onClick: () => { runBatch('unarchive') },
      }, translate(t, 'manage.batch.unarchive')),
      // 移动在「取消归档」之后、「删除」之前：破坏性动作保持最右，移动属可还原动作。
      createElement('button', {
        key: 'move', type: 'button', className: 'dmss_actBtn', disabled: batch.busy,
        onClick: () => { runBatch('move') },
      }, translate(t, 'move.batch')),
      createElement('button', {
        key: 'favoriteOn', type: 'button', className: 'dmss_actBtn', disabled: batch.busy,
        onClick: () => { runBatchFavorite(true) },
      }, translate(t, 'manage.batch.favoriteOn')),
      createElement('button', {
        key: 'favoriteOff', type: 'button', className: 'dmss_actBtn', disabled: batch.busy,
        onClick: () => { runBatchFavorite(false) },
      }, translate(t, 'manage.batch.favoriteOff')),
      createElement('button', {
        key: 'purge', type: 'button',
        // 两步确认的第二步：红底白字实心（对齐宿主原生危险按钮，用户定标
        // 2026-10-20）——白字不赌主题令牌（tip 色在亮色主题下对比度不足）。
        className: `dmss_actBtn${confirmPurge ? ' dmss_btnDangerSolid' : ' dmss_btnDanger'}`, disabled: batch.busy,
        onClick: () => { runBatch('purge') },
      }, confirmPurge ? translate(t, 'manage.batch.confirm') : translate(t, 'manage.batch.delete')),
      batch.busy && createElement('span', { key: 'busy', className: 'dmss_batchInfo' }, translate(t, 'manage.batch.working')),
    ]))
  }

  return createElement('div', {
    className: 'dmss_manageRoot',
    ref: gridHostRef,
    style: { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, '--dmss-cols': String(cols) } as React.CSSProperties,
  }, children)
}

/** Format an epoch-ms timestamp: today → HH:mm, else YYYY-MM-DD HH:mm. */
function fmtTime(ms: number): string {
  if (!ms || typeof ms !== 'number') return ''
  try {
    const d = new Date(ms)
    const now = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const sameDay = d.getFullYear() === now.getFullYear()
      && d.getMonth() === now.getMonth()
      && d.getDate() === now.getDate()
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
    if (sameDay) return time
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`
  } catch {
    return ''
  }
}

/** Format an epoch-ms timestamp as YYYY-MM-DD HH:mm; 0/non-number → '—'. */
function fmtFull(ms: number | undefined): string {
  if (!ms || typeof ms !== 'number') return '—'
  try {
    const d = new Date(ms)
    const pad = (n: number): string => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  } catch {
    return '—'
  }
}
