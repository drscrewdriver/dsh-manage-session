/**
 * 宿主侧后台体检任务。
 *
 * 扫描由宿主自己的定时器一批批推进，不依赖任何客户端请求：面板切到别的页面、
 * 被关闭、渲染器重载都不会打断一轮体检；重新打开面板读到的是同一份进程内状态。
 * 完成后的结果留在 `HealthCache` 里，直到宿主重启或下一次「开始体检」把它替换。
 *
 * 协议：`start` 发起（已在跑则复用当前这一轮，不重复开跑）；不带 `start` 只读快照。
 * 快照状态：idle / running（带进度）/ done（带完整 findings）/ failed（带 error）。
 */
import type { HealthCache } from './cache.ts'
import type { SessionHealthReport } from './gates.ts'
import { countCorpus, scanSessions } from './scan.ts'

/** 每个事件循环 tick 处理的会话数：小批次让出事件循环，界面保持可响应。 */
export const HEALTH_SCAN_TICK = 5

/** 一次扫描的一批（与 scanSessions 的入参同形）。 */
type ScanBatchOptions = Parameters<typeof scanSessions>[0]

/** 后台任务所需的宿主面（`apply()` 的 runtime 直接满足）。 */
export interface HealthScanHost {
  dshHome?: string
  attribute?: ScanBatchOptions['attribute']
  projectionStateFor?: ScanBatchOptions['projectionStateFor']
  cache?: HealthCache
  log?: (message: string) => void
}

/** `session-health-scan` 的响应：既是动作结果，也是可反复读取的状态快照。 */
export interface HealthScanSnapshot {
  ok: boolean
  status: 'idle' | 'running' | 'done' | 'failed'
  /** 已访问会话数（进度步长）。 */
  scanned: number
  /** 本轮语料总数（进度分母）。 */
  total: number
  /** 与 scanned 同值：保留给「已处理到哪个 offset」的语义。 */
  offset: number
  /** 仅 done 时非空：完整的问题列表。 */
  findings: SessionHealthReport[]
  /** 仅 done 时为 true：结果来自宿主内存。 */
  cached?: boolean
  generatedAt?: number
  startedAt?: number
  finishedAt?: number
  /** 仅 done 时给出：当前语料总数，与 total 不等即「语料已变化」。 */
  currentTotal?: number
  error?: string
}

const EMPTY: HealthScanSnapshot = { ok: true, status: 'idle', scanned: 0, total: 0, offset: 0, findings: [] }

/** 读当前进程内的体检状态快照（纯读，不触发扫描）。 */
export function healthScanSnapshot(host: HealthScanHost): HealthScanSnapshot {
  const cache = host.cache
  if (cache === undefined) {
    // 没启用缓存的装配（极简单测）如实回 idle，不假装扫过。
    return { ...EMPTY, total: countCorpus(host.dshHome) }
  }
  const state = cache.status()
  if (state.status === 'running') {
    return {
      ok: true,
      status: 'running',
      scanned: state.done,
      total: state.total,
      offset: state.done,
      findings: [],
      ...(state.startedAt === undefined ? {} : { startedAt: state.startedAt }),
    }
  }
  if (state.status === 'done') {
    const ready = cache.read()
    const findings = ready?.findings ?? []
    return {
      ok: true,
      status: 'done',
      scanned: ready?.total ?? state.done,
      total: ready?.total ?? state.total,
      offset: ready?.total ?? state.done,
      findings,
      cached: true,
      ...(ready === undefined ? {} : { generatedAt: ready.generatedAt }),
      ...(state.startedAt === undefined ? {} : { startedAt: state.startedAt }),
      ...(state.finishedAt === undefined ? {} : { finishedAt: state.finishedAt }),
      currentTotal: countCorpus(host.dshHome),
    }
  }
  if (state.status === 'failed') {
    return {
      ok: true,
      status: 'failed',
      scanned: 0,
      total: 0,
      offset: 0,
      findings: [],
      ...(state.error === undefined ? {} : { error: state.error }),
      ...(state.startedAt === undefined ? {} : { startedAt: state.startedAt }),
      ...(state.finishedAt === undefined ? {} : { finishedAt: state.finishedAt }),
    }
  }
  return { ...EMPTY, total: countCorpus(host.dshHome) }
}

/**
 * 发起一轮后台体检；已有一轮在跑则复用（幂等），不重开、不清进度。
 * 立即返回当前快照，扫描在宿主事件循环里继续推进。
 */
export function startHealthScan(host: HealthScanHost): HealthScanSnapshot {
  const cache = host.cache
  if (cache === undefined) {
    return { ok: false, status: 'idle', scanned: 0, total: 0, offset: 0, findings: [], error: '体检缓存未启用' }
  }
  if (!cache.isRunning()) {
    cache.begin(countCorpus(host.dshHome))
    scheduleTick(host)
  }
  return healthScanSnapshot(host)
}

function scheduleTick(host: HealthScanHost): void {
  const timer = setTimeout(() => { runTick(host) }, 0)
  // 不让后台计时器拖住宿主进程退出（宿主要停的时候不需要等体检跑完）。
  ;(timer as unknown as { unref?: () => void }).unref?.()
}

/** 推进一批；正常就在下一 tick 继续，直到走满语料。 */
function runTick(host: HealthScanHost): void {
  const cache = host.cache
  if (cache === undefined || !cache.isRunning()) return
  const state = cache.status()
  let result: ReturnType<typeof scanSessions>
  try {
    result = scanSessions({
      dshHome: host.dshHome,
      limit: HEALTH_SCAN_TICK,
      offset: state.done,
      onlyProblems: true,
      ...(host.attribute === undefined ? {} : { attribute: host.attribute }),
      ...(host.projectionStateFor === undefined ? {} : { projectionStateFor: host.projectionStateFor }),
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    cache.fail(message)
    host.log?.(`health scan failed: ${message}`)
    return
  }
  if (!result.ok) {
    const message = result.error ?? '体检失败'
    cache.fail(message)
    host.log?.(`health scan failed: ${message}`)
    return
  }
  const before = cache.status()
  cache.append(result.findings, result.scanned)
  if (!cache.isRunning()) return
  const after = cache.status()
  if (result.scanned <= 0 || after.done <= before.done) {
    // 语料在扫描途中变少 / offset 已越过末尾：把已扫到的部分如实收尾，绝不死循环。
    cache.finish()
    host.log?.(`health scan finished early: corpus shrank at ${after.done}/${after.total}`)
    return
  }
  scheduleTick(host)
}
