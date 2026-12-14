/**
 * 工作区选择浮层单测：无状态组件的渲染口径（行 / 置灰 / 空表 / 定位）
 * 与样式幂等注入的「无 document 环境」兜底。
 *
 * 交互（点行 / 点遮罩 / 点卡片不关）属真机目视，不在本套件。
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  MOVE_PICKER_CSS, injectMovePickerStyles, MovePickerOverlay,
  type MovePickerOverlayProps, type WorkspaceRowLike,
} from '../src/client/move-picker.tsx'

const ROWS: WorkspaceRowLike[] = [
  { id: 'w-1', title: '源工区', path: 'E:/test/ws-src' },
  { id: 'w-2', title: '目标工区', path: 'E:/test/ws-dst' },
]

function render(props: Partial<MovePickerOverlayProps> = {}): string {
  return renderToStaticMarkup(createElement(MovePickerOverlay, {
    title: '移动到工作区',
    subtitle: '会话标题',
    rows: ROWS,
    onPick: () => {},
    onCancel: () => {},
    cancelLabel: '取消',
    ...props,
  }))
}

const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1

describe('MOVE_PICKER_CSS', () => {
  it('自带遮罩 / 卡片 / 行 / 置灰 / 取消规则（legacy 臂不依赖管理台样式）', () => {
    expect(MOVE_PICKER_CSS).toContain('.dmss_moveMask{')
    expect(MOVE_PICKER_CSS).toContain('.dmss_moveCard{')
    expect(MOVE_PICKER_CSS).toContain('.dmss_moveRow:disabled')
    expect(MOVE_PICKER_CSS).toContain('.dmss_moveCancel{')
  })

  it('固定定位是遮罩上的独立修饰类，不替换 absolute 基础类', () => {
    expect(MOVE_PICKER_CSS).toContain('.dmss_moveMaskFixed{position:fixed')
    expect(MOVE_PICKER_CSS.indexOf('.dmss_moveMask{')).toBeLessThan(MOVE_PICKER_CSS.indexOf('.dmss_moveMaskFixed{'))
  })
})

describe('injectMovePickerStyles', () => {
  it('无 document 环境返回清理函数且不抛错（SSR / 纯 node 单测）', () => {
    expect(typeof document).toBe('undefined')
    const dispose = injectMovePickerStyles()
    expect(typeof dispose).toBe('function')
    expect(() => dispose()).not.toThrow()
  })
})

describe('MovePickerOverlay 渲染', () => {
  it('标题 / 副标题 / 每行「标题 + 路径」/ 取消文案都渲染出来', () => {
    const html = render()
    expect(html).toContain('移动到工作区')
    expect(html).toContain('会话标题')
    expect(count(html, 'class="dmss_moveRow"')).toBe(2)
    expect(html).toContain('>源工区<')
    expect(html).toContain('E:/test/ws-dst')
    expect(html).toContain('>取消<')
  })

  it('isDisabled 命中的行渲染成 disabled，其余行可点', () => {
    const html = render({ isDisabled: row => row.id === 'w-1' })
    const rowTags = [...html.matchAll(/<button[^>]*class="dmss_moveRow"[^>]*>/g)].map(m => m[0])
    expect(rowTags).toHaveLength(2)
    expect(rowTags[0]).toContain('disabled')
    expect(rowTags[1]).not.toContain('disabled')
  })

  it('缺省 isDisabled → 一行都不置灰（批量移动可能有的在、有的不在）', () => {
    const html = render()
    expect(html).not.toContain('disabled=""')
    expect(count(html, 'class="dmss_moveRow"')).toBe(2)
  })

  it('空表 + 给了 emptyLabel → 只出空提示，不出行', () => {
    const html = render({ rows: [], emptyLabel: '没有可用的工作区' })
    expect(html).toContain('没有可用的工作区')
    expect(html).not.toContain('dmss_moveRow')
  })

  it('空表 + 没给 emptyLabel → 空列表（不出空提示）', () => {
    const html = render({ rows: [] })
    expect(html).not.toContain('dmss_moveEmpty')
    expect(html).toContain('dmss_moveList')
  })

  it('position=fixed → 遮罩多挂固定定位修饰类；缺省仍是 absolute', () => {
    expect(render({ position: 'fixed' })).toContain('dmss_moveMask dmss_moveMaskFixed')
    expect(render()).toContain('class="dmss_moveMask"')
  })
})
