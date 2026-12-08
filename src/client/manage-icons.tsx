/**
 * 管理台行内动作的图标与按钮（从 `manage.tsx` 抽出）。
 *
 * 抽出的原因只有一个：`manage.tsx` 逼近 AGENTS.md 硬规 1 的 1000 行上限
 * （移动浮层抽走后仍需再减负）。这里全是无状态纯渲染函数，抽走不影响行为。
 */
import { createElement, type ReactElement } from 'react'

/** 行内动作小图标按钮通用渲染函数。 */
export function iconBtn(
  key: string, label: string, svg: React.ReactNode, disabled: boolean, disabledTitle: string,
  onClick: (e: React.MouseEvent) => void,
): React.ReactElement {
  return createElement('button', {
    key,
    type: 'button',
    className: 'dmss_iconBtn',
    'aria-label': label,
    title: disabled ? disabledTitle : label,
    disabled,
    onClick: (e: React.MouseEvent) => { e.stopPropagation(); onClick(e) },
    onDoubleClick: (e: React.MouseEvent) => { e.stopPropagation() },
  }, svg)
}

/** 单色 SVG 动作图标容器（stroke:currentColor，随主题）。 */
export function svgIcon(children: React.ReactNode, filled = false): ReactElement {
  return createElement('svg', {
    width: 14, height: 14, viewBox: '0 0 16 16',
    fill: filled ? 'currentColor' : 'none',
    stroke: 'currentColor', strokeWidth: 1.5,
    strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  }, children)
}

export function iconPin(filled: boolean): ReactElement {
  return svgIcon(createElement('path', { d: 'M8 2.5l3.5 3.5-2 1 1 4.5L8 9.7l-2.5 2.3 1-4.5-2-1z' }), filled)
}
export function iconRename(): ReactElement {
  return svgIcon(createElement('path', { d: 'M11 2.5l2.5 2.5L6 12.5 3 13.5l1-3z' }))
}
export function iconClone(): ReactElement {
  return svgIcon([
    createElement('circle', { cx: 4.5, cy: 4, r: 1.6, key: 'a' }),
    createElement('circle', { cx: 4.5, cy: 12, r: 1.6, key: 'b' }),
    createElement('circle', { cx: 11.5, cy: 8, r: 1.6, key: 'c' }),
    createElement('path', { d: 'M4.5 5.6v4.8M6.1 4h2.4a1.5 1.5 0 011.5 1.5v.9', key: 'd' }),
  ])
}
export function iconCopy(): ReactElement {
  return svgIcon([
    createElement('rect', { x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.5, key: 'a' }),
    createElement('path', { d: 'M10.5 3.5h-8v8', key: 'b' }),
  ])
}
export function iconFolder(): ReactElement {
  return svgIcon(createElement('path', { d: 'M2 4.5h4l1.2 1.4H14V12H2z' }))
}
export function iconGit(): ReactElement {
  return svgIcon([
    createElement('circle', { cx: 5, cy: 4, r: 1.5, key: 'a' }),
    createElement('circle', { cx: 5, cy: 12, r: 1.5, key: 'b' }),
    createElement('circle', { cx: 11, cy: 8, r: 1.5, key: 'c' }),
    createElement('path', { d: 'M5 5.5v5M6.5 4H9a1.5 1.5 0 011.5 1.5v1', key: 'd' }),
  ])
}
/** 移动到工区：文件夹 + 右箭头。 */
export function iconMove(): ReactElement {
  return svgIcon([
    createElement('path', { d: 'M2 4.5h4l1.2 1.4H14V12H2z', key: 'a' }),
    createElement('path', { d: 'M6.5 8.4h3.4M8.6 7l1.4 1.4-1.4 1.4', key: 'b' }),
  ])
}
/** 删除：垃圾桶。 */
export function iconTrash(): ReactElement {
  return svgIcon([
    createElement('path', { d: 'M3 4.5h10M6.5 4.5V3h3v1.5', key: 'a' }),
    createElement('path', { d: 'M4.5 4.5l.7 8h5.6l.7-8', key: 'b' }),
  ])
}
