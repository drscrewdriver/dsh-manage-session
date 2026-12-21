/**
 * 体检面板：体检（多门）→ 处方（命令清单）→ 出院（可逆处置 + before/after 对照）。
 *
 * 三态流转完全由 host 侧报告驱动，客户端只做展示与触发；重型动作都在 host，
 * 渲染周期内不发同步重活。
 */
import { createElement, useEffect, useState, type ReactElement } from 'react'
import {
  callHostAny,
  type CompactionBatchRepairResponse,
  type CompactionRepairResponse,
  type HealthGate,
  type HealthRepairResponse,
  type HealthReport,
  type HealthScanResponse,
  type HealthSessionResponse,
  type SourceMigrateResponse,
} from './host-api.ts'
import { translate, type LocaleKey } from './locales.ts'

/** 面板收到的字典面。 */
export type PanelTranslate = (key: LocaleKey, params?: Record<string, unknown>) => string

const GATE_LABEL: Record<HealthGate['id'], LocaleKey> = {
  'generation': 'health.gate.generation',
  'log-integrity': 'health.gate.log-integrity',
  'compaction-span': 'health.gate.compaction-span',
  'projection-cache': 'health.gate.projection-cache',
  'lossless-json': 'health.gate.lossless-json',
  'cold-read': 'health.gate.cold-read',
  'source-kind': 'health.gate.source-kind',
}

const LEVEL_LABEL = {
  ok: 'health.level.ok',
  warn: 'health.level.warn',
  skipped: 'health.level.skipped',
  fail: 'health.level.fail',
} as const

/**
 * 单批扫描的会话数。
 *
 * 宿主侧 `scanSessions` 是同步循环，一次批太大就长时间占住事件循环、界面全无反馈。
 * 小批次连续调用把控制权交回客户端：每批之间有真实的进度与计时，且宿主无需持有
 * 跨请求状态（见 host/health/scan.ts 的 offset 语义）。
 */
const SCAN_BATCH = 5

export interface HealthScanCall {
  <T>(method: string, body: unknown, timeout?: number): Promise<Partial<T> & { ok: boolean; error?: string }>
}

/**
 * 跑完一轮真实的分批体检。
 *
 * 首批**绝不带 `resume`**：宿主无缓存时对 resume 只回 `cached:false` + `scanned:0`，
 * 若把 `scanned:0` 当成「语料已走完」，空 findings 就会被显示成「未发现异常会话」。
 * `resume` 只留给挂载时的一次缓存探测（见组件里的 useEffect）。
 */
export async function collectHealthFindings(
  call: HealthScanCall,
  onProgress?: (done: number, total: number) => void,
): Promise<{ findings?: HealthReport[]; error?: string }> {
  const collected: HealthReport[] = []
  let offset = 0
  for (;;) {
    const res = await call<HealthScanResponse>(
      'session-health-scan',
      { limit: SCAN_BATCH, offset, onlyProblems: true },
      120_000,
    )
    if (res.ok !== true) return { error: res.error ?? '体检失败' }
    // 防御：真扫描不该回 cached；万一回了也不把它的 scanned:0 当扫描结果。
    if (res.cached === true) return { findings: collected.length > 0 ? collected : (res.findings ?? []) }
    const total = res.total ?? 0
    const scanned = res.scanned ?? 0
    collected.push(...(res.findings ?? []))
    offset += scanned
    onProgress?.(offset, total)
    if (scanned === 0 || offset >= total) break
  }
  return { findings: collected }
}

/**
 * 把缓存生成时刻折成一个粗粒度的相对时间 key。
 *
 * 不引第三方 i18n/时间库：四档粒度足够表达「这是刚才的 / 是昨天的」，
 * 而这正是用户判断「要不要刷新」所需的全部信息。
 */
function relativeAgo(generatedAt: number, now: number): { key: LocaleKey; n: number } {
  const seconds = Math.max(0, Math.round((now - generatedAt) / 1000))
  if (seconds < 60) return { key: 'health.ago.justNow', n: 0 }
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return { key: 'health.ago.minutes', n: minutes }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return { key: 'health.ago.hours', n: hours }
  return { key: 'health.ago.days', n: Math.floor(hours / 24) }
}

