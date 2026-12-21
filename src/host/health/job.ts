/**
 * 宿主侧后台体检任务。
 *
 * 扫描由宿主自己的后台推进，不依赖任何客户端请求：面板切到别的页面、
 * 被关闭、渲染器重载都不会打断一轮体检；重新打开面板读到的是同一份进程内状态。
 * 完成后的结果留在 `HealthCache` 里，直到宿主重启或下一次「开始体检」把它替换。
 *
 * 协议：`start` 发起（已在跑则复用当前这一轮，不重复开跑）；不带 `start` 只读快照。
 * 快照状态：idle / running（带进度）/ done（带完整 findings）/ failed（带 error）。
 *
 * 性能红线（2.1.75）：体检与「会话管理」列表共用宿主事件循环，扫描不能把它堵死。
 *  实测 922 份语料：单会话解码中位 ~96ms、最大 676ms，99% 的成本在 zstd 解码。
 *  - 语料只在开扫时枚举一次（旧实现每批都重新全量 discover，实测每 tick 白烧 111ms）。
 *  - 从打包产物运行时，静态门（解码 + generation/log-integrity/compaction-span/
 *    cold-read/source-kind）放进 worker_threads；宿主主线程只做廉价的宿主态补齐
 *    （projection-cache / lossless-json 两门）与进度回写——主线程不再被任何一份
 *    大会话的 zstd 解码卡住。整轮扫描由 worker 连续推进，不受主线程阻塞影响。
 *  - 源码直跑（vitest / tsx，没有可加载的 lib 入口）时退回主线程时间预算分片：
 *    每片跑到 8ms 为止、至少 1 个会话，到点 setImmediate 让出。
 *  - 快照读取是纯内存读；语料总数额外用短 TTL 记忆，轮询不会触发目录遍历。
 */
import { Worker } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import type { HealthCache } from './cache.ts'
import {
  collectSessionStatic,
  completeSessionReport,
  type GateContext,
  type SessionHealthReport,
  type SessionStaticPart,
} from './gates.ts'
import { countCorpus, discoverSessions, type DiscoveredSession } from './scan.ts'

/** 主线程退回路径下一个 tick 的时间预算（毫秒）：到点即让出；单份超预算只跑那一份。 */
export const HEALTH_SCAN_SLICE_MS = 8

/** worker 入口（eval 字符串）：把静态门跑在独立线程，逐条回传精简结果。 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const { pathToFileURL } = require('node:url');
(async () => {
  try {
    const lib = await import(pathToFileURL(workerData.libPath).href);
    const sessions = workerData.sessions;
    for (let i = 0; i < sessions.length; i += 1) {
      const s = sessions[i];
      const part = lib.collectSessionStatic({
        sessionId: s.sessionId,
        ...(s.logPath === undefined ? {} : { logPath: s.logPath }),
        generations: s.generations,
      });
      parentPort.postMessage({ type: 'item', part });
      if ((i & 3) === 3) await new Promise((resolve) => setImmediate(resolve));
    }
    parentPort.postMessage({ type: 'done' });
  } catch (err) {
    parentPort.postMessage({ type: 'error', message: err && err.message ? err.message : String(err) });
  }
})();
`

/** 一轮体检的活动状态。 */
interface ActiveScan {
  queue: readonly DiscoveredSession[]
  /** 主线程退回路径：下一个待处理的会话下标。 */
  next: number
  budgetMs: number
  /** worker 路径：正在跑静态门的后台线程（退回路径为 undefined）。 */
  worker?: Worker
  /** worker 路径：已回传的会话数（进度步长）。 */
  received: number
}

/** 每个 cache 对应一轮活动扫描（cache 被 clear/fail 后由回调自清）。 */
const activeScans = new WeakMap<HealthCache, ActiveScan>()

/** 开始扫描时可调参数（测试用：budgetMs=0 强制「一会话一让出」；worker=false 强制退回路径）。 */
export interface HealthScanOptions {
  budgetMs?: number
  worker?: boolean
}

/** 一次扫描的一批（与 scanSessions 的入参同形）。 */
type ScanBatchOptions = Parameters<typeof import('./scan.ts').scanSessions>[0]

