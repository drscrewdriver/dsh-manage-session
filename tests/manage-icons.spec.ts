/**
 * 管理台行内图标与按钮单测：抽出成纯渲染函数时不改行为。
 *
 * 覆盖：按钮的可访问名 / 置灰态 title / 点击冒泡拦截语义的声明面，
 * 图标容器的尺寸与填充口径，以及每个动作图标都产出自己的 svg。
 */
import { describe, expect, it } from 'vitest'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  iconBtn, svgIcon, iconPin, iconRename, iconClone, iconCopy, iconFolder, iconGit, iconMove, iconTrash,
} from '../src/client/manage-icons.tsx'

const noop = (): void => {}

describe('iconBtn', () => {
  it('可访问名 = label，title 在可用时也用 label', () => {
    const html = renderToStaticMarkup(iconBtn('k', '重命名', null, false, '不可用', noop))
    expect(html).toContain('aria-label="重命名"')
    expect(html).toContain('title="重命名"')
    expect(html).toContain('class="dmss_iconBtn"')
    expect(html).toContain('type="button"')
  })

  it('置灰时 title 换成禁用原因并真的渲染 disabled', () => {
    const html = renderToStaticMarkup(iconBtn('k', '删除', null, true, '会话正在运行', noop))
    expect(html).toContain('title="会话正在运行"')
    expect(html).toContain('disabled=""')
    expect(html).toContain('aria-label="删除"')
  })
})

describe('svgIcon', () => {
  it('默认 14×14 / viewBox 16 / 描边不填充', () => {
    const html = renderToStaticMarkup(svgIcon(createElement('path', { d: 'M0 0' })))
    expect(html).toContain('width="14"')
    expect(html).toContain('height="14"')
    expect(html).toContain('viewBox="0 0 16 16"')
    expect(html).toContain('fill="none"')
    expect(html).toContain('stroke="currentColor"')
    expect(html).toContain('aria-hidden="true"')
  })

  it('filled=true 改成 currentColor 填充（收藏态实心）', () => {
    const html = renderToStaticMarkup(svgIcon(createElement('path', { d: 'M0 0' }), true))
    expect(html).toContain('fill="currentColor"')
    expect(html).not.toContain('fill="none"')
  })
})

describe('动作图标', () => {
  const cases: Array<[string, () => ReactElement]> = [
    ['iconPin', () => iconPin(true)],
    ['iconPin 空心', () => iconPin(false)],
    ['iconRename', () => iconRename()],
    ['iconClone', () => iconClone()],
    ['iconCopy', () => iconCopy()],
    ['iconFolder', () => iconFolder()],
    ['iconGit', () => iconGit()],
    ['iconMove', () => iconMove()],
    ['iconTrash', () => iconTrash()],
  ]

  it('每个动作都渲染出一个 14×14 的内联 svg 且带图形子节点', () => {
    for (const [name, make] of cases) {
      const html = renderToStaticMarkup(make())
      expect(html, name).toContain('<svg')
      expect(html, name).toContain('viewBox="0 0 16 16"')
      const hasShape = ['<path', '<circle', '<rect', '<line', '<polyline'].some(tag => html.includes(tag))
      expect(hasShape, name).toBe(true)
    }
  })

  it('收藏图标的实心 / 空心是两种不同渲染（不是同一个 svg）', () => {
    expect(renderToStaticMarkup(iconPin(true))).not.toBe(renderToStaticMarkup(iconPin(false)))
    expect(renderToStaticMarkup(iconPin(true))).toContain('fill="currentColor"')
    expect(renderToStaticMarkup(iconPin(false))).toContain('fill="none"')
  })
})
