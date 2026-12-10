/**
 * 移动结果 → toast 文案（纯函数，可单测）。
 *
 * 抽出来的原因有两个：
 *  1. 部分失败的文案规则比看起来复杂（live 跳过不是错误、失败多于 1 条要额外报数、
 *     一条都没搬成要另说），埋在 `.then()` 里既难测也难读；
 *  2. `manage.tsx` 需要守住 AGENTS.md 硬规 1 的 1000 行上限。
 */

/** host `session-move-batch` 的一条失败。 */
export interface MoveFailure {
  sessionId: string
  code?: string
  reason?: string
}

/** toast 内容 + 成败色。 */
export interface MoveToast {
  text: string
  ok: boolean
}

/** 文案译器（键名 + 插值 → 字符串）。 */
export type MoveTranslate = (key: string, params?: Record<string, unknown>) => string

/**
 * 由批量移动的返回面组装 toast。
 *
 * 口径：
 *  - 零失败 → 单条用 `move.done`、批量用 `move.done.batch`；
 *  - 有失败 → `move.done.partial`（成功数 + 失败数 + 首个原因）；
 *  - 一条都没搬成 → 前面加 `move.none`（避免「成功 0 个」读起来像操作没生效）；
 *  - 失败里有 `session-live` → 追加 `move.liveSkipped`（那是用户开着会话，不是错误）；
 *  - 失败多于 1 条 → 追加 `move.toast.failedList`（首个原因只代表一条）；
 *  - `pendingRestart` → 追加 `move.restartNeeded`（记账只落到文件，重启后才对得上；
 *    **不改成败色**：移动本身成功了，这是补充说明不是错误）。
 * @param input - 返回面 + 目标工区标题 + 请求条数 + 译器。
 * @returns 文案与成败色（有任意一条搬成即算 ok）。
 */
export function composeMoveToast(input: {
  requested: number
  moved: number
  failures: readonly MoveFailure[]
  targetTitle: string
  /** 兜底记账：true 时追加「需重启 DSH」。缺省/其它值一律不追加。 */
  pendingRestart?: boolean
  t: MoveTranslate
}): MoveToast {
  const { requested, moved, failures, targetTitle, pendingRestart, t } = input
  const restart = pendingRestart === true ? ` ${t('move.restartNeeded')}` : ''
  if (failures.length === 0) {
    const key = requested === 1 ? 'move.done' : 'move.done.batch'
    return { text: t(key, { title: targetTitle, n: moved }) + restart, ok: true }
  }
  const base = t('move.done.partial', {
    moved,
    n: failures.length,
    reason: failures[0]?.reason ?? failures[0]?.code ?? '?',
  })
  const liveSkipped = failures.some(f => f.code === 'session-live')
  const text = (moved === 0 ? `${t('move.none')} ${base}` : base)
    + (liveSkipped ? ` ${t('move.liveSkipped')}` : '')
    + (failures.length > 1 ? ` ${t('move.toast.failedList', { n: failures.length })}` : '')
    + restart
  return { text, ok: moved > 0 }
}
