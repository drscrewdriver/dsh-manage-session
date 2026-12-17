/**
 * 收藏保护确认浮层渲染 + 管理台样式锚点单测。
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { FavoriteBatchConfirm, type FavoriteBatchConfirmProps } from '../src/client/favorite-confirm-dialog.tsx'
import { MANAGE_CSS } from '../src/client/manage-styles.ts'

function render(props: Partial<FavoriteBatchConfirmProps> = {}): string {
  return renderToStaticMarkup(createElement(FavoriteBatchConfirm, {
    title: '删除所选会话？',
    message: '所选包含 2 条收藏会话。',
    confirmLabel: '仍然删除',
    cancelLabel: '取消',
    onConfirm: () => {},
    onCancel: () => {},
    ...props,
  }))
}

describe('FavoriteBatchConfirm 渲染', () => {
  it('带 dialog / aria-modal、标题、正文与两个按钮', () => {
    const html = render()
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('删除所选会话？')
    expect(html).toContain('所选包含 2 条收藏会话。')
    expect(html).toContain('仍然删除')
    expect(html).toContain('取消')
  })

  it('detail 可选渲染；danger 决定危险按钮实心类', () => {
    expect(render()).not.toContain('删除不可撤销')
    expect(render({ detail: '删除不可撤销' })).toContain('删除不可撤销')
    expect(render()).not.toContain('dmss_btnDangerSolid')
    expect(render({ danger: true })).toContain('dmss_btnDangerSolid')
  })
})

describe('MANAGE_CSS 新增锚点', () => {
  it('收藏行高亮 / 星标 / 显示收藏开关 / 禁用 chip 规则齐全', () => {
    for (const rule of ['.dmss_rowFav{', '.dmss_star{', '.dmss_starOn{', '.dmss_star:disabled{', '.dmss_filterToggle{', '.dmss_chip:disabled{']) {
      expect(MANAGE_CSS).toContain(rule)
    }
  })

  it('原有管理台根规则仍在（样式迁出未丢失）', () => {
    expect(MANAGE_CSS).toContain('.dmss_manageRoot{')
    expect(MANAGE_CSS).toContain('.dmss_batchBar{')
  })
})
