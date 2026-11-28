/**
 * deleteEntryVisible 四组合单测（checklist C8 / task_5）：锁死 F3 双开关语义——
 * 只有 directDelete=true 且 historyFiles!==false 才出现删除入口；
 * 任一切片关掉一律隐藏（尤其 directDelete=true + historyFiles=false 这条真实 bug 路径）。
 */
import { describe, expect, it } from 'vitest'
import { deleteEntryVisible } from '../src/client/delete-visibility.ts'

describe('deleteEntryVisible（F3 双开关真值表）', () => {
  it('directDelete=true 且 historyFiles=true → 出现', () => {
    expect(deleteEntryVisible({ directDelete: true, historyFiles: true })).toBe(true)
  })
  it('directDelete=true 但 historyFiles=false → 隐藏（修 F3 核心用例）', () => {
    expect(deleteEntryVisible({ directDelete: true, historyFiles: false })).toBe(false)
  })
  it('directDelete=false + historyFiles=true → 隐藏', () => {
    expect(deleteEntryVisible({ directDelete: false, historyFiles: true })).toBe(false)
  })
  it('directDelete=false + historyFiles=false → 隐藏', () => {
    expect(deleteEntryVisible({ directDelete: false, historyFiles: false })).toBe(false)
  })
})
