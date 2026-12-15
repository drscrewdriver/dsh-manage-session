/**
 * 会话管理客户端半身：样式、字典、侧栏入口（顶栏工具槽 / 底栏回落）与设置卡。
 *
 * 入口只有一个（会话管理）：点开是「管理 / 体检」双页签。搜索子域已拆回
 * dsh-search-index —— 本文件不再注册搜索入口、搜索面板或搜索设置卡。
 *
 * 入口位次由宿主能力决定（inject 探测两席位）：
 * - 顶栏工具行（`sidebar.panellist` 面板行 + `main` 整页槽）→ 面板行落在「插件」
 *   之后、「更多」之前，点击在主栏整页打开；
 * - 无该槽位（老线）→ 回落底栏 `sidebar.footer.action`，点击开对话框。
 *
 * 开关读取：configForms（0.1.7，entry id 键）/ legacy 宿主走自家 webServer 设置桥
 * （settingsScope.bind 是数据死路，见 bridge-scope.ts）；配置写入同链路。
 */
import type { Context } from 'cordis'
import { createElement, useEffect, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import type { ServiceGetter } from './session-actions.ts'
import {
  DEFAULT_CONFIG,
  STEWARD_ENTRY_ID,
  STEWARD_SETTINGS_NAMESPACE,
  type StewardConfig,
} from '../config.ts'
import type { StewardCardScope} from './card.tsx';
import { StewardSettingsCard, type CardTranslate } from './card.tsx'
import { stewardBridgeScope, withBridgeFallback, type BridgeScope } from './bridge-scope.ts'
import { translate, type LocaleKey } from './locales.ts'
import { registeredDictionaries } from './locale-registry.ts'
import { StewardFooter, StewardPanel, TAB_HEALTH } from './panel.tsx'
import { callHostAny, openSessionSafely, type OpenSessionOutcome } from './host-api.ts'
import {
  SESSION_MENU_DELETE_ID, SESSION_MENU_DELETE_ORDER, SESSION_MENU_MOVE_ID, SESSION_MENU_MOVE_ORDER,
  SESSION_MENU_SEAT, StewardDeleteMenuItem, StewardMoveMenuItem,
} from './session-menu.tsx'
import {
  installLegacySessionMenuDelete, makeDirectDeleteProbe, purgeSessionById,
} from './session-menu-legacy.ts'
import { installCtxMenuDelete } from './session-menu-ctx.ts'
import { CTX_MENU_MOVE_ICON_KEY, MOVE_ICON_SVG, installCtxMenuMove } from './session-menu-move.ts'
import type { ContextMenusFace } from './context-menus-face.ts'

export { STEWARD_ENTRY_ID, STEWARD_SETTINGS_NAMESPACE, TAB_HEALTH }
export { translate } from './locales.ts'

/** 字典命名空间（locale.register 用）。 */
export const NS = 'dsh-manage-session'

/** 槽位服务面（结构化镜像）。 */
interface StewardSlotsService {
  inject(name: string, callback: () => unknown, label?: string): () => void
  register(config: Record<string, unknown>, component: unknown): unknown
  entries(name: string): Array<{ options: { id?: string; key?: string; order?: number; label?: unknown } }>
  getVersion(name: string): number
  subscribe(name: string, listener: () => void): () => void
  /** 槽位声明探测（部分宿主暴露；仅诊断用）。 */
  specDynamic?(name: string): unknown
}

/** locale 服务面。 */
interface StewardLocaleService {
  register(ns: string, dicts: Record<string, Record<string, string>>): () => void
}

/** configForms 服务面（0.1.7：以 profile entry id 取句柄）。 */
interface StewardConfigForms {
  get<U>(entryId: string): StewardCardScope & { getSnapshot(): { value: U | undefined } }
}

/** 客户端插件声明的注入面。 */
export const inject = ['slots', 'locale']

/** 侧边栏入口的 props（结构子集）。 */
export interface StewardFooterProps {
  /** 侧边栏是否渲染宽栏内容（false = 56px 收起轨道）。 */
  wide?: boolean
  onClick?: () => void
  title?: string
}

/** 注入样式（幂等）。 */
function injectStyles(): () => void {
  const id = 'dsh-manage-session-styles'
  if (typeof document === 'undefined') return () => {}
  if (document.getElementById(id) !== null) return () => {}
  const style = document.createElement('style')
  style.id = id
  style.textContent = `
/* 侧栏 footer 槽位公约（2026-09-26；2026-10-01 收紧行距并强制居中）：一行多
   入口（第三方 dsh-context 等）会互相挤占 —— 宿主 .footerActions 是 nowrap
   flex 行。这里允许容器换行，并把本插件入口钉成独占一整行（flex-basis:100%）；
   其余入口（含第三方）自然落到后续行，各行内部自行布局，谁也不挤谁。
   justify-content:center 让行内所有入口（含不占满行的）统一居中；row-gap:0
   配合入口自身 32px 高度压缩纵向占位。类名用 [class*=] 中段匹配：宿主是 CSS
   Module 哈希类名（实测形如 hHd-Xa_footerActions —— <hash>_<name>，哈希在前），
   中段跨版本稳定。 */
[class*="footerActions"]{flex-wrap:wrap;justify-content:center;row-gap:0;height:auto;min-height:0}
/* —— 第三方矫正：dsh-context「上下文洞察」入口（2026-10-01）——
   .lc-ov-entry 按"独占整行"设计（width:calc(100% + 4px)、无 justify-content、
   42px 高、不对称 padding），与本槽位公约（每个入口独占一行、行内居中、32px）
   冲突，表现为文字靠左、纵向松散。这里按公约强制矫正；:not() 排除收起轨道的
   36px 圆钮形态。lc-ov-* 是 dsh-context 源码硬编码类名（非构建哈希），跨版本
   稳定（实测 0.56.1 / 0.60.0 规则一致）。两个自有插件各自携带同一矫正块：
   任一被禁用时矫正仍生效。 */
.lc-ov-entry:not(.lc-ov-entry-rail){width:auto!important;flex:0 0 100%!important;min-width:0!important;justify-content:center!important;height:32px!important;margin:0!important;padding:0 10px!important}
.lc-ov-entry-label{flex:0 1 auto!important}
/* 宽栏：独占一整行、放弃主动收缩（flex-shrink:0），行内居中；收起轨道回落自然宽度。 */
.dms_entryWrap{flex:0 1 auto;display:inline-flex;align-items:center;min-width:0}
.dms_entryWrapWide{flex:0 0 100%;width:100%;justify-content:center;margin-left:0}
/* 高度 32px（内容 22px 行高 + 上下各 5px）：宿主默认 42px 的上下裕度在多行
   堆叠后过于松散；左右内边距对称（10px/10px），否则整行居中时按钮内容会因
   不对称 padding 向左偏 1px。 */
.dms_footerEntry{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:32px;padding:0 10px;border:none;border-radius:12px;background:transparent;cursor:pointer;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;line-height:22px;white-space:nowrap;overflow:hidden;transition:background-color 160ms ease-out,color 160ms ease-out}
.dms_footerEntry:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dms_footerEntryRail{width:28px;height:28px;padding:0;gap:0;border-radius:50%}
.dms_footerIcon{flex:none;font-size:15px;line-height:1}
.dms_footerLabel{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dms_backdrop{position:fixed;inset:0;background:rgba(15,20,30,.42);z-index:1000}
.dms_panel{position:fixed;z-index:1001;left:50%;top:6vh;transform:translateX(-50%);width:min(860px,94vw);max-height:86vh;overflow:auto;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:14px;box-shadow:0 18px 48px rgba(0,0,0,.18);padding:10px 14px 14px}
/* 整页形态（顶栏工具行入口）：取消浮动定位与遮罩观感，填满主栏。 */
.dms_panel.dms_panelPage{position:relative;left:auto;top:auto;transform:none;z-index:auto;width:100%;max-width:none;height:100%;max-height:none;box-sizing:border-box;border:none;border-radius:0;box-shadow:none;background:transparent;padding:14px 18px 16px}
.dms_dialogHead{display:flex;align-items:center;gap:10px;min-height:34px}
.dms_dialogTitle{font-weight:600;color:var(--dsw-alias-label-primary,#111827);flex:1 1 auto;min-width:0}
.dms_tabRow{display:inline-flex;gap:4px}
.dms_tab{border:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:transparent;border-radius:8px;padding:3px 10px;cursor:pointer;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280)}
.dms_tabActive{background:var(--dsw-alias-interactive-bg-active,rgba(63,99,216,.12));color:var(--dsw-alias-label-primary,#111827)}
.dms_tabBody{display:flex;flex-direction:column;gap:8px;padding-top:8px}
.dms_actBtn{border:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:transparent;border-radius:8px;padding:4px 10px;cursor:pointer;font-size:12px;color:var(--dsw-alias-label-primary,#111827)}
.dms_actBtn:disabled{opacity:.5;cursor:default}
.dms_btnRow{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.dms_list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.dms_row{display:flex;gap:8px;align-items:center;padding:5px 8px;border-radius:8px;border:1px solid transparent}
.dms_row:hover{border-color:var(--dsw-alias-border-l2,#e5e7eb)}
.dms_meta{font-size:11px;color:var(--dsw-alias-label-tertiary,#9ca3af)}
.dms_uuid{font-family:var(--ds-font-family-code,monospace)}
/* 按行的磁盘占用：右对齐、不参与标题压缩，方便纵向比对「哪条最占地方」。 */
.dms_status{font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280)}
.dms_error{font-size:12px;color:var(--dsw-alias-state-error-primary,#dc2626)}
.dms_empty{font-size:12px;color:var(--dsw-alias-label-tertiary,#9ca3af);padding:10px 2px}
.dms_gateList{display:flex;flex-direction:column;gap:6px}
.dms_gate{display:flex;flex-wrap:wrap;gap:6px;align-items:baseline;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:10px;padding:6px 10px}
.dms_gateName{font-weight:600;font-size:12px}
.dms_gateEvidence{font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);flex:1 1 100%}
.dms_levelPill{font-size:11px;border-radius:999px;padding:1px 8px;border:1px solid transparent}
.dms_level_ok{background:rgba(22,163,74,.12);color:#15803d}
.dms_level_warn{background:rgba(217,119,6,.14);color:#b45309}
.dms_level_fail{background:rgba(220,38,38,.14);color:#b91c1c}
.dms_level_skipped{background:rgba(107,114,128,.14);color:#4b5563}
.dms_progressRow{display:flex;align-items:center;gap:8px;margin-top:2px}
.dms_progressTrack{flex:1;height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-1,#eef0f3);overflow:hidden}
.dms_progressFill{height:100%;border-radius:999px;background:var(--dsw-alias-state-business-primary,#3d5be0);transition:width .2s ease}
.dms_progressIndeterminate{width:35%;animation:dssSlide 1.1s ease-in-out infinite}
.dms_why{font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);flex:1;min-width:0}
.dms_cacheRow{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px}
.dms_spinner{width:11px;height:11px;margin-right:6px;border-radius:50%;display:inline-block;vertical-align:-1px;border:2px solid currentColor;border-top-color:transparent;animation:dssSpin .7s linear infinite}
@keyframes dssSpin{to{transform:rotate(360deg)}}
@keyframes dssSlide{0%{margin-left:-35%}100%{margin-left:100%}}
@media (prefers-reduced-motion:reduce){.dms_spinner{animation:none}.dms_progressIndeterminate{animation:none;width:100%;opacity:.5}.dms_setChev{transition:none}.dms_setCard{transition:none}}
.dms_verdict{font-size:12px;line-height:18px;border-radius:8px;padding:6px 10px;margin-top:6px;border:1px solid transparent}
.dms_verdict_repaired{background:rgba(22,163,74,.10);color:#15803d;border-color:rgba(22,163,74,.28)}
.dms_verdict_repaired-with-residual{background:rgba(217,119,6,.10);color:#b45309;border-color:rgba(217,119,6,.28)}
.dms_verdict_nothing-to-do{background:rgba(107,114,128,.10);color:#4b5563;border-color:rgba(107,114,128,.28)}
.dms_verdict_not-applicable{background:rgba(107,114,128,.10);color:#4b5563;border-color:rgba(107,114,128,.28)}
.dms_verdict_failed{background:rgba(220,38,38,.10);color:#b91c1c;border-color:rgba(220,38,38,.28)}
.dms_phaseRow{display:flex;gap:8px;align-items:center}
.dms_phase{font-weight:600;font-size:12px}
.dms_cmdBlock{display:flex;flex-direction:column;gap:4px;border:1px dashed var(--dsw-alias-border-l2,#e5e7eb);border-radius:10px;padding:6px 8px}
.dms_cmdLine{display:flex;gap:6px;align-items:center}
.dms_cmd{flex:1 1 auto;font-family:var(--ds-font-family-code,monospace);font-size:11px;white-space:pre-wrap;word-break:break-all}
.dms_setCard{border:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.05));border-radius:12px;transition:border-color .16s,background .16s}
.dms_setHead{appearance:none;width:100%;font:inherit;color:inherit;text-align:left;cursor:pointer;background:none;border:0;border-radius:12px;display:flex;align-items:center;gap:12px;padding:14px 16px}
.dms_setHeadText{display:flex;flex-direction:column;gap:2px;flex:1 1 0%;min-width:0}
.dms_setCardTitle{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary,#111827)}
.dms_setCardDesc{font-size:13px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#9ca3af)}
.dms_setChev{color:var(--dsw-alias-label-tertiary,#9ca3af);flex:0 0 auto;transition:transform .16s}
.dms_setCardOpen .dms_setChev{transform:rotate(180deg)}
.dms_setBody{display:flex;flex-direction:column;gap:2px;padding:0 16px 12px}
.dms_setRow{display:flex;align-items:center;gap:10px;padding:6px 0}
.dms_setText{display:flex;flex-direction:column;flex:1 1 auto;min-width:0}
.dms_setTitle{font-size:13px;color:var(--dsw-alias-label-primary,#111827)}
.dms_setDesc{font-size:12px;color:var(--dsw-alias-label-tertiary,#9ca3af)}
.dms_toggle{display:inline-flex;align-items:center;cursor:pointer;position:relative}
.dms_toggle input{position:absolute;opacity:0;width:0;height:0}
.dms_toggleTrack{width:34px;height:18px;border-radius:999px;background:var(--dsw-alias-border-l2,#d1d5db);position:relative;transition:background .15s ease}
.dms_toggleKnob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;transition:left .15s ease}
.dms_toggleOn .dms_toggleTrack{background:var(--dsw-alias-button-primary-fill,#3f63d8)}
.dms_toggleOn .dms_toggleKnob{left:18px}
/* 列数滑块（2026-11-26 用户定标：1–6 六档按钮改滑块） */
.dms_sliderBox{display:inline-flex;align-items:center;gap:8px;flex:none}
.dms_slider{width:124px;height:18px;accent-color:var(--dsw-alias-button-primary-fill,#3f63d8);cursor:pointer;background:transparent}
.dms_slider:disabled{cursor:default;opacity:.45}
.dms_sliderVal{min-width:12px;text-align:right;font-size:12px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,#6b7280)}
.dms_setFail{font-size:12px;line-height:18px;margin-top:6px;padding:5px 9px;border-radius:8px;color:#b91c1c;background:rgba(220,38,38,.10);border:1px solid rgba(220,38,38,.28)}
`
  document.head.appendChild(style)
  return () => { style.remove() }
}

/**
 * 客户端插件主体。
 * @param ctx - 客户端上下文（slots、可选 locale / configForms）。
 */
export function apply(ctx: Context): void {
  ctx.effect(() => injectStyles(), 'dsh-manage-session: stylesheet')

  const locale = ctx.get('locale') as StewardLocaleService | undefined
  if (locale !== undefined && typeof locale.register === 'function') {
    ctx.effect(() => locale.register(NS, registeredDictionaries), 'dsh-manage-session: dictionaries')
  }

  // 数据面回退链（台账 A2 定案 + 0.1.7 实测补丁）：首选 configForms 原生句柄
  // （entry id 键），**渲染期**观测到 unavailable（出生死或 loading→死，A2 死
  // 路签名）就地落桥——自家 webServer 设置桥（settings-describe/mutate）。
  const configForms = ctx.get('configForms') as StewardConfigForms | undefined
  const bound = withBridgeFallback(
    configForms?.get<StewardConfig>(STEWARD_ENTRY_ID) as BridgeScope<StewardConfig> | undefined,
    stewardBridgeScope(),
  )

  const slots = ctx.get('slots') as StewardSlotsService | undefined
  if (slots === undefined) return

  // 顶栏页的退出动作：回退到会话（layout 服务惰性取——装载序不保证）。
  // 行点击导航前也要用它：先撤面板页，再让宿主切主栏（否则第一次点击只能撤页）。
  const exitPanelPage = (): void => {
    try {
      const layout = ctx.get('layout') as { selectPanel?: (id: string | null) => void } | undefined
      layout?.selectPanel?.(null)
    } catch {
      /* 布局服务缺席：页面保留，用户可点「会话」行返回 */
    }
  }
  const closeToolPanel = exitPanelPage

  /** 重新选中面板页（跳转失败时的容错：面板不消失）。 */
  const enterPanelPage = (): void => {
    try {
      const layout = ctx.get('layout') as { selectPanel?: (id: string | null) => void } | undefined
      layout?.selectPanel?.(MANAGER_PANEL_ID)
    } catch { /* 布局服务缺席：保持现状 */ }
  }

  // services getter：动作层惰性读官方服务，不缓存副本。
  const services: ServiceGetter = (name: string) => ctx.get(name)

  // 管理台行点击打开会话：**先退页 → 下一帧导航**，全程不抛错（失败回原因，面板就地提示）。
  // 导航服务惰性取：应用序早于导航模块。
  const openSession: OpenSessionFn = (
    sessionId: string,
    options?: { defer?: boolean; onError?: (message: string) => void },
  ): OpenSessionOutcome => openSessionSafely((name) => ctx.get(name), sessionId, {
    exitPanel: exitPanelPage,
    restorePanel: enterPanelPage,
    ...(options?.defer === undefined ? {} : { defer: options.defer }),
    ...(options?.onError === undefined ? {} : { onDeferredError: options.onError }),
  })

  // 侧栏入口（一枚）——**位次由宿主能力决定**：顶栏工具行 or 底栏回落。
  // 席位能力用 inject 探测（席位被声明时才回调），不依赖 spec 查询。
  ctx.effect(() => {
    let rowSeat = false
    let mainSeat = false
    let footerOff: (() => void) | undefined
    let topOff: (() => void) | undefined

    const sync = (): void => {
      const topReady = rowSeat && mainSeat
      if (topReady && topOff === undefined) {
        if (footerOff !== undefined) { const off = footerOff; footerOff = undefined; off() }
        topOff = mountTopToolEntries(slots, bound, openSession, closeToolPanel, services)
        return
      }
      if (!topReady && footerOff === undefined && topOff === undefined) {
        footerOff = mountFooterEntries(slots, bound, openSession, services)
      }
    }

    // 接线期不让 probe 回调触发 sync：两席位先后落位时先到的会误判「顶栏不齐」。
    let wired = false
    const onSeat = (): void => { if (wired) sync() }

    const offRowProbe = slots.inject(TOP_TOOL_SEAT, () => {
      rowSeat = true
      onSeat()
      return () => { rowSeat = false }
    }, 'dsh-manage-session: probe top tool seat')

    const offMainProbe = slots.inject(MAIN_SEAT, () => {
      mainSeat = true
      onSeat()
      return () => { mainSeat = false }
    }, 'dsh-manage-session: probe main page seat')

    wired = true
    sync()

    return () => {
      offRowProbe()
      offMainProbe()
      if (footerOff !== undefined) { const off = footerOff; footerOff = undefined; off() }
      if (topOff !== undefined) { const off = topOff; topOff = undefined; off() }
    }
  }, 'dsh-manage-session: sidebar entry')

  // 插件族共用设置 tab（dsh-thinking-levels 的顶级「起子插件设置」节声明该子席位）。
  // thinking-levels 缺席时本 inject 静默等待，不阻塞客户端半。
  slots.inject('dsh-family.tab', () => slots.register(
    {
      name: 'dsh-family.tab',
      id: STEWARD_ENTRY_ID,
      order: 40,
      // 账本 label：读期求值，跟随当前 locale（translate 内建 zh/en 兜底）。
      label: () => translate((locale as { bind?: (n: string) => CardTranslate } | undefined)?.bind?.(NS), 'card.title'),
      locale: NS,
    },
    (props: { t?: CardTranslate }) => createElement(StewardSettingsCard, {
      scope: bound as StewardCardScope,
      t: props.t,
    }),
  ), 'dsh-manage-session: family settings tab')

  // Plugins 页配置卡（`plugins.bundle.config`，key = 包名）：0.1.7 宿主的 Plugins
  // 页只渲染 key 与包名相等的条目。
  slots.inject('plugins.bundle.config', () => slots.register(
    { name: 'plugins.bundle.config', key: STEWARD_ENTRY_ID },
    (props: { t?: CardTranslate }) => createElement(StewardSettingsCard, {
      scope: bound as StewardCardScope,
      t: props.t,
    }),
  ), 'dsh-manage-session: plugins page config card')

  // 侧栏会话菜单删除面——**按宿主能力三选一，同一时刻只装配一条臂**（消灭 findings F2 双行竞态）：
  //   ① contextMenus 服务可用（≥0.2.2-alpha.3）→ 新面臂（order 700 落 footer 段，紧随归档）；
  //   ② 否则 legacy 席位臂（0.1.7+，children 段末位）+ DOM 注入臂（≤0.1.5 兜底）。
  // 可见性统一走 deleteEntryVisible（directDelete && historyFiles，F3 修）。
  // ★ 读服务只用 `ctx.get('contextMenus')`（try/catch 兜底），绝不属性访问 `ctx.contextMenus`——
  //   插件未声明该服务，属性访问会 throw 带崩整个 client 实例（rc.1 实机踩坑）。
  // ★ 宿主装载序不保证 ui-context-menu 早于本插件：ctx.get 首读可能 undefined，且 cordis 对
  //   「从未 provide 的服务」未必登记依赖（isolate symbol 尚不存在）。故 legacy 先挂保证可用，
  //   再有界轮询 ctx.get（300ms × ≤40 ≈ 12s），contextMenus 一旦就绪即 dispose legacy 切新臂。
  ctx.effect(() => {
    const readCtxMenus = (): ContextMenusFace | undefined => {
      try { return ctx.get('contextMenus') as ContextMenusFace | undefined } catch { return undefined }
    }
    const bindT = (): ((key: string) => string) =>
      (key) => translate((locale as { bind?: (n: string) => CardTranslate } | undefined)?.bind?.(NS), key as Parameters<typeof translate>[1])
    const log = (msg: string): void => { console.warn(`[dsh-manage-session] ${msg}`) }
    // 移动行的执行面：单条集合走批量方法（与面板同一链路，不新造搬盘逻辑）。
    const runMove = (sessionId: string, workspaceId: string): Promise<void> =>
      callHostAny('session-move-batch', { sessionIds: [sessionId], targetWorkspaceId: workspaceId })
        .then((res) => {
          if (res.ok !== true) log(`ctx move failed: ${res.error ?? 'unknown'}`)
        })
    const mountNew = (cm: ContextMenusFace): (() => void) => {
      const offDelete = installCtxMenuDelete(cm, {
        t: bindT(),
        runDelete: purgeSessionById,
        log,
      })
      const offMove = installCtxMenuMove(cm, { t: bindT(), runMove, log })
      // 两条臂一并 dispose（同一 effect 装配，避免一条切了新面另一条留在 legacy）。
      return () => { offDelete(); offMove() }
    }
    const mountLegacy = (): (() => void) => {
      const offSeat = slots.inject(SESSION_MENU_SEAT, () => slots.register(
        { name: SESSION_MENU_SEAT, id: SESSION_MENU_DELETE_ID, order: SESSION_MENU_DELETE_ORDER, locale: NS },
        StewardDeleteMenuItem,
      ), 'dsh-manage-session: session menu delete row')
      // 移动行：宿主 session-id(450) 之后、删除行(500) 之前（可还原动作在破坏性动作之上）。
      const offMoveSeat = slots.inject(SESSION_MENU_SEAT, () => slots.register(
        { name: SESSION_MENU_SEAT, id: SESSION_MENU_MOVE_ID, order: SESSION_MENU_MOVE_ORDER, locale: NS },
        StewardMoveMenuItem,
      ), 'dsh-manage-session: session menu move row')
      let offInject: (() => void) | undefined
      if (typeof document !== 'undefined') {
        offInject = installLegacySessionMenuDelete({
          doc: document,
          purge: purgeSessionById,
          isEnabled: makeDirectDeleteProbe(),
          lang: () => (typeof navigator !== 'undefined' ? navigator.language : undefined),
        })
      }
      return () => { offSeat(); offMoveSeat(); offInject?.() }
    }

    const cm0 = readCtxMenus()
    if (cm0 !== undefined && typeof cm0.register === 'function') return mountNew(cm0)

    // 未就绪：先挂 legacy（保证不崩、可用），再有界轮询切新臂。
    let offLegacy: () => void = mountLegacy()
    let offNew: (() => void) | undefined
    let disposed = false
    let tries = 0
    const timer = typeof setInterval === 'function' ? setInterval(() => {
      if (disposed) return
      const cm = readCtxMenus()
      if (cm !== undefined && typeof cm.register === 'function') {
        disposed = true
        clearInterval(timer)
        offLegacy(); offLegacy = () => {}
        offNew = mountNew(cm)
      } else if (++tries > 40) {
        disposed = true
        clearInterval(timer) // 老宿主：永久留 legacy
      }
    }, 300) : undefined
    return () => {
      disposed = true
      if (timer !== undefined) clearInterval(timer)
      offLegacy(); offNew?.()
    }
  }, 'dsh-manage-session: session menu arms')

  // 移动行图标：宿主 `renderSlot('contextMenu.icon', …)` **只认已注册的 key**
  // （findings F4）。宿主自注册了 workspace.rename/delete/pin/… 但没有「移动」语义，
  // 故本插件自注册 `dsh-manage-session.move`。缺这段则该行无图标、与相邻行视觉不齐。
  slots.inject('contextMenu.icon', () => slots.register(
    { name: 'contextMenu.icon', key: CTX_MENU_MOVE_ICON_KEY },
    () => createElement('span', {
      style: { display: 'inline-flex', flex: 'none', width: 16, height: 16, alignItems: 'center' },
      dangerouslySetInnerHTML: { __html: MOVE_ICON_SVG },
    }),
  ), 'dsh-manage-session: context menu move icon')

  // 家族节宿主选举（次优先级）：宿主 dsh-thinking-levels 缺席时顶上「起子插件
  // 设置」节。下载量排名低于 session-guard → 宽限期更长，guard 先尝试接管；
  // guard 也缺席时本插件按同一 id `dsh-family` 接管。
  const familyTabsHooks = makeFamilyTabsHooks(slots)
  ctx.effect(() => {
    let claimed: unknown
    let timer: ReturnType<typeof setTimeout> | undefined
    // 闸门：等 settings.section 真正被声明后再计时。裸 register 不进触发管线，
    // entry.inject 不解 → 注入面为空 → 组件读不到账本舱而崩（对齐 session-guard 4.1.7）。
    const offGate = slots.inject('settings.section', () => {
      timer = setTimeout(() => {
        if (slots.entries('settings.section').some(e => e.options.id === FAMILY_SECTION_ID)) return
        try {
          claimed = slots.register({
            name: 'settings.section',
            id: FAMILY_SECTION_ID,
            order: 40,
            // 兜底宿主档（=50）：必须大于任何正牌 owner（TL 无=0、guard=10），
            // 与 brief-sidebar/browser-cdp/tidy-display/mcp-registry 同桶。缺省 0 会占住
            // owner 档，同档竞争时直接抛错而不是按「最低者渲染」被遮蔽。
            priority: 50,
            label: () => translate((locale as { bind?: (n: string) => CardTranslate } | undefined)?.bind?.(NS), 'family.title'),
            locale: NS,
            inject: () => ({
              hooks: { tabs: familyTabsHooks },
              // 接管时本插件既是 owner 又是成员：自宣 dsh-family.tab 不触发自身 inject（账本恒无本卡），
              // 故本卡内联直挂（ownId/renderOwn）。scope 走 bound（apply 级原生/桥两轨兜底）。
              ownId: STEWARD_ENTRY_ID,
              renderOwn: () => createElement(StewardSettingsCard, { scope: bound as StewardCardScope }),
            }),
            children: { [FAMILY_CHILD_KEY]: { kind: 'list', scope: 'root' } },
          }, StewardFamilySection)
        } catch {
          // 并发接管竞争落败（或设置壳未声明席位）：胜出方的节服务整个家族。
        }
      }, FAMILY_HOST_GRACE_MS)
      return () => { clearTimeout(timer) }
    }, 'dsh-manage-session: family fallback host')
    return () => {
      offGate()
      if (timer !== undefined) clearTimeout(timer)
      if (typeof claimed === 'function') (claimed as () => void)()
    }
  }, 'dsh-manage-session: family fallback host')
}

/** 家族节固定 id（与 thinking-levels / guard 的注册严格一致）。 */
const FAMILY_SECTION_ID = 'dsh-family'
/** 家族子席位 key（与 thinking-levels 的声明严格一致）。 */
const FAMILY_CHILD_KEY = 'dsh-family.tab'
/** 家族容器接管分级——唯一真源 `mine-dsh-plugins/_tools/family-rank.mjs`（离线实测
 * GitHub star + npm 周下载量加权）。延迟 = BASE + RANK * STEP。 */
const FAMILY_CLAIM_RANK = 3
const FAMILY_CLAIM_BASE_MS = 200
const FAMILY_CLAIM_STEP_MS = 900
/** 接管宽限期（由分级派生）。 */
const FAMILY_HOST_GRACE_MS = FAMILY_CLAIM_BASE_MS + FAMILY_CLAIM_RANK * FAMILY_CLAIM_STEP_MS

/** 接管节的账本投影 hooks（与 thinking-levels 的 FamilySectionInjected 同形）。 */
function makeFamilyTabsHooks(slots: StewardSlotsService): {
  getSnapshot: () => readonly FamilyTabEntry[]
  subscribe: (listener: () => void) => () => void
} {
  let version = -1
  let tabs: readonly FamilyTabEntry[] = []
  return {
    getSnapshot: () => {
      const next = slots.getVersion(FAMILY_CHILD_KEY)
      if (next !== version) {
        version = next
        tabs = slots.entries(FAMILY_CHILD_KEY)
          .map(entry => ({
            id: entry.options.id ?? '',
            order: entry.options.order ?? 0,
            label: typeof entry.options.label === 'function'
              ? (() => { try { return String((entry.options.label as () => unknown)() ?? entry.options.id ?? '') } catch { return String(entry.options.id ?? '') } })()
              : String(entry.options.label ?? entry.options.id ?? ''),
          }))
          .sort((a, b) => a.order - b.order)
      }
      return tabs
    },
    subscribe: (listener: () => void) => slots.subscribe(FAMILY_CHILD_KEY, listener),
  }
}

/** 账本条目（id/order/label，label 已解析为字符串）。 */
interface FamilyTabEntry {
  id: string
  order: number
  label: string
}

/** 稳定空引用：宿主约定 getSnapshot 在两次变化之间返回同一引用，`?? []` 每次新数组会触发无谓重渲。 */
const NO_FAMILY_TABS: readonly FamilyTabEntry[] = []

/** 家族节接管组件：把 `dsh-family.tab` 账本里的每张贡献卡按 order 渲染；接管态本插件 own 卡内联直挂。 */
function StewardFamilySection(props: {
  /** ≤0.1.5 壳不传该 prop，故可选；缺省时成员行渲染 null 而不是抛错。 */
  renderSlot?: (key: string, owner?: object, opts?: { only?: string; fallback?: unknown }) => unknown
  /** 正路：宿主把 inject 面的 `hooks` 保留舱剥掉、按 `use<Name>` 重绑（`hooks.tabs` → `useTabs`）。 */
  useTabs?: <S>(selector: (value: readonly FamilyTabEntry[]) => S) => S
  /** 防御位：未被宿主转换时的原始账本投影（实测各代壳都会转换走 useTabs）。 */
  hooks?: { tabs: { getSnapshot: () => readonly FamilyTabEntry[]; subscribe: (listener: () => void) => () => void } }
  renderOwn?: () => ReactNode
  ownId?: string
}): ReactElement {
  const raw = props.hooks?.tabs
  // 账本读取：useTabs 舱优先；raw 投影走 React 订阅兜底。face 选择每代固定，
  // 两条路径的 hook 数不同但同实例内次序恒定。
  const [polled, setPolled] = useState<readonly FamilyTabEntry[]>(() => raw?.getSnapshot() ?? NO_FAMILY_TABS)
  useEffect(() => {
    if (props.useTabs !== undefined || raw === undefined) return
    return raw.subscribe(() => setPolled(raw.getSnapshot()))
  }, [props.useTabs, raw])
  const tabs = props.useTabs !== undefined ? props.useTabs(value => value) : polled
  // 接管时本插件既是 owner 又是成员：自宣 dsh-family.tab 不触发自身 inject（账本恒无本卡），
  // 故本卡作 OWN 行内联直挂、其余走账本；已在账本则去重。对齐 thinking-levels OWN_TAB_ID。
  const ownId = props.ownId ?? '__own__'
  const rows: readonly FamilyTabEntry[] = props.renderOwn
    ? [{ id: ownId, order: Number.NEGATIVE_INFINITY, label: ownId }, ...tabs.filter(tab => tab.id !== ownId)]
    : tabs
  return createElement('div', { style: { display: 'grid', gap: '12px' } },
    ...rows.map(row => createElement('div', { key: row.id },
      props.renderOwn && row.id === ownId
        ? props.renderOwn() as ReactElement
        : props.renderSlot !== undefined
          ? props.renderSlot(FAMILY_CHILD_KEY, {}, { only: row.id, fallback: null }) as ReactElement
          : null,
    )),
  )
}

/** 入口按钮：持有面板开关；两个页签的可见性来自配置快照。 */
export function StewardEntry(
  props: StewardFooterProps & {
    scope?: (StewardCardScope & { getSnapshot(): { value: StewardConfig | undefined } }) | undefined
    openSession?: OpenSessionFn
    services?: ServiceGetter
  },
): ReactElement {
  const [open, setOpen] = useState(false)
  const snapshot = useSyncExternalStore(
    (listener) => (props.scope !== undefined ? props.scope.subscribe(listener) : () => {}),
    () => (props.scope !== undefined ? props.scope.getSnapshot() : { value: DEFAULT_CONFIG }),
  )
  const config: StewardConfig = { ...DEFAULT_CONFIG, ...(snapshot.value ?? {}) }
  const healthCheck = config.healthCheck !== false
  const visible = config.enabled !== false && healthCheck
  const wide = props.wide === true
  // 入口文案与面板标题同源：字典是唯一出处，组件不再持有兜底中文。
  const label = translate(undefined, 'panel.title')

  if (!visible) return createElement('span', { className: 'dms_entryWrap' })
  return createElement('span', { className: wide ? 'dms_entryWrap dms_entryWrapWide' : 'dms_entryWrap' }, [
    createElement(StewardFooter, {
      key: 'btn',
      title: label,
      label,
      wide,
      onClick: () => { setOpen(!open) },
    }),
    open
      ? createElement(StewardPanel, {
        key: 'panel',
        healthCheck,
        historyFiles: config.historyFiles !== false,
        openSession: props.openSession,
        services: props.services,
        columns: config.columns,
        onClose: () => { setOpen(false) },
      })
      : null,
  ])
}

/* ------------------------------------------------ 侧栏入口位次（顶栏工具槽 / 底栏） */

/**
 * 顶栏工具槽位：面板行列表。宿主在「插件」（order 0）与「更多」启动器之间渲染
 * 这些行，行内 icon + label 默认左对齐；点击切换主栏面板。
 */
const TOP_TOOL_SEAT = 'sidebar.panellist'
/** 主栏整页槽位（keyed）：面板行点击后在此渲染整页内容。 */
const MAIN_SEAT = 'main'
/** 管理台页 id（同时作为 `sidebar.panellist` 行的 id 与 `main` 的 key）。 */
const MANAGER_PANEL_ID = 'manage-session'

/**
 * 宿主是否提供顶栏工具槽位（诊断用）：面板行席位 + 主栏整页席位同时被声明才算。
 * 实际位次判定走 apply 内的 inject 探测（服务面不保证暴露 specDynamic）。
 * @param slots - 槽位服务面。
 * @returns 两席都已声明时 `true`。
 */
function hasPanelToolSeat(slots: StewardSlotsService): boolean {
  if (typeof slots.specDynamic !== 'function') return false
  try {
    return slots.specDynamic(TOP_TOOL_SEAT) !== undefined && slots.specDynamic(MAIN_SEAT) !== undefined
  } catch {
    return false
  }
}

export { hasPanelToolSeat }

/** 管理台跳转入口：返回结果；`defer` = 退页后下一帧再导航。 */
export type OpenSessionFn = (
  sessionId: string,
  options?: { defer?: boolean; onError?: (message: string) => void },
) => OpenSessionOutcome

/** 组合注销函数（逆序执行，幂等）。 */
function composeDisposers(offs: Array<() => void>): () => void {
  let done = false
  return () => {
    if (done) return
    done = true
    for (const off of offs.reverse()) {
      try { off() } catch { /* 单个席位解装失败不阻断其余回收 */ }
    }
  }
}

/**
 * 按开关状态维持一对注册（主栏页 + 面板行）。快照缺字段一律按「可见」处理。
 * @param scope - 设置 scope（缺失时视为缺省值）。
 * @param visible - 可见性判定。
 * @param mount - 可见时注册并返回注销函数。
 * @returns 解装函数。
 */
function gatedMount<V extends object>(
  scope: BridgeScope<V> | undefined,
  visible: (value: Partial<V>) => boolean,
  mount: () => () => void,
): () => void {
  let dispose: (() => void) | undefined
  const apply = (): void => {
    const value = (scope?.getSnapshot?.().value ?? {}) as Partial<V>
    const want = visible(value)
    if (want && dispose === undefined) dispose = mount()
    else if (!want && dispose !== undefined) {
      const off = dispose
      dispose = undefined
      off()
    }
  }
  apply()
  const unsubscribe = scope?.subscribe(apply)
  return () => {
    unsubscribe?.()
    if (dispose !== undefined) {
      const off = dispose
      dispose = undefined
      off()
    }
  }
}

/** 底栏回落形态（老宿主 / 无顶栏工具行）：一枚入口开对话框。 */
function mountFooterEntries(
  slots: StewardSlotsService,
  bound: BridgeScope<StewardConfig>,
  openSession: OpenSessionFn,
  services: ServiceGetter,
): () => void {
  const off = slots.inject('sidebar.footer.action', () => slots.register(
    { name: 'sidebar.footer.action', id: STEWARD_ENTRY_ID, order: 6 },
    (props: StewardFooterProps) => createElement(StewardEntry, {
      ...props,
      scope: bound as unknown as StewardCardScope,
      openSession,
      services,
    }),
  ), 'dsh-manage-session: sidebar footer entry')
  return composeDisposers([off])
}

/**
 * 顶栏工具行形态：面板行（order 6，落在「插件」行之后、「更多」之前）加主栏整页。
 * 点击行 → 宿主 `selectPanel(id)` 在主栏渲染整页；页内关闭动作回退到会话。
 * @param closePanel - 关闭页回退动作（`layout.selectPanel(null)`）。
 */
function mountTopToolEntries(
  slots: StewardSlotsService,
  bound: BridgeScope<StewardConfig>,
  openSession: OpenSessionFn,
  closePanel: () => void,
  services: ServiceGetter,
): () => void {
  /** 管理页：管理台 / 体检 双页签，页签可见性与底栏入口同源。 */
  const ManagerPage = (): ReactElement => {
    const snapshot = useSyncExternalStore(
      (listener) => bound.subscribe(listener),
      () => bound.getSnapshot(),
    )
    const config: StewardConfig = { ...DEFAULT_CONFIG, ...(snapshot.value ?? {}) }
    return createElement(StewardPanel, {
      variant: 'page',
      healthCheck: config.healthCheck !== false,
      historyFiles: config.historyFiles !== false,
      openSession,
      services,
      columns: config.columns,
      onClose: closePanel,
    })
  }

  const off = gatedMount(bound, value => value.enabled !== false && value.healthCheck !== false, () =>
    composeDisposers([
      slots.inject(MAIN_SEAT, () => slots.register(
        { name: MAIN_SEAT, key: MANAGER_PANEL_ID, locale: NS },
        ManagerPage,
      ), `dsh-manage-session: main page ${MANAGER_PANEL_ID}`),
      slots.inject(TOP_TOOL_SEAT, () => slots.register(
        {
          name: TOP_TOOL_SEAT,
          id: MANAGER_PANEL_ID,
          order: 6,
          label: () => translate(undefined, 'card.title'),
          locale: NS,
        },
        ManagerToolIcon,
      ), `dsh-manage-session: top tool row ${MANAGER_PANEL_ID}`),
    ]))

  return off
}

/** 顶栏行图标：会话管理（列表行 + 勾选，随行字色）。 */
function ManagerToolIcon({ size }: { size?: number }): ReactElement {
  const edge = size ?? 16
  return createElement('svg', {
    width: edge, height: edge, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true,
  },
  createElement('path', { d: 'M2 4h12M2 8h12M2 12h7', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round' }),
  createElement('path', { d: 'M11.2 11.2l1.5 1.5 2.6-3', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }))
}

/** 导出字典查找 type 供消费者复用。 */
export type { LocaleKey }
