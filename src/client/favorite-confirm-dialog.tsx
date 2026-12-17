/**
 * 收藏保护确认浮层（批量删除/归档含收藏时先确认）。
 *
 * 复用 move-picker 的遮罩/卡片类名与样式，不另起一套视觉。
 */
import { createElement, useEffect, type ReactElement } from 'react'
import { injectMovePickerStyles } from './move-picker.tsx'

/** 确认浮层 props。 */
export interface FavoriteBatchConfirmProps {
  title: string
  message: string
  detail?: string
  confirmLabel: string
  cancelLabel: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/**
 * 收藏保护确认浮层。Esc / 点遮罩 = 取消；确认后由父组件关窗。
 */
export function FavoriteBatchConfirm(props: FavoriteBatchConfirmProps): ReactElement {
  const { title, message, detail, confirmLabel, cancelLabel, danger, onConfirm, onCancel } = props
  useEffect(() => { injectMovePickerStyles() }, [])
  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onCancel() }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [onCancel])
  return createElement('div', {
    key: 'favoriteConfirmMask',
    className: 'dmss_moveMask',
    onClick: () => { onCancel() },
  }, createElement('div', {
    key: 'favoriteConfirmCard',
    className: 'dmss_moveCard',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title,
    onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation() },
  }, [
    createElement('div', { key: 'title', className: 'dmss_moveTitle' }, title),
    createElement('div', { key: 'message', className: 'dmss_moveSub' }, message),
    detail !== undefined && createElement('div', { key: 'detail', className: 'dmss_moveSub' }, detail),
    createElement('div', { key: 'actions', style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } }, [
      createElement('button', {
        key: 'cancel', type: 'button', className: 'dmss_moveCancel',
        onClick: () => { onCancel() },
      }, cancelLabel),
      createElement('button', {
        key: 'confirm', type: 'button',
        className: `dmss_actBtn${danger === true ? ' dmss_btnDangerSolid' : ''}`,
        onClick: () => { onConfirm() },
      }, confirmLabel),
    ]),
  ]))
}
