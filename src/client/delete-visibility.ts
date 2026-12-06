/**
 * 删除入口可见性——纯函数（无副作用，新老两臂共用）。
 *
 * F3 双开关语义（本模块存在的全部理由）：删除这条动作同时受两个独立开关管，
 * 席位臂过去只判其中一个，于是出现「行照常渲染、点下去却返回子域已关闭」的
 * 真实 bug。两个开关分别来自 `session-health-status.switches`：
 *  - `directDelete`（HEALTH 面，缺省关）：决定「删除行是否出现」；
 *  - `historyFiles`（HISTORY 面，缺省开）：决定 `session-history-purge` 能否执行
 *    （host `methodEnabled`：HISTORY_METHODS → `historyFiles !== false`）。
 * 判定口径 = **两个都放行才出现**：`directDelete === true` 且 `historyFiles !== false`。
 * 未知 / 缺席 / false 一律隐藏——破坏性入口「默认不出现」是安全方向。
 */

/** 两开关的输入面（与 host `switches` 对齐，字段可缺席）。 */
export interface DeleteSwitches {
  /** 直接删除总开关（HEALTH 面）：仅显式 true 放行。 */
  directDelete: boolean
  /** 历史文件子域开关（HISTORY 面）：仅显式 false 关闭，缺省视为开。 */
  historyFiles: boolean
}

/**
 * 删除入口是否应当出现（新老两臂统一判据）。
 * @param sw - directDelete / historyFiles 两开关。
 * @returns `directDelete === true && historyFiles !== false`。
 */
export function deleteEntryVisible(sw: DeleteSwitches): boolean {
  return sw.directDelete === true && sw.historyFiles !== false
}
