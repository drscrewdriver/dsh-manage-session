/**
 * 批量收藏（纯函数，便于单测）：串行逐条写、不因中途失败停止，失败明细如实上报。
 */

/** 单条收藏写入函数（由调用方注入，便于单测与复用 host 契约）。 */
export interface FavoriteWriter {
  (sessionId: string, favorite: boolean): Promise<{ ok: boolean; error?: string }>
}

/** 批量收藏结果（诚实上报，不因中途失败停止）。 */
export interface BatchFavoriteOutcome {
  okCount: number
  failed: { sessionId: string; error: string }[]
  allOk: boolean
}

/**
 * 串行逐条写收藏状态；不中途停止，收集全部失败。
 * @param ids - 待处理会话 id（按当前可见选择顺序）。
 * @param favorite - true 收藏 / false 取消收藏。
 * @param write - 单条写入实现（host 命令或测试桩）。
 * @returns 成功数与失败明细；allOk 仅在无失败时为真。
 */
export async function applyBatchFavorite(
  ids: readonly string[],
  favorite: boolean,
  write: FavoriteWriter,
): Promise<BatchFavoriteOutcome> {
  const failed: { sessionId: string; error: string }[] = []
  let okCount = 0
  for (const sessionId of ids) {
    try {
      const res = await write(sessionId, favorite)
      if (res.ok) okCount += 1
      else failed.push({ sessionId, error: res.error ?? 'failed' })
    } catch (error) {
      failed.push({ sessionId, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return { okCount, failed, allOk: failed.length === 0 }
}

/**
 * 组合批量收藏 toast 文案：全成 / 部分失败（含全失败）两档，失败时 ok=false。
 * @param outcome - applyBatchFavorite 的结果。
 * @param favorite - 本次是收藏还是取消收藏，用于选择对应文案键。
 * @param t - 翻译函数（与 manage-locales 的 translate 同形）。
 * @returns 文案与成功标志。
 */
export function composeFavoriteToast(
  outcome: BatchFavoriteOutcome,
  favorite: boolean,
  t: (key: string, params?: Record<string, unknown>) => string,
): { text: string; ok: boolean } {
  if (outcome.allOk) {
    const key = favorite ? 'manage.batch.favoriteDone' : 'manage.batch.unfavoriteDone'
    return { text: t(key, { n: outcome.okCount }), ok: true }
  }
  const key = favorite ? 'manage.batch.favoritePartial' : 'manage.batch.unfavoritePartial'
  return { text: t(key, { n: outcome.okCount, f: outcome.failed.length }), ok: false }
}