/** 后台任务所需的宿主面（`apply()` 的 runtime 直接满足）。 */
export interface HealthScanHost {
  dshHome?: string
  attribute?: ScanBatchOptions['attribute']
  projectionStateFor?: ScanBatchOptions['projectionStateFor']
  cache?: HealthCache
  log?: (message: string) => void
  /** 测试缝：枚举语料（缺省 discoverSessions）。 */
  discover?: (dshHome?: string) => DiscoveredSession[]
  /** 测试缝：语料计数（缺省 countCorpus）。 */
  countCorpus?: (dshHome?: string) => number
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

/** 语料总数记忆 TTL：轮询快照不触发目录遍历，5s 内的变化不重复计数。 */
const CORPUS_TTL_MS = 5_000
const corpusMemo = new Map<string, { at: number; value: number }>()

function memoCorpusCount(host: HealthScanHost): number {
  const key = host.dshHome ?? ''
  const hit = corpusMemo.get(key)
  const now = Date.now()
  if (hit !== undefined && now - hit.at < CORPUS_TTL_MS && now >= hit.at) return hit.value
  const value = (host.countCorpus ?? countCorpus)(host.dshHome)
  corpusMemo.set(key, { at: now, value })
  return value
}

/** 读当前进程内的体检状态快照（纯读，不触发扫描；running 快照不碰磁盘）。 */
export function healthScanSnapshot(host: HealthScanHost): HealthScanSnapshot {
  const cache = host.cache
  if (cache === undefined) {
    // 没启用缓存的装配（极简单测）如实回 idle，不假装扫过。
    return { ...EMPTY, total: memoCorpusCount(host) }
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
      currentTotal: memoCorpusCount(host),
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
  return { ...EMPTY, total: memoCorpusCount(host) }
}

/**
 * 发起一轮后台体检；已有一轮在跑则复用（幂等），不重开、不清进度。
 * 立即返回当前快照，扫描在宿主后台继续推进。
 */
export function startHealthScan(host: HealthScanHost, options: HealthScanOptions = {}): HealthScanSnapshot {
  const cache = host.cache
  if (cache === undefined) {
    return { ok: false, status: 'idle', scanned: 0, total: 0, offset: 0, findings: [], error: '体检缓存未启用' }
  }
  if (!cache.isRunning()) {
    // 语料在这里只枚举一次：队列在整轮扫描里固定，进度分母与待处理集合严格同源。
    const queue = (host.discover ?? discoverSessions)(host.dshHome)
    cache.begin(queue.length)
    const requested = options.budgetMs
    const budgetMs = typeof requested === 'number' && Number.isFinite(requested) && requested >= 0
      ? requested
      : HEALTH_SCAN_SLICE_MS
    const scan: ActiveScan = { queue, next: 0, budgetMs, received: 0 }
    activeScans.set(cache, scan)
    corpusMemo.delete(host.dshHome ?? '')
    if (queue.length > 0 && options.worker !== false) {
      if (startWorker(host, cache, scan)) return healthScanSnapshot(host)
    }
    scheduleTick(host)
  }
  return healthScanSnapshot(host)
}

/** 只有从打包后的 ESM 入口（lib/index.js）运行时才启用 worker；源码直跑走退回路径。 */
function workerLibPath(): string | undefined {
  if (typeof Worker !== 'function') return undefined
  try {
    const url = new URL(import.meta.url)
    if (url.protocol !== 'file:' || !url.pathname.endsWith('.js')) return undefined
    return fileURLToPath(url)
  } catch {
    return undefined
  }
}

/** 起 worker 跑静态门；失败返回 false（调用方退回主线程分片）。 */
function startWorker(host: HealthScanHost, cache: HealthCache, scan: ActiveScan): boolean {
  const libPath = workerLibPath()
  if (libPath === undefined) return false
  let worker: Worker
  try {
    worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { libPath, sessions: scan.queue },
    })
  } catch (err) {
    host.log?.(`health scan worker unavailable, falling back in-process: ${err instanceof Error ? err.message : String(err)}`)
    return false
  }
  scan.worker = worker
  // 不让后台线程拖住宿主进程退出（宿主要停的时候不需要等体检跑完）。
  ;(worker as unknown as { unref?: () => void }).unref?.()
  const isCurrent = (): boolean => activeScans.get(cache) === scan && cache.isRunning()
  worker.on('message', (message: unknown) => {
    if (!isCurrent()) return
    const msg = message as { type?: string; part?: SessionStaticPart; message?: string }
    if (msg.type === 'item' && msg.part !== undefined) {
      const part = msg.part
      scan.received += 1
      try {
        // 宿主态补齐：两门很便宜（读一个投影缓存 JSON + 判热态投影），留在主线程。
        const projectionState = host.projectionStateFor?.(part.sessionId)
        const report = completeSessionReport(part, {
          ...(host.dshHome === undefined ? {} : { dshHome: host.dshHome }),
          ...(projectionState === undefined ? {} : { projectionState }),
          ...(host.attribute === undefined ? {} : { attribute: host.attribute }),
        })
        cache.append(report.level === 'ok' ? [] : [report], 1)
        if (!cache.isRunning()) finishScan(cache, scan)
      } catch (err) {
        failScan(host, cache, scan, err instanceof Error ? err.message : String(err))
      }
      return
    }
    if (msg.type === 'error') {
      failScan(host, cache, scan, msg.message ?? '体检后台线程失败')
      return
    }
    if (msg.type === 'done') {
      if (cache.isRunning()) {
        failScan(host, cache, scan, `体检结果不完整（${scan.received}/${scan.queue.length}）`)
      } else {
        finishScan(cache, scan)
      }
    }
  })
  worker.on('error', (err) => { failScan(host, cache, scan, err instanceof Error ? err.message : String(err)) })
  worker.on('exit', (code) => {
    if (activeScans.get(cache) === scan && cache.isRunning()) {
      failScan(host, cache, scan, `体检后台线程意外退出（exit ${code}）`)
    }
  })
  return true
}

