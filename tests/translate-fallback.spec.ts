/**
 * `locales.ts` 的 translate 回退口径：宿主 `t` 返回**原始 key** 时不能当翻译成功。
 *
 * 事故背景（2.1.3-rc.0 实机）：宿主 locale 对未注册的键原样返回 key，而旧实现
 * 「t 有返回值就采信」，于是「…」菜单的移动行渲染成 `move.menuLabel`、浮层按钮
 * 渲染成 `move.close`。本套锁三档回退：活译 → 内置 zh → key 本身。
 */
import { describe, expect, it } from 'vitest'
import { translate, zh, type LocaleKey } from '../src/client/locales.ts'

const KEY = 'menu.deleteSession' as LocaleKey

describe('translate 回退口径', () => {
  it('宿主返回原始 key（未注册该键）→ 回退内置 zh，不露键名', () => {
    const t = (key: LocaleKey): string => key
    expect(translate(t, KEY)).toBe(zh[KEY])
    expect(translate(t, KEY)).not.toBe(KEY)
  })

  it('宿主返回空串 → 回退内置 zh', () => {
    expect(translate(() => '', KEY)).toBe(zh[KEY])
  })

  it('宿主抛异常 → 回退内置 zh', () => {
    expect(translate(() => { throw new Error('boom') }, KEY)).toBe(zh[KEY])
  })

  it('宿主给出真译文时以宿主为准（活 locale 优先）', () => {
    expect(translate(() => 'Delete session', KEY)).toBe('Delete session')
  })

  it('无译器时走内置 zh', () => {
    expect(translate(undefined, KEY)).toBe(zh[KEY])
  })

  it('回退路径仍做 {param} 插值', () => {
    const withParam = Object.keys(zh).find(k => (zh[k as LocaleKey] as string).includes('{n}')) as LocaleKey
    expect(withParam).toBeDefined()
    const out = translate((k) => k, withParam, { n: 7 })
    expect(out).toContain('7')
  })
})
