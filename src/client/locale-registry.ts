/**
 * 注册给宿主 `locale` 服务的**合并字典**。
 *
 * 为什么需要这一层：本插件有两份客户端字典，各持半套键 ——
 *  - `locales.ts`：设置卡、面板外壳、体检、归档（宿主 `t` 与卡片 label 都读它）；
 *  - `manage-locales.ts`：管理台、清理区、**移动动作**（`move.*`）。
 *
 * 两者共用同一个命名空间 `dsh-manage-session`，而宿主 `locale.register(ns, dicts)`
 * 一个 NS 只认最后一次注册的字典。此前只注册了 `locales.ts`，于是 `manage-locales.ts`
 * 独有的键在宿主 `t` 里查不到 —— 宿主对缺键**原样返回 key**，界面就出现
 * `move.menuLabel`、`move.close` 这类原始键名（2.1.3-rc.0 实机：「…」菜单移动行）。
 *
 * 所以按 NS 合并后再注册。同名键以 `locales.ts` 为准：那批文案已在现有界面在用，
 * 不让合并顺手改掉它们的措辞（实测重叠仅 3 个键）。
 */
import { dictionaries as hostDictionaries } from './locales.ts'
import { dictionaries as manageDictionaries } from './manage-locales.ts'

/**
 * 合并两份字典（`locales.ts` 优先）。
 * @returns locale id → { key → 文案 }，键集为两份字典的并集。
 */
function mergeDictionaries(
  base: Record<string, Record<string, string>>,
  extra: Record<string, Record<string, string>>,
): Record<string, Record<string, string>> {
  const merged: Record<string, Record<string, string>> = {}
  for (const [id, dict] of Object.entries(base)) merged[id] = { ...dict }
  for (const [id, dict] of Object.entries(extra)) {
    // extra 只补 base 缺的键，同名键保留 base 的文案。
    merged[id] = { ...dict, ...(merged[id] ?? {}) }
  }
  return merged
}

/** 交给 `locale.register(NS, …)` 的字典（两份字典的并集）。 */
export const registeredDictionaries: Record<string, Record<string, string>> =
  mergeDictionaries(hostDictionaries, manageDictionaries)
