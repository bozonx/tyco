import { describe, expect, it } from 'vitest'

import {
  assignSlotItemToFreeSlot,
  isSlotItemEmpty,
  isSlotItemWithoutRule,
  removeSlotItemById,
  slotItemLabel,
  unassignSlotAt,
  unslottedSlotItems,
  type SlotLibrary,
  type SlotLibraryItem,
} from './slot-library'

const library = (
  items: SlotLibraryItem[],
  slots: SlotLibrary<SlotLibraryItem>['slots'] = {}
): SlotLibrary<SlotLibraryItem> => ({ items, slots })

const item = (id: string, rule: string, name = ''): SlotLibraryItem => ({
  id,
  name,
  rule,
})

describe('slotItemLabel', () => {
  it('falls back to the rule when the name is empty', () => {
    expect(slotItemLabel(item('x', 'Make it formal'))).toBe('Make it formal')
    expect(slotItemLabel(item('x', 'Rule', 'Name'))).toBe('Name')
  })
})

describe('removeSlotItemById', () => {
  it('removes the item and clears any slot pointing to it', () => {
    const lib = library([item('a', 'R1'), item('b', 'R2')], { q: 'a', w: 'b' })
    expect(removeSlotItemById(lib, 'a')).toEqual({
      items: [item('b', 'R2')],
      slots: { w: 'b' },
    })
  })
})

describe('unslottedSlotItems and assignSlotItemToFreeSlot', () => {
  it('returns items not assigned to any slot and assigns to the first free slot', () => {
    const lib = library([item('a', 'R1'), item('b', 'R2')], { q: 'a' })
    expect(unslottedSlotItems(lib)).toEqual([item('b', 'R2')])
    const assigned = assignSlotItemToFreeSlot(lib, 'b')
    expect(assigned.slots).toEqual({ q: 'a', w: 'b' })
    expect(unslottedSlotItems(assigned)).toEqual([])
  })
})

describe('unassignSlotAt', () => {
  it('clears the slot and keeps the item in the library', () => {
    const lib = library([item('a', 'R1'), item('b', 'R2')], { q: 'a', w: 'b' })
    const result = unassignSlotAt(lib, 0)
    expect(result.items).toEqual(lib.items)
    expect(result.slots).toEqual({ w: 'b' })
    expect(unslottedSlotItems(result)).toEqual([item('a', 'R1')])
    expect(unassignSlotAt(lib, 99)).toBe(lib)
  })
})

describe('isSlotItemEmpty and isSlotItemWithoutRule', () => {
  it('tells an empty item from a named one without a rule', () => {
    expect(isSlotItemEmpty(item('a', ' ', ' '))).toBe(true)
    expect(isSlotItemEmpty(item('a', '', 'Name'))).toBe(false)
    expect(isSlotItemWithoutRule(item('a', ' ', 'Name'))).toBe(true)
    expect(isSlotItemWithoutRule(item('a', 'Rule', 'Name'))).toBe(false)
    expect(isSlotItemWithoutRule(item('a', '', ''))).toBe(false)
  })
})
