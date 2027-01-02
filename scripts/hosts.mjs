// SPDX-License-Identifier: MIT
/**
 * 宿主版本单源（single source of truth）。
 *
 * 本文件是 peers / engines / dsh.plugin.json / README 兼容句的唯一出处，
 * 由 `sync-hosts.mjs` 消费（默认校验漂移，`--write` 回写）。**禁止**手改
 * package.json 里的 dsh peer 范围或 engines.dsh —— 一律改这里再跑：
 *
 *   node scripts/sync-hosts.mjs --write
 *
 * supportedHosts 语义：**已声明支持**的宿主版本精确枚举（不是 semver 范围）。
 * semver 预发布规则下，范围（如 `>=0.1.7-rc.1`）匹配不了异元组的 rc，且枚举
 * 本身就是"逐版本实测过"的白名单 —— 每加一个 rc，先过 CI matrix（P2-T11）
 * 再入列。alpha/beta 永不入列（0.2.1 只盯 rc，发布后人工加一行）。
 */

/** 已声明支持的 DSH 宿主版本（0.1.0 → 0.2.1 全部 rc；npm 实查，0.1.0-rc.4/5 未发布）。 */
export const supportedHosts = Object.freeze([
  '0.1.0-rc.2', '0.1.0-rc.3', '0.1.0-rc.6', '0.1.0-rc.7', '0.1.0-rc.8',
  '0.1.1-rc.1', '0.1.1-rc.2',
  '0.1.2-rc.1',
  '0.1.5-rc.1', '0.1.5-rc.2', '0.1.5-rc.3',
  '0.1.7-rc.1', '0.1.7-rc.2',
  '0.2.0-rc.1', '0.2.0-rc.2',
  '0.2.1-rc.1', '0.2.1-rc.2', '0.2.1-rc.3', '0.2.1-rc.4', '0.2.1-rc.5',
  '0.2.2-rc.1',
  // 2026-11-19 补票 rc.2..rc.5：四格 14 列探针与 rc.1 同形（gate blob
  // 2e4ca5736a77 自 alpha.2 未变、capability-seams 810ff60c1509、
  // persistence-catalog 33d9aa439563、slot-catalog 617b47fe2f29、
  // SESSION_FORMAT_VERSION=4）；rc.3→rc.4 的 packages/client 纯版本号 bump，
  // rc.5 只动 ui-settings-web-search 搜索页文案与 AUTO 项。
  '0.2.2-rc.2', '0.2.2-rc.3', '0.2.2-rc.4', '0.2.2-rc.5',
  // 0.3 线（2026-12-13 用户裁定：接受 0.3.0-rc.1，engines 上限抬到 <0.5.0-0）
  '0.3.0-rc.1',
  // 2026-12-16 补票 rc.2：闸门 plugin-compatibility.ts blob 2e4ca5736a77 第 14 个
  // 连续 tag 未变，SESSION_FORMAT_VERSION 仍 4、engines.node 未变、工具目录/
  // primitives 导出面/缝表/持久化 event 与 SHA 全部零事实 diff；rc.2 只动了
  // Computer use 转内置（cua-bundle 退役 + 槽 +1）与实验区包路径搬迁。
  '0.3.0-rc.2',
  // 0.4.0 line: adapted 2026-12-27 (timer std:timer, readBytes, compaction validation, LLM /types)
  '0.4.0-alpha.1',
  '0.4.0-alpha.2',
  '0.4.0-alpha.3',
  '0.4.0-rc.1',
  // adapted 2027-01-02（0.4.x 线删除链路核实零影响，仅声明面扩展）
  '0.4.0-rc.2',
  '0.4.1-alpha.1',
  '0.4.1-alpha.2',
])

/** 开发/类型检查所钉的宿主版本（devDependencies 只钉它）。 */
export const developmentHost = '0.2.1-rc.5'

/**
 * 声明为枚举 peer 的 `@deepseek-ai/dsh-*` 包（版本随宿主逐 rc 联动）。
 * cordis / schemastery / react 不随宿主改版，保持 caret，不在此列。
 * 老线不存在的包（如 dsh-session-format-catalog）将来加入时必须同时声明
 * peerDependenciesMeta.optional。
 */
export const dshPeers = Object.freeze([
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-ui-settings',
  '@deepseek-ai/dsh-client-ui-settings-general',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-session',
])

/**
 * peerDependencies 用的**逐 rc 枚举串**（`0.1.0-rc.2 || 0.1.0-rc.3 || ...`）。
 * 2026-11-16 修正：这里曾返回有界区间，但 node-semver 只让预发布版命中「同元组
 * 边界」的区间，中间的每个 rc 都被排除 → pnpm/npm 解析不到 peer，装不上
 * （ERR_PNPM_OUTDATED_LOCKFILE / ETARGET / EUSAGE）。枚举才是 resolver 的形状。
 */
export function peerRange() {
  return supportedHosts.join(' || ')
}

/**
 * engines.dsh 用的**有界区间**：下限＝枚举起点（不硬编码，防「下限写贵了静默
 * 丢老线」），上限 `<0.5.0-0`（`-0` 关键：裸 `<0.5.0` 在 includePrerelease 下
 * 仍放行 0.4.0-rc.*）。宿主侧判定带 includePrerelease，区间口径安全。
 */
export function enginesRange() {
  return `>=${supportedHosts[0]} <0.5.0-0`
}

/** 已实测宿主细胞：仅供 README 展示 / 矩阵脚本，不再下发给 peer。 */
export const hostCells = supportedHosts.join(' || ')

/** devDependencies 里随宿主钉版的包 → 精确 developmentHost。 */
export function devHostDeps() {
  return {
    '@deepseek-ai/dsh-client-ui-slots': developmentHost,
    '@deepseek-ai/dsh-session': developmentHost,
  }
}
