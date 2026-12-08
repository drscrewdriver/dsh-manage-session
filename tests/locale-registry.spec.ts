/**
 * 注册字典必须是「两份字典的并集」（2.1.3-rc.0 实机回归：菜单显示原始键名）。
 *
 * 事故：宿主 `locale.register(ns, dicts)` 一个 NS 只认最后一次注册的字典。此前只注册
 * `locales.ts`，而移动动作的 `move.*` 键只存在于 `manage-locales.ts`；宿主 `t` 对缺键
 * **原样返回 key**，于是「…」菜单的移动行渲染成 `move.menuLabel`、浮层按钮渲染成
 * `move.close`。
 *
 * 本套锁「注册面覆盖两份字典的键集」：把 `index.ts` 改回只注册 `dictionaries` 时变红。
 */
import { describe, expect, it } from 'vitest'
import { registeredDictionaries } from '../src/client/locale-registry.ts'
import { dictionaries as hostDicts } from '../src/client/locales.ts'
import { dictionaries as manageDicts } from '../src/client/manage-locales.ts'

describe('locale-registry（注册字典 = 两份字典的并集）', () => {
  it('每个语言的注册字典都覆盖宿主字典的全部键', () => {
    for (const [locale, dict] of Object.entries(hostDicts)) {
      const reg = registeredDictionaries[locale]
      expect(reg, `注册字典缺语言 ${locale}`).toBeDefined()
      for (const key of Object.keys(dict)) {
        expect(reg, `${locale} 注册字典缺宿主键 ${key}`).toHaveProperty([key])
      }
    }
  })

  it('每个语言的注册字典都覆盖管理台字典的全部键', () => {
    for (const [locale, dict] of Object.entries(manageDicts)) {
      const reg = registeredDictionaries[locale]
      expect(reg, `注册字典缺语言 ${locale}`).toBeDefined()
      for (const key of Object.keys(dict)) {
        expect(reg, `${locale} 注册字典缺管理台键 ${key}`).toHaveProperty([key])
      }
    }
  })

  it('菜单与批量移动消费的 move.* 键在每种语言里都查得到（不是原始键名）', () => {
    const required = ['move.menuLabel', 'move.close', 'move.submenuEmpty', 'move.batch', 'move.done.partial']
    for (const locale of Object.keys(registeredDictionaries)) {
      for (const key of required) {
        const value = registeredDictionaries[locale]?.[key]
        expect(typeof value, `${locale} 缺 ${key}`).toBe('string')
        expect(value, `${locale} 的 ${key} 仍是原始键名`).not.toBe(key)
        expect((value ?? '').length, `${locale} 的 ${key} 是空串`).toBeGreaterThan(0)
      }
    }
  })

  it('同名键以宿主字典为准（合并不改写现有界面文案）', () => {
    for (const [locale, dict] of Object.entries(hostDicts)) {
      const reg = registeredDictionaries[locale]
      for (const [key, value] of Object.entries(dict)) {
        expect(reg?.[key], `${locale}.${key} 被合并覆盖了`).toBe(value)
      }
    }
  })
})
