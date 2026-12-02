import { describe, expect, it } from 'vitest'

import {
  assignSlotItemToFreeSlot,
  removeSlotItemById,
  slotItemLabel,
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
