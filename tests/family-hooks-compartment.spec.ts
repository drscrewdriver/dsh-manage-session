/**
 * 家族节注入舱的源码结构钉（dsh-manage-session#2 根因修复）。
 *
 * 两处根因同批钉死：
 * 1) 宿主把 inject 面的保留舱 `hooks` 按设计剥离、重绑成 `useTabs` prop——组件直读
 *    `props.hooks.tabs` 必得 undefined 并崩（面板空白），故必须读 useTabs 舱；
 * 2) 接管注册裸调 `slots.register` 不进触发管线，`entry.inject` 不解 → 注入面为空，
 *    必须包进 `slots.inject('settings.section', …)` 闸门。
 *
 * StewardFamilySection 未导出（客户端包导出面纪律），沿用本仓既有源码钉范式
 * （tests/family-own-inline.spec.ts 同款）：谁把旧写法接回来这里立刻红。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const SRC = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')

describe('manage-session 家族节注入舱', () => {
  it('读宿主绑定的 useTabs 舱，不再直读 props.hooks.tabs', () => {
    expect(SRC).toMatch(/props\.useTabs !== undefined \? props\.useTabs\(value => value\)/)
    expect(SRC).toMatch(/props\.hooks\?\.tabs/)
    expect(SRC).not.toMatch(/useSyncExternalStore\(props\.hooks\.tabs/)
  })

  it('接管注册走 slots.inject 闸门，保留舱形态不变', () => {
    expect(SRC).toMatch(/slots\.inject\('settings\.section'/)
    expect(SRC).toMatch(/hooks: \{ tabs: familyTabsHooks \}/)
  })
})
