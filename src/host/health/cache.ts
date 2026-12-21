/**
 * 体检任务与结果的进程内状态（**不落盘**）。
 *
 * 为什么放在宿主：扫描必须独立于面板存活。客户端只负责「发起 / 读快照」，
 * 真正的分批扫描由宿主定时器驱动——切到别的页面、关掉面板、刷新渲染器都不会
 * 打断正在跑的一轮体检；重新打开面板只是再读一次同一份快照。
 *
 * 为什么不落盘：会话日志与语料一直在变，落盘就必须配失效策略，而判断失效的代价
 * （枚举语料、比对各日志的 mtime/size）已经接近重扫本身。本切片取 YAGNI，
 * DSH 重启即失效——面板会显示生成时间，不会把旧结果冒充成刚扫的。
 *
 * 状态机（同一时刻只有一种）：
 *   idle    —— 还没扫过，也没有在跑的
 *   running —— 有 `pending`，宿主正在一批批推进
 *   done    —— 有 `ready`，`findings` 是一整轮完整结果，重启前一直有效
 *   failed  —— 本轮扫描失败（`error` 如实给出原因），不拿半份结果冒充完成
 *
 * 语义约定：只承载「只列问题」的视图（`onlyProblems: true`，面板即如此）。
 */
import type { SessionHealthReport } from './gates.ts'

export type HealthScanStatus = 'idle' | 'running' | 'done' | 'failed'

/** 一份已成型的结果。 */
export interface HealthCacheEntry {
  /** 非 ok 的会话报告（与 `onlyProblems: true` 的扫描结果同构）。 */
  findings: SessionHealthReport[]
  /** 生成这份结果时的语料总数（用于「语料已变化」判断）。 */
  total: number
  /** 生成时刻（epoch ms）。面板据此显示「N 分钟前」。 */
  generatedAt: number
}

/** 对外可读的扫描状态快照（不含 findings 本体）。 */
export interface HealthScanState {
  status: HealthScanStatus
  /** 已访问会话数（running 时是进度步长，done 时等于已走完的语料数）。 */
  done: number
  /** 本轮语料总数（running 时为开始扫描时的分母）。 */
  total: number
  startedAt?: number
  finishedAt?: number
  error?: string
}

/** 正在累积的分批扫描。 */
interface PendingScan {
  total: number
  done: number
  findings: SessionHealthReport[]
  startedAt: number
}

/** 失败的一轮（只保留原因与时刻，不保留半份结果）。 */
interface FailedScan {
  startedAt: number
  finishedAt: number
  error: string
}

/** 进程内体检状态：分批扫描过程中累积，走完一遍语料才成型。 */
export class HealthCache {
  private ready: HealthCacheEntry | undefined
  private pending: PendingScan | undefined
  private failed: FailedScan | undefined

  /** 读当前成型的结果（未成型则 undefined）。 */
  read(): HealthCacheEntry | undefined {
    return this.ready
  }

  /** 当前状态快照。 */
  status(): HealthScanState {
    if (this.pending !== undefined) {
      return {
        status: 'running',
        done: this.pending.done,
        total: this.pending.total,
        startedAt: this.pending.startedAt,
      }
    }
    if (this.ready !== undefined) {
      return {
        status: 'done',
        done: this.ready.total,
        total: this.ready.total,
        startedAt: this.ready.generatedAt,
        finishedAt: this.ready.generatedAt,
      }
    }
    if (this.failed !== undefined) {
      return {
        status: 'failed',
        done: 0,
        total: 0,
        startedAt: this.failed.startedAt,
        finishedAt: this.failed.finishedAt,
        error: this.failed.error,
      }
    }
    return { status: 'idle', done: 0, total: 0 }
  }

  /** 是否有一轮扫描正在后台推进。 */
  isRunning(): boolean {
    return this.pending !== undefined
  }

  /**
   * 开始新一轮扫描（替换旧结果；旧结果不会与新一轮的进度混在一起展示）。
   * @param total - 本轮语料总数。
   * @param now - 时间源（测试可控）。
   */
  begin(total: number, now: () => number = Date.now): void {
    this.ready = undefined
    this.failed = undefined
    this.pending = { total: Math.max(0, Math.floor(total)), done: 0, findings: [], startedAt: now() }
  }

  /**
   * 追加一批扫描结果。
   *
   * 只有累积的已访问数走满语料总数才成型；中途失败由 {@link fail} 显式标出，
   * 不会留下半份结果冒充完整结果。
   * @param findings - 本批的非 ok 报告。
   * @param scanned - 本批**已访问**的会话数（不是命中数）。
   * @param now - 时间源（测试可控）。
   * @returns 本批追加后是否刚好成型。
   */
  append(findings: SessionHealthReport[], scanned: number, now: () => number = Date.now): boolean {
    const pending = this.pending
    if (pending === undefined) return false
    // 同一会话只留一条：扫描途中被单会话体检 patch 进来的行，等扫描走到它时
    // 用新报告覆盖，不能重复追加。
    for (const report of findings) {
      const index = pending.findings.findIndex(entry => entry.sessionId === report.sessionId)
      if (index >= 0) pending.findings[index] = report
      else pending.findings.push(report)
    }
    pending.done += Math.max(0, Math.floor(scanned))
    if (pending.done < pending.total) return false
    this.ready = { findings: pending.findings, total: pending.total, generatedAt: now() }
    this.pending = undefined
    return true
  }

  /** 提前收尾（语料在扫描途中变少时）：把已累积的结果作为完整一轮固化。 */
  finish(now: () => number = Date.now): boolean {
    const pending = this.pending
    if (pending === undefined) return false
    this.ready = { findings: pending.findings, total: pending.total, generatedAt: now() }
    this.pending = undefined
    return true
  }

  /** 本轮扫描失败：如实记录原因，不保留半份结果。 */
  fail(message: string, now: () => number = Date.now): void {
    const startedAt = this.pending?.startedAt ?? now()
    this.pending = undefined
    this.ready = undefined
    this.failed = { startedAt, finishedAt: now(), error: message }
  }

  /**
   * 单条就地回写（单会话体检 / 可逆处置后调用）。
   *
   * 成型的结果与正在累积的一轮都同步：前者保证「退回列表立刻看到新档位」，
   * 后者保证「扫描途中处置过的行不会在收尾时被旧报告覆盖」。
   * @param report - 重算出的单会话报告。
   * @returns 是否真的改动了状态（既无结果也无进行中的扫描时为 false）。
   */
  patch(report: SessionHealthReport): boolean {
    let changed = false
    const lists: SessionHealthReport[][] = []
    if (this.ready !== undefined) lists.push(this.ready.findings)
    if (this.pending !== undefined) lists.push(this.pending.findings)
    for (const findings of lists) {
      const index = findings.findIndex(entry => entry.sessionId === report.sessionId)
      // 视图只列非 ok：转好的行移出，新坏的（或原本未在列的）行加入。
      if (report.level === 'ok') {
        if (index >= 0) {
          findings.splice(index, 1)
          changed = true
        }
        continue
      }
      if (index >= 0) findings[index] = report
      else findings.push(report)
      changed = true
    }
    return changed
  }

  /** 丢弃结果与未完成的扫描（测试 / 关闭体检子域时用）。 */
  clear(): void {
    this.ready = undefined
    this.pending = undefined
    this.failed = undefined
  }
}