/** 收尾：清活动状态、按优先级排结果、结束 worker。 */
function finishScan(cache: HealthCache, scan: ActiveScan): void {
  if (activeScans.get(cache) === scan) activeScans.delete(cache)
  sortReadyFindings(cache)
  void scan.worker?.terminate().catch(() => {})
  scan.worker = undefined
}

function failScan(host: HealthScanHost, cache: HealthCache, scan: ActiveScan, message: string): void {
  if (activeScans.get(cache) !== scan) return
  activeScans.delete(cache)
  cache.fail(message)
  void scan.worker?.terminate().catch(() => {})
  scan.worker = undefined
  host.log?.(`health scan failed: ${message}`)
}

function scheduleTick(host: HealthScanHost): void {
  // setImmediate 排在 poll 阶段之后：只要这一 tick 让出了，未完成的 HTTP 请求与
  // 定时器先被服务，再轮到下一片扫描。
  const immediate = setImmediate(() => { runTick(host) })
  ;(immediate as unknown as { unref?: () => void }).unref?.()
}

/** 让已完成的一轮结果按处置优先级排：high 在前，其余保持发现顺序。 */
function sortReadyFindings(cache: HealthCache): void {
  const ready = cache.read()
  if (ready === undefined) return
  ready.findings.sort((left, right) => (
    left.priority === right.priority ? 0 : left.priority === 'high' ? -1 : 1
  ))
}

/** 主线程退回路径：推进一片到预算为止（至少 1 个会话），然后让出事件循环。 */
function runTick(host: HealthScanHost): void {
  const cache = host.cache
  if (cache === undefined) return
  const scan = activeScans.get(cache)
  if (scan === undefined || !cache.isRunning()) {
    if (scan !== undefined) activeScans.delete(cache)
    return
  }
  if (scan.queue.length === 0) {
    activeScans.delete(cache)
    const message = '未发现任何会话日志（检查 DSH home 与 sessions 目录）'
    cache.fail(message)
    host.log?.(`health scan failed: ${message}`)
    return
  }
  const startedAt = Date.now()
  const findings: SessionHealthReport[] = []
  let visited = 0
  try {
    while (scan.next < scan.queue.length) {
      const session = scan.queue[scan.next]!
      const projectionState = host.projectionStateFor?.(session.sessionId)
      const context: GateContext = {
        sessionId: session.sessionId,
        ...(host.dshHome === undefined ? {} : { dshHome: host.dshHome }),
        ...(session.logPath === undefined ? {} : { logPath: session.logPath }),
        generations: session.generations,
        ...(projectionState === undefined ? {} : { projectionState }),
        ...(host.attribute === undefined ? {} : { attribute: host.attribute }),
      }
      // 静态部分走同一套 collect/complete，和 worker 路径结果同构。
      const part = collectSessionStatic(context)
      const report = completeSessionReport(part, context)
      scan.next += 1
      visited += 1
      if (report.level !== 'ok') findings.push(report)
      // 预算到点就让出。至少跑 1 个会话：单份超大会话的阻塞上限 = 这一份的耗时。
      if (Date.now() - startedAt >= scan.budgetMs) break
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    activeScans.delete(cache)
    cache.fail(message)
    host.log?.(`health scan failed: ${message}`)
    return
  }
  cache.append(findings, visited)
  if (!cache.isRunning()) {
    activeScans.delete(cache)
    sortReadyFindings(cache)
    return
  }
  if (scan.next >= scan.queue.length) {
    // 防御：队列已走完但累计没走满分母——如实收尾，绝不死循环。
    cache.finish()
    activeScans.delete(cache)
    sortReadyFindings(cache)
    host.log?.(`health scan finished early at ${scan.next}/${scan.queue.length}`)
    return
  }
  scheduleTick(host)
}