/** 体检面板。 */
export function HealthPanel({ t, onClose }: { t?: PanelTranslate; onClose: () => void }): ReactElement {
  const [scanning, setScanning] = useState(false)
  const [findings, setFindings] = useState<HealthReport[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [detail, setDetail] = useState<HealthSessionResponse | null>(null)
  const [repairing, setRepairing] = useState(false)
  const [migrating, setMigrating] = useState(false)
  /** 署名转换结果提示（一次性；点击转换或返回列表时清除）。 */
  const [migrateNote, setMigrateNote] = useState<string | null>(null)
  const [spanRepairing, setSpanRepairing] = useState(false)
  /** compaction 区间改写结果提示（一次性；同上）。 */
  const [spanNote, setSpanNote] = useState<string | null>(null)
  const [spanBatchRepairing, setSpanBatchRepairing] = useState(false)
  /** 批量区间改写结果提示（一次性；新一轮体检时清除）。 */
  const [spanBatchNote, setSpanBatchNote] = useState<string | null>(null)
  const [discharge, setDischarge] = useState<HealthRepairResponse | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  /** 分批扫描进度：done = 已访问会话数，total = 语料总数（0 表示尚未拿到分母）。 */
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [startedAt, setStartedAt] = useState(0)
  const [elapsedMs, setElapsedMs] = useState(0)
  /** 缓存命中时的元信息；非 null 即「当前列表来自缓存」，必须露出生成时间。 */
  const [cacheInfo, setCacheInfo] = useState<{ generatedAt: number; total: number; currentTotal: number } | null>(null)
  /** 相对时间的走字刻度：缓存提示里的「N 分钟前」需要自己更新。 */
  const [, setClockTick] = useState(0)

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [onClose])

  // 挂载时零成本探一次缓存：命中就直接出内容。
  // 不命中时**什么都不做**——绝不偷偷跑扫描，挂载即干重活正是上一版被诟病的地方。
  useEffect(() => {
    void callHostAny<HealthScanResponse>('session-health-scan', { resume: true }, 30_000)
      .then((res) => {
        if (res.ok === true && res.cached === true) {
          setFindings(res.findings ?? [])
          setCacheInfo({
            generatedAt: res.generatedAt ?? 0,
            total: res.total ?? 0,
            currentTotal: res.currentTotal ?? res.total ?? 0,
          })
        }
      })
  }, [])

  // 相对时间的走字：只在确实显示缓存提示时才起定时器。
  useEffect(() => {
    if (cacheInfo === null) return
    const timer = setInterval(() => { setClockTick(tick => tick + 1) }, 30_000)
    return () => { clearInterval(timer) }
  }, [cacheInfo])

  // 计时器只在扫描期间跑：给「不知道是否还在运行」一个可动的读数。
  useEffect(() => {
    if (!scanning || startedAt === 0) return
    const timer = setInterval(() => { setElapsedMs(Date.now() - startedAt) }, 100)
    return () => { clearInterval(timer) }
  }, [scanning, startedAt])

  const runScan = (): void => {
    // 「开始体检」/「刷新」一律走真实扫描；缓存只由挂载时的 resume 探测读取。
    setScanning(true)
    setError(null)
    setDetail(null)
    setDischarge(null)
    setMigrateNote(null)
    setSpanBatchNote(null)
    setFindings(null)
    setCacheInfo(null)
    setProgress({ done: 0, total: 0 })
    setStartedAt(Date.now())
    setElapsedMs(0)
    void (async () => {
      try {
        const { findings, error: scanError } = await collectHealthFindings(callHostAny, (done, total) => {
          setProgress({ done, total })
        })
        if (scanError !== undefined) {
          setError(scanError)
          return
        }
        setFindings(findings ?? [])
      } catch (err: unknown) {
        setError(String(err instanceof Error ? err.message : err))
      } finally {
        setScanning(false)
      }
    })()
  }

  /**
   * 把单会话的最新报告同步进列表。
   *
   * 宿主侧缓存已就地回写（见 index.ts 的 `cache?.patch`），客户端列表必须同步，
   * 否则退回列表时会看到已被处置的行还挂着旧档位。
   */
  const reconcileRow = (next: HealthReport): void => {
    setFindings((prev) => {
      if (prev === null) return prev
      const index = prev.findIndex(item => item.sessionId === next.sessionId)
      // 与缓存视图同构：只列非 ok，转好的行直接摘掉。
      if (next.level === 'ok') return index < 0 ? prev : prev.filter(item => item.sessionId !== next.sessionId)
      return index < 0 ? [...prev, next] : prev.map(item => (item.sessionId === next.sessionId ? next : item))
    })
  }

  const openDetail = (sessionId: string): void => {
    setError(null)
    setDischarge(null)
    setMigrateNote(null)
    void callHostAny<HealthSessionResponse>('session-health-session', { sessionId }, 120_000)
      .then((res) => {
        if (res.ok === true) {
          setDetail(res)
          if (res.report !== undefined) reconcileRow(res.report)
        } else setError(res.error ?? '读取体检详情失败')
      })
      .catch((err: unknown) => setError(String(err instanceof Error ? err.message : err)))
  }

  const runRepair = (sessionId: string): void => {
    setRepairing(true)
    setError(null)
    void callHostAny<HealthRepairResponse>('session-health-repair', { sessionId }, 120_000)
      .then((res) => {
        if (res.ok === true) {
          setDischarge(res)
          if (res.after !== undefined) {
            setDetail({ ok: true, report: res.after, prescriptions: res.prescriptions })
            reconcileRow(res.after)
          }
        } else {
          setError(res.error ?? '处置失败')
        }
      })
      .catch((err: unknown) => setError(String(err instanceof Error ? err.message : err)))
      .finally(() => setRepairing(false))
  }

  const copy = (text: string): void => {
    try {
      void navigator.clipboard?.writeText(text)
      setCopied(text)
    } catch { /* 剪贴板不可用时仍然展示命令 */ }
  }

  // 署名转换：仅当 source-kind 门报 warn（v4 日志里观测到旧署名行）时出现。
  // 成败都回写最新报告；结果提示一次性展示，避免残留误导。
  const runSourceMigrate = (sessionId: string): void => {
    setMigrating(true)
    setError(null)
    setMigrateNote(null)
    void callHostAny<SourceMigrateResponse>('session-health-source-migrate', { sessionId }, 120_000)
      .then((res) => {
        if (res.after !== undefined) {
          setDetail({ ok: true, report: res.after, prescriptions: detail?.prescriptions ?? [] })
          reconcileRow(res.after)
        }
        const changed = res.outcome?.changedRows ?? 0
        if (res.ok === true && changed > 0) {
          setMigrateNote(translate(t, 'health.sourceMigrated', { n: changed, backup: res.outcome?.backup ?? '' }))
        } else if (res.ok === true) {
          setMigrateNote(translate(t, 'health.sourceMigrateNone'))
        } else {
          setMigrateNote(translate(t, 'health.sourceMigrateFail', { error: res.outcome?.error ?? res.error ?? '未知原因' }))
        }
      })
      .catch((err: unknown) => setError(String(err instanceof Error ? err.message : err)))
      .finally(() => setMigrating(false))
  }

  // compaction 区间改写：只在 compaction-span 门报 fail/warn（区间记录不等于事件当时
  // 的 surface 片段，宿主会拒绝加载该会话）时出现。它**会改写会话日志**——所以
  // 提示必须同时给出改了几条与备份路径，让用户能自行回退。
  const runSpanRepair = (sessionId: string): void => {
    setSpanRepairing(true)
    setError(null)
    setSpanNote(null)
    void callHostAny<CompactionRepairResponse>('session-health-compaction-repair', { sessionId }, 120_000)
      .then((res) => {
        if (res.after !== undefined) {
          setDetail({ ok: true, report: res.after, prescriptions: detail?.prescriptions ?? [] })
          reconcileRow(res.after)
        }
        const repaired = res.outcome?.repaired ?? 0
        if (res.ok === true && repaired > 0) {
          // 改写日志后宿主内存态与投影缓存仍是修复前快照：必须重启才生效。
          setSpanNote(`${translate(t, 'health.compactionRepaired', { n: repaired, backup: res.outcome?.backup ?? '' })} ${translate(t, 'health.compactionRestart')}`)
        } else if (res.ok === true) {
          setSpanNote(translate(t, 'health.compactionRepairNone'))
        } else {
          setSpanNote(translate(t, 'health.compactionRepairFail', { error: res.outcome?.error ?? res.error ?? '未知原因' }))
        }
      })
      .catch((err: unknown) => setError(String(err instanceof Error ? err.message : err)))
      .finally(() => setSpanRepairing(false))
  }

  // 批量区间改写：对当前体检列表里 compaction-span 门为 fail 的会话逐条调用宿主
  // 批处理（每条都走同一套备份→改写→复验→失败回滚）。单条失败不影响其余会话，
  // 结果按「修复了几个会话 / 失败几个」回报，并把转好的行从列表摘掉。
  const runSpanBatchRepair = (sessionIds: string[]): void => {
    setSpanBatchRepairing(true)
    setError(null)
    setSpanBatchNote(null)
    setDetail(null)
    setDischarge(null)
    void callHostAny<CompactionBatchRepairResponse>(
      'session-health-compaction-repair-batch',
      { sessionIds },
      600_000,
    )
      .then((res) => {
        for (const item of res.items ?? []) {
          if (item.after !== undefined) reconcileRow(item.after)
        }
        const items = res.items ?? []
        if (items.length === 0 && res.error !== undefined) {
          setError(res.error)
          return
        }
        const repaired = res.repaired ?? 0
        const records = res.repairedRecords ?? 0
        const failed = res.failed ?? 0
        if (res.ok === true) {
          setSpanBatchNote(`${translate(t, 'health.compactionBatchRepaired', { n: repaired, m: records })} ${translate(t, 'health.compactionRestart')}`)
        } else {
          setSpanBatchNote(`${translate(t, 'health.compactionBatchPartial', { n: repaired, m: records, failed })} ${translate(t, 'health.compactionRestart')}`)
        }
      })
      .catch((err: unknown) => setError(String(err instanceof Error ? err.message : err)))
      .finally(() => setSpanBatchRepairing(false))
  }

  const report = detail?.report ?? discharge?.after
  const lines: (ReactElement | null)[] = []

  lines.push(createElement('div', { key: 'phase1', className: 'dms_phaseRow' }, [
    createElement('span', { key: 'l', className: 'dms_phase' }, translate(t, 'health.phase.checkup')),
    createElement('button', {
      key: 'scan',
      type: 'button',
      className: 'dms_actBtn',
      disabled: scanning,
      onClick: runScan,
    }, scanning ? translate(t, 'health.scanning') : translate(t, 'health.scan')),
  ]))

  // 分批扫描进度：进度条 + `已访问/总数 · 已用 Xs`。
  // total 尚未拿到（首批未返回）时走不确定态动画——仍能证明程序在跑，
  // 这正是「不知道是否正常运行」要解决的问题。
  if (scanning && progress !== null) {
    const total = progress.total
    const pct = total > 0 ? Math.min(100, Math.round((progress.done / total) * 100)) : 0
    lines.push(createElement('div', { key: 'progress', className: 'dms_progressRow' }, [
      createElement('div', { key: 'track', className: 'dms_progressTrack' },
        createElement('div', {
          key: 'fill',
          className: total > 0 ? 'dms_progressFill' : 'dms_progressFill dms_progressIndeterminate',
          ...(total > 0 ? { style: { width: `${pct}%` } } : {}),
        })),
      createElement('span', { key: 'read', className: 'dms_meta' },
        translate(t, 'health.progress', {
          done: progress.done,
          total: total > 0 ? total : '?',
          sec: (elapsedMs / 1000).toFixed(1),
        })),
    ]))
  }

  // 缓存提示：必须显式写出生成时间——旧结果绝不能冒充刚扫的。
  // 语料总数对不上时顺带提示刷新（枚举语料很便宜，所以这条判断不构成新的失效策略）。
  if (cacheInfo !== null && !scanning && detail === null && discharge === null) {
    const ago = relativeAgo(cacheInfo.generatedAt, Date.now())
    lines.push(createElement('div', { key: 'cache', className: 'dms_cacheRow' }, [
      createElement('span', { key: 'h', className: 'dms_meta' },
        translate(t, 'health.cache.hint', { ago: translate(t, ago.key, { n: ago.n }) })),
      cacheInfo.currentTotal !== cacheInfo.total && createElement('span', { key: 'chg', className: 'dms_why' },
        translate(t, 'health.cache.corpusChanged', { was: cacheInfo.total, now: cacheInfo.currentTotal })),
      createElement('button', {
        key: 'r',
        type: 'button',
        className: 'dms_actBtn',
        onClick: runScan,
      }, translate(t, 'health.cache.refresh')),
    ]))
  }

  if (error !== null) lines.push(createElement('div', { key: 'err', className: 'dms_error' }, error))
  if (detail !== null || discharge !== null) {
    lines.push(createElement('div', { key: 'back', className: 'dms_btnRow' }, [
      createElement('button', {
        key: 'b',
        type: 'button',
        className: 'dms_actBtn',
        onClick: () => { setDetail(null); setDischarge(null) },
      }, translate(t, 'health.back')),
    ]))
  }

  if (report !== undefined) {
    lines.push(createElement('div', { key: 'gates', className: 'dms_gateList' }, report.gates.map(gate =>
      createElement('div', { key: gate.id, className: `dms_gate dms_gate_${gate.level}` }, [
        createElement('span', { key: 'n', className: 'dms_gateName' }, translate(t, GATE_LABEL[gate.id])),
        createElement('span', { key: 'lv', className: `dms_levelPill dms_level_${gate.level}` }, translate(t, LEVEL_LABEL[gate.level])),
        createElement('span', { key: 'ev', className: 'dms_gateEvidence' }, gate.evidence),
        gate.attribution !== undefined && createElement('span', { key: 'at', className: 'dms_meta' },
          `${translate(t, 'health.attribution')}: ${gate.attribution.package ?? 'unknown'}${gate.attribution.projection !== undefined ? ` · ${gate.attribution.projection}` : ''}${gate.attribution.field !== undefined ? ` · ${translate(t, 'health.field')} ${gate.attribution.field}` : ''}`),
      ]),
    )))
  } else if (findings !== null) {
    if (findings.length === 0) {
      lines.push(createElement('div', { key: 'clean', className: 'dms_empty' }, translate(t, 'health.empty')))
    } else {
      // 批量修复入口：只挑 compaction-span 门为 fail（v4 且宿主会拒收）的会话；
      // warn 是 v3 线、由宿主迁移负责，不在这里批量改写。
      const spanTargets = findings
        .filter(item => item.gates.some(gate => gate.id === 'compaction-span' && gate.level === 'fail'))
        .map(item => item.sessionId)
      if (spanTargets.length > 0) {
        lines.push(createElement('div', { key: 'spanBatch', className: 'dms_phaseRow' }, [
          createElement('button', {
            key: 'b',
            type: 'button',
            className: 'dms_actBtn',
            disabled: spanBatchRepairing,
            onClick: () => { runSpanBatchRepair(spanTargets) },
          }, [
            spanBatchRepairing ? createElement('span', { key: 'sp', className: 'dms_spinner', 'aria-hidden': 'true' }) : null,
            createElement('span', { key: 'tx' }, spanBatchRepairing
              ? translate(t, 'health.compactionBatchRepairing')
              : translate(t, 'health.compactionBatchRepair', { n: spanTargets.length })),
          ]),
        ]))
      }
      lines.push(createElement('ul', { key: 'list', className: 'dms_list', role: 'list' }, findings.map((item) => {
        // 行内列出「哪一门·什么档位」。只有总判徽标时，30 行「注意」彼此不可区分，
        // 用户必须逐条点开才发现原因（实测体验问题）；门摘要让信号可扫读。
        // `skipped` 一并列出：它是「未检查」而非异常，不应与 warn 混为一谈。
        const reasons = item.gates
          .filter(gate => gate.level !== 'ok')
          .map(gate => `${translate(t, GATE_LABEL[gate.id])}·${translate(t, LEVEL_LABEL[gate.level])}`)
          .join(' · ')
        return createElement('li', { key: item.sessionId, className: 'dms_row' }, [
          createElement('span', { key: 'lv', className: `dms_levelPill dms_level_${item.level}` }, translate(t, LEVEL_LABEL[item.level])),
          // 优先级徽标：这些会话的当前代是从迁移暂存（TMP）发布出来的，即本插件
          // 此前读错产物或完全发现不了的那批。列表按优先级排，再标一次让排序可解释。
          item.priority === 'high' && createElement('span', { key: 'p', className: 'dms_meta' }, translate(t, 'health.priority.high')),
          createElement('span', { key: 'id', className: 'dms_meta dms_uuid' }, item.sessionId),
          reasons !== '' && createElement('span', { key: 'why', className: 'dms_why' }, reasons),
          createElement('button', {
            key: 'd',
            type: 'button',
            className: 'dms_actBtn',
            onClick: () => { openDetail(item.sessionId) },
          }, translate(t, 'health.detail')),
        ])
      })))
    }
  }

  // 批量修复结果提示：整批修完所有行会从 findings 摘掉（列表变空），提示不能跟着消失。
  if (detail === null && spanBatchNote !== null) {
    lines.push(createElement('div', { key: 'spanBatchNote', className: 'dms_status' }, spanBatchNote))
  }

  if (report !== undefined) {
    lines.push(createElement('div', { key: 'phase2', className: 'dms_phaseRow' }, [
      createElement('span', { key: 'l', className: 'dms_phase' }, translate(t, 'health.phase.prescribe')),
      createElement('button', {
        key: 'repair',
        type: 'button',
        className: 'dms_actBtn',
        disabled: repairing || report.level === 'ok',
        onClick: () => { runRepair(report.sessionId) },
      }, [
        // 处置只涉及单会话（2 次报告 + 1 次文件操作），耗时不足以支撑进度条；
        // 但必须有**可动的**忙碌反馈，否则点击后界面静止，用户不知道是否在跑。
        repairing ? createElement('span', { key: 'sp', className: 'dms_spinner', 'aria-hidden': 'true' }) : null,
        createElement('span', { key: 'tx' }, repairing ? translate(t, 'health.repairing') : translate(t, 'health.repair')),
      ]),
    ]))
    // 署名转换按钮：只在 source-kind 门报 warn（v4 日志里观测到旧署名行）时出现，
    // 不随常规处置出现——v3 及更早版本线的旧行由宿主迁移负责，不该一键误触。
    if (report.gates.some(gate => gate.id === 'source-kind' && gate.level === 'warn')) {
      lines.push(createElement('div', { key: 'migrate', className: 'dms_phaseRow' }, [
        createElement('button', {
          key: 'm',
          type: 'button',
          className: 'dms_actBtn',
          disabled: migrating,
          onClick: () => { runSourceMigrate(report.sessionId) },
        }, [
          migrating ? createElement('span', { key: 'sp', className: 'dms_spinner', 'aria-hidden': 'true' }) : null,
          createElement('span', { key: 'tx' }, migrating
            ? translate(t, 'health.sourceMigrating')
            : translate(t, 'health.sourceMigrate')),
        ]),
        migrateNote !== null && createElement('span', { key: 'note', className: 'dms_status' }, migrateNote),
      ]))
    }
    // compaction 区间改写按钮：只在 compaction-span 门报 fail/warn 时出现。
    // 这是第二处「会改会话日志」的显式入口——先备份、只动两个区间字段、改后复验，
    // 所以按钮文案写明「修复区间」而不是笼统的「修复」。
    if (report.gates.some(gate => gate.id === 'compaction-span' && (gate.level === 'fail' || gate.level === 'warn'))) {
      lines.push(createElement('div', { key: 'spanRepair', className: 'dms_phaseRow' }, [
        createElement('button', {
          key: 's',
          type: 'button',
          className: 'dms_actBtn',
          disabled: spanRepairing,
          onClick: () => { runSpanRepair(report.sessionId) },
        }, [
          spanRepairing ? createElement('span', { key: 'sp', className: 'dms_spinner', 'aria-hidden': 'true' }) : null,
          createElement('span', { key: 'tx' }, spanRepairing
            ? translate(t, 'health.compactionRepairing')
            : translate(t, 'health.compactionRepair')),
        ]),
        spanNote !== null && createElement('span', { key: 'note', className: 'dms_status' }, spanNote),
        // 检测到区间错位时宿主无法加载该会话；提示用户处置并告知修复后需重启。
        createElement('span', { key: 'hint', className: 'dms_status' }, translate(t, 'health.compactionRestart')),
      ]))
    }
    const prescriptions = detail?.prescriptions ?? discharge?.prescriptions ?? []
    if (prescriptions.length > 0) {
      lines.push(createElement('div', { key: 'cmds', className: 'dms_cmdBlock' }, [
        createElement('div', { key: 'h', className: 'dms_meta' }, translate(t, 'health.commands')),
        ...prescriptions.map((line, index) => createElement('div', { key: `c${index}`, className: 'dms_cmdLine' }, [
          createElement('code', { key: 'code', className: 'dms_cmd' }, line),
          createElement('button', {
            key: 'cp',
            type: 'button',
            className: 'dms_actBtn',
            onClick: () => { copy(line) },
          }, copied === line ? translate(t, 'health.copied') : translate(t, 'health.copy')),
        ])),
      ]))
    }
  }

  if (discharge !== null) {
    lines.push(createElement('div', { key: 'phase3', className: 'dms_phaseRow' }, [
      createElement('span', { key: 'l', className: 'dms_phase' }, translate(t, 'health.phase.discharge')),
      createElement('span', { key: 'b', className: `dms_levelPill dms_level_${discharge.before?.level ?? 'warn'}` },
        `${translate(t, 'health.before')}: ${translate(t, LEVEL_LABEL[discharge.before?.level ?? 'warn'])}`),
      createElement('span', { key: 'a', className: `dms_levelPill dms_level_${discharge.after?.level ?? 'warn'}` },
        `${translate(t, 'health.after')}: ${translate(t, LEVEL_LABEL[discharge.after?.level ?? 'warn'])}`),
    ]))
    // 定性结论优先于机械的 before/after：处置只隔离投影缓存，
    // 异常若来自会话日志（如 open step），两个档位都会是「异常」，
    // 只摆档位会让人以为处置失败。explanation 直接说清是什么情况。
    if (discharge.explanation !== undefined && discharge.explanation !== '') {
      lines.push(createElement('div', {
        key: 'verdict',
        className: `dms_verdict dms_verdict_${discharge.verdict ?? 'failed'}`,
      }, discharge.explanation))
    }
    if (discharge.repair?.ok === true) {
      lines.push(createElement('div', { key: 'repairNote', className: 'dms_status' },
        `${translate(t, 'health.quarantined')} → ${discharge.repair.to ?? ''}`))
    } else if (discharge.repair?.error !== undefined) {
      lines.push(createElement('div', { key: 'repairErr', className: 'dms_status' }, discharge.repair.error))
    }
  }

  return createElement('div', { className: 'dms_tabBody' }, lines)
}

/** 供单测断言：面板依赖的方法名（必须全部以 session- 开头）。 */
export const HEALTH_METHOD_NAMES = [
  'session-health-scan',
  'session-health-session',
  'session-health-repair',
  'session-health-compaction-repair',
  'session-health-compaction-repair-batch',
] as const
