/**
 * 管理台样式（幂等注入；类名沿用 dmss_ 前缀，与搜索面板共享视觉语言）。
 *
 * 从 manage.tsx 迁出以守住单文件 <1000 行；样式标签 id 与挂载逻辑保持不变。
 */
export const MANAGE_CSS = `
.dmss_manageRoot{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;padding:0}
.dmss_manageList{flex:1 1 auto;min-height:0;overflow-y:auto;margin:8px 0 0;padding:0 6px 10px}
.dmss_group{margin-bottom:10px}
.dmss_groupHead{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:8px;padding:6px 8px;background:var(--dsw-specific-tip);border-bottom:1px solid var(--dsw-alias-border-l2);cursor:pointer;user-select:none}
.dmss_groupTitle{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.dmss_groupCount{flex:none;color:var(--dsw-alias-label-caption);font-size:11px;font-variant-numeric:tabular-nums}
/* 会话卡片网格：一行三张（1/3 宽），窄屏降两列 / 单列。 */
/* 列数由 JS resolveColumns 算出后写成 --dmss-cols（repeat() 只吃整数，没法用 min(var(),2)）。
   断点降档也在那里裁决，所以这里不再要媒体查询。 */
.dmss_grid{display:grid;grid-template-columns:repeat(var(--dmss-cols,3),minmax(0,1fr));gap:8px;padding:8px}
/* 1 列 = 大卡：标题放大、信息与动作常显（用户定标的「单独优化」形态）。 */
.dmss_grid.dmss_gridOne .dmss_titleText{font-size:14px;line-height:20px;font-weight:600}
.dmss_grid.dmss_gridOne .dmss_row{min-height:52px;padding:11px 13px;gap:5px}
.dmss_grid.dmss_gridOne .dmss_meta{font-size:11.5px}
.dmss_grid.dmss_gridOne .dmss_rowActions{opacity:1;justify-content:flex-end;gap:5px}
.dmss_grid.dmss_gridOne .dmss_iconBtn{width:24px;height:24px}
/* 卡片本体：标题行 + 工作区元信息两行，整块可点（打开会话）。 */
.dmss_row{box-sizing:border-box;display:flex;flex-direction:column;align-items:stretch;gap:4px;min-width:0;height:auto;margin:0;padding:9px 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.05));color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer;user-select:none;transition:border-color .14s ease-out,background-color .14s ease-out}
.dmss_row:hover{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-hover)}
/* 单击选中态：告诉用户「点到了但没跳转」，双击才会打开会话。 */
.dmss_rowActive{border-color:var(--dsw-alias-state-business-primary);box-shadow:inset 0 0 0 1px var(--dsw-alias-state-business-primary)}
.dmss_rowTitle{display:flex;align-items:center;gap:6px;min-width:0;width:100%}
.dmss_titleText{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;line-height:18px;font-weight:500}
.dmss_tag{flex:none;color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px;white-space:nowrap;font-variant-numeric:tabular-nums}
.dmss_meta{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.dmss_check{flex:none;display:inline-flex;align-items:center}
.dmss_check input{width:13px;height:13px;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer}
.dmss_tagArch{flex:none;color:var(--dsw-alias-state-warn-label,var(--dsw-alias-label-caption));font-size:10px;line-height:16px;border:1px solid currentColor;border-radius:999px;padding:0 6px;white-space:nowrap}
.dmss_batchBar{flex:none;display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 8px 10px;padding:9px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.06));box-shadow:0 6px 16px rgba(0,0,0,.10);position:relative;z-index:3}
.dmss_batchInfo{flex:0 1 auto;min-width:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;white-space:nowrap}
.dmss_openError{display:flex;align-items:center;gap:8px;margin:6px 8px 0;padding:7px 10px;border:1px solid var(--dsw-alias-state-error-primary);border-radius:10px;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.dmss_openErrorText{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dmss_openErrorClose{flex:none;border:none;background:transparent;color:inherit;cursor:pointer;font-size:14px;line-height:1;padding:0 2px}
.dmss_actBtn{height:26px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;border-radius:8px;padding:0 10px;font-size:12px;line-height:24px;white-space:nowrap}
.dmss_actBtn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dmss_actBtn:disabled{cursor:not-allowed;opacity:.5}
.dmss_btnDanger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.dmss_btnDangerSolid{background:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary);color:#fff;font-weight:600}
.dmss_btnDangerSolid:hover{background:var(--dsw-alias-state-error-primary);filter:brightness(1.08);color:#fff}
.dmss_manageHint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;padding:8px 10px 0}
.dmss_chips{display:flex;align-items:center;gap:6px;padding:8px 10px 0;flex:none;flex-wrap:wrap}
.dmss_chip{height:24px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;border-radius:999px;padding:0 10px;font-size:12px;font-weight:500;line-height:22px;white-space:nowrap}
.dmss_chip:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dmss_chipActive{background:var(--dsw-alias-state-business-primary);border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-primary)}
.dmss_search{height:24px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);border-radius:8px;padding:0 8px;font-size:12px;line-height:22px}
.dmss_search:focus{outline:none;border-color:var(--dsw-alias-state-business-primary)}
.dmss_date{height:24px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);border-radius:8px;padding:0 8px;font-size:12px;line-height:22px;flex:none}
.dmss_date:focus{outline:none;border-color:var(--dsw-alias-state-business-primary)}
.dmss_timeLabel{color:var(--dsw-alias-label-caption);font-size:12px;line-height:18px}
.dmss_timeSep{color:var(--dsw-alias-label-caption);font-size:12px;line-height:18px}
.dmss_status{color:var(--dsw-alias-label-tertiary);padding:10px 8px 8px;font-size:12px;line-height:18px}
.dmss_empty{color:var(--dsw-alias-label-tertiary);padding:10px 8px 8px;font-size:12px;line-height:18px}
.dmss_error{color:var(--dsw-alias-state-error-primary);padding:8px;font-size:12px;line-height:18px}
/* 行内动作区：hover/focus-within 显示；触屏常显。 */
.dmss_rowActions{display:flex;align-items:center;gap:3px;opacity:0;transition:opacity .12s;margin-top:2px}
.dmss_row:hover .dmss_rowActions,.dmss_row:focus-within .dmss_rowActions{opacity:1}
@media (hover:none){.dmss_rowActions{opacity:1}}
/* 移动浮层的规则在 move-picker.tsx 的 MOVE_PICKER_CSS（独立 style 标签，legacy 臂共用）。 */
.dmss_iconBtn{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border:none;border-radius:5px;background:transparent;cursor:pointer;padding:0;color:var(--dsw-alias-label-tertiary);flex:none}
.dmss_iconBtn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dmss_iconBtn:disabled{cursor:not-allowed;opacity:.4}
.dmss_uuid{font-size:10px;color:var(--dsw-alias-label-caption);cursor:default;user-select:all}
/* 分组头右侧按钮 */
.dmss_groupActions{display:flex;align-items:center;gap:4px;flex:none}
/* 置顶图钉 */
.dmss_pinnedIcon{flex:none;color:var(--dsw-alias-state-warn-label,#d97706);font-size:11px;line-height:1}
/* 就地成功/失败提示 */
.dmss_toast{display:flex;align-items:center;gap:6px;margin:4px 8px 0;padding:6px 10px;border-radius:8px;font-size:12px;line-height:18px}
.dmss_toastOk{background:rgba(22,163,74,.10);color:#15803d;border:1px solid rgba(22,163,74,.28)}
.dmss_toastErr{background:rgba(220,38,38,.10);color:#b91c1c;border:1px solid rgba(220,38,38,.28)}
.dmss_rowFav{border-left:3px solid var(--dsw-alias-state-warn-label,#d97706);background:color-mix(in srgb,var(--dsw-alias-state-warn-label,#d97706) 7%,var(--dsw-alias-bg-layer-3,rgba(127,127,127,.05)))}
.dmss_star{flex:none;border:none;background:transparent;cursor:pointer;font-size:15px;line-height:1;padding:0 3px;color:var(--dsw-alias-label-secondary)}
.dmss_starOn{color:var(--dsw-alias-state-warn-label,#d97706)}
.dmss_star:disabled{cursor:not-allowed;opacity:.55}
.dmss_filterToggle{display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;user-select:none}
.dmss_filterToggle input{width:13px;height:13px;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer}
.dmss_chip:disabled{cursor:not-allowed;opacity:.5}
`

/** 幂等注入管理台样式。 */
export function injectManageStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  if (document.querySelector('style[data-plugin-css="dsh-manage-session/manage"]') !== null) return () => {}
  const tag = document.createElement('style')
  tag.dataset.plugin = 'dsh-manage-session'
  tag.dataset.pluginCss = 'dsh-manage-session/manage'
  tag.textContent = MANAGE_CSS
  document.head.appendChild(tag)
  return () => {
    if (tag.parentNode !== null) tag.parentNode.removeChild(tag)
  }
}
