/**
 * 工作区选择浮层（共用组件）。
 *
 * 两条入口共用同一份浮层与同一份样式：
 *  - 管理台行内「移动」按钮 + 批量条「移动到工作区」（`manage.tsx`）；
 *  - legacy 会话菜单席位行（0.1.7–0.2.1，`session-menu.tsx`）——那条线拿不到宿主的
 *    原生子菜单能力，只能点开浮层选目标。
 *
 * 组件本身**无状态**：目标工区表、置灰判定、选中后的执行全由调用方给。
 * 这样单条移动与批量移动只是 `isDisabled` 与 `onPick` 的差别，不需要两套状态机
 * （spec §B 决策记录）。
 *
 * 样式自带幂等注入（独立 style 标签 + 独立 id）：legacy 臂不在管理台 React 根下，
 * 依赖管理台的 `<style>` 会整块无样式。
 */
import { createElement, useEffect, type ReactElement } from 'react'

/** 目标工区行（与 host `session-workspaces-list` 的 items 同形）。 */
export interface WorkspaceRowLike {
  id: string
  title: string
  path: string
}

/** 本组件样式串（幂等注入用；manage.tsx 不再持有这些规则）。 */
export const MOVE_PICKER_CSS = `
.dmss_moveMask{position:absolute;inset:0;background:rgba(0,0,0,.28);display:flex;align-items:center;justify-content:center;z-index:20}
.dmss_moveMaskFixed{position:fixed;z-index:2147483000}
.dmss_moveCard{min-width:320px;max-width:min(520px,92%);max-height:70%;display:flex;flex-direction:column;gap:8px;padding:14px 16px;border-radius:14px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);box-shadow:0 18px 48px rgba(0,0,0,.28)}
.dmss_moveTitle{font-size:13px;font-weight:600;line-height:20px}
.dmss_moveSub{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);word-break:break-all}
.dmss_moveList{display:flex;flex-direction:column;gap:6px;overflow:auto;min-height:0;padding:2px}
.dmss_moveRow{display:flex;flex-direction:column;gap:2px;text-align:left;padding:8px 10px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:inherit;cursor:pointer;font:inherit}
.dmss_moveRow:hover{border-color:var(--dsw-alias-state-business-primary)}
.dmss_moveRow:disabled{opacity:.45;cursor:not-allowed}
.dmss_moveRowTitle{font-size:12px;line-height:18px;font-weight:500}
.dmss_moveRowPath{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary);word-break:break-all}
.dmss_moveCancel{align-self:flex-end;height:26px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:inherit;cursor:pointer;border-radius:8px;padding:0 12px;font-size:12px}
.dmss_moveEmpty{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);padding:6px 2px}
`

/** 样式标签 id（独立于管理台样式，避免同 id 被幂等闸吞掉）。 */
const STYLE_ID = 'dsh-manage-session-move-picker'

/**
 * 幂等注入浮层样式（每个 React 根各注入一次即可）。
 * @returns 清理函数（本组件不主动卸载样式：多入口共享，卸载时机不可判定）。
 */
export function injectMovePickerStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  if (document.getElementById(STYLE_ID) !== null) return () => {}
  const tag = document.createElement('style')
  tag.id = STYLE_ID
  tag.dataset.plugin = 'dsh-manage-session'
  tag.textContent = MOVE_PICKER_CSS
  document.head.appendChild(tag)
  return () => {}
}

/** 浮层 props。 */
export interface MovePickerOverlayProps {
  /** 浮层主标题（如「移动到工作区」）。 */
  title: string
  /** 副标题：单条传会话标题，批量传「已选 N 个」。 */
  subtitle: string
  /** 目标工区表。 */
  rows: readonly WorkspaceRowLike[]
  /**
   * 该行是否置灰。
   * 单条移动传「当前所在工区」，批量移动传 `() => false`——集合里可能有的在、有的不在，
   * 置灰会误伤（spec §B）。
   */
  isDisabled?: (row: WorkspaceRowLike) => boolean
  /** 选中一个目标工区。 */
  onPick: (row: WorkspaceRowLike) => void
  /** 取消（点遮罩 / 点取消按钮）。 */
  onCancel: () => void
  /** 取消按钮文案。 */
  cancelLabel: string
  /** 工区表为空时的提示（缺省不渲染列表）。 */
  emptyLabel?: string
  /**
   * 遮罩定位：管理台在面板内用 `absolute`（保持既有视觉），
   * legacy 菜单行在侧栏弹出，需 `fixed` 覆盖整屏（菜单容器会裁剪 absolute）。
   */
  position?: 'absolute' | 'fixed'
}

/**
 * 工作区选择浮层。
 * @param props - 见 {@link MovePickerOverlayProps}。
 * @returns 遮罩 + 卡片。
 */
export function MovePickerOverlay(props: MovePickerOverlayProps): ReactElement {
  const { title, subtitle, rows, isDisabled, onPick, onCancel, cancelLabel, emptyLabel } = props
  useEffect(() => { injectMovePickerStyles() }, [])
  const maskClass = props.position === 'fixed' ? 'dmss_moveMask dmss_moveMaskFixed' : 'dmss_moveMask'
  return createElement('div', {
    key: 'moveMask',
    className: maskClass,
    // 点遮罩关闭；点卡片不关（stopPropagation）
    onClick: () => { onCancel() },
  }, createElement('div', {
    key: 'moveCard',
    className: 'dmss_moveCard',
    onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation() },
  }, [
    createElement('div', { key: 'title', className: 'dmss_moveTitle' }, title),
    createElement('div', { key: 'sub', className: 'dmss_moveSub' }, subtitle),
    createElement('div', { key: 'list', className: 'dmss_moveList' },
      rows.length === 0 && emptyLabel !== undefined
        ? [createElement('div', { key: 'empty', className: 'dmss_moveEmpty' }, emptyLabel)]
        : rows.map(row => createElement('button', {
          key: row.id,
          type: 'button',
          className: 'dmss_moveRow',
          // 已在该工区就不给点（移过去等于不动）
          disabled: isDisabled?.(row) === true,
          onClick: () => { onPick(row) },
        }, [
          createElement('span', { key: 't', className: 'dmss_moveRowTitle' }, row.title),
          createElement('span', { key: 'p', className: 'dmss_moveRowPath' }, row.path),
        ]))),
    createElement('button', {
      key: 'cancel', type: 'button', className: 'dmss_moveCancel',
      onClick: () => { onCancel() },
    }, cancelLabel),
  ]))
}
