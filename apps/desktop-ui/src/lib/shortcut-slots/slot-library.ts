import type { ShortcutSlots } from '@tyco/shared'

import { moveShortcutSlot, slotList, slotsFromList } from './shortcut-slots'
import { firstFreeSlotIndex, nameFromPrompt } from './slot-prompt'

/** A named rule of a library shown in a shortcut menu */
export interface SlotLibraryItem {
  id: string
  name: string
  rule: string
}

/** Rules and the shortcut menu that shows them, by id */
export interface SlotLibrary<T extends SlotLibraryItem> {
  items: T[]
  slots: ShortcutSlots<string>
}

export function findSlotItem<T extends SlotLibraryItem>(
  items: readonly T[] | undefined,
  id: string
): T | undefined {
  return items?.find((item) => item.id === id)
}

/** The items of the menu in key order; an empty slot is `null` */
export function slotItemList<T extends SlotLibraryItem>(
  library: SlotLibrary<T> | undefined
): (T | null)[] {
  return slotList(library?.slots).map(
    (id) => (id && findSlotItem(library?.items, id)) || null
  )
}

/** The name a menu shows for an item: its name, or the start of its rule */
export function slotItemLabel(item: SlotLibraryItem): string {
  return item.name.trim() || nameFromPrompt(item.rule)
}

/** Adds `item` to the library and puts it into the slot at `index` */
export function placeNewSlotItem<
  T extends SlotLibraryItem,
  L extends SlotLibrary<T>,
>(library: L, index: number, item: T): L {
  const ids = slotList(library.slots)
  ids[index] = item.id
  return {
    ...library,
    items: [...library.items, item],
    slots: slotsFromList(ids),
  }
}

/** Takes the item of the slot at `index` off the menu; it stays in the library */
export function unassignSlotAt<
  T extends SlotLibraryItem,
  L extends SlotLibrary<T>,
>(library: L, index: number): L {
  const ids = slotList(library.slots)
  if (index < 0 || index >= ids.length) return library
  ids[index] = null
  return { ...library, slots: slotsFromList(ids) }
}

/** Moves an item to another slot of the menu */
export function moveSlotItem<
  T extends SlotLibraryItem,
  L extends SlotLibrary<T>,
>(library: L, from: number, to: number): L {
  return {
    ...library,
    slots: slotsFromList(moveShortcutSlot(slotList(library.slots), from, to)),
  }
}

export function updateSlotItem<
  T extends SlotLibraryItem,
  L extends SlotLibrary<T>,
>(library: L, id: string, patch: Partial<Omit<T, 'id'>>): L {
  return {
    ...library,
    items: library.items.map((item) =>
      item.id === id ? { ...item, ...patch } : item
    ),
  }
}

/** Whether an item has neither a name nor a rule */
export function isSlotItemEmpty(item: SlotLibraryItem): boolean {
  return !item.name.trim() && !item.rule.trim()
}

/** Whether an item has a name but no rule, so no menu shows it */
export function isSlotItemWithoutRule(item: SlotLibraryItem): boolean {
  return Boolean(item.name.trim()) && !item.rule.trim()
}

/** Removes the item `itemId` from the library and clears any slot pointing to it */
export function removeSlotItemById<
  T extends SlotLibraryItem,
  L extends SlotLibrary<T>,
>(library: L, itemId: string): L {
  return {
    ...library,
    items: library.items.filter((item) => item.id !== itemId),
    slots: Object.fromEntries(
      Object.entries(library.slots).filter(([, id]) => id !== itemId)
    ),
  }
}

/** Items in the library that are not assigned to any shortcut slot */
export function unslottedSlotItems<T extends SlotLibraryItem>(
  library: SlotLibrary<T> | undefined
): T[] {
  if (!library) return []
  const slotted = new Set(
    Object.values(library.slots).filter((id): id is string => Boolean(id))
  )
  return library.items.filter((item) => !slotted.has(item.id))
}

/** Places `itemId` into the first free shortcut slot, if any */
export function assignSlotItemToFreeSlot<
  T extends SlotLibraryItem,
  L extends SlotLibrary<T>,
>(library: L, itemId: string): L {
  if (!findSlotItem(library.items, itemId)) return library
  if (Object.values(library.slots).includes(itemId)) return library
  const index = firstFreeSlotIndex(library.slots)
  if (index < 0) return library
  const ids = slotList(library.slots)
  ids[index] = itemId
  return { ...library, slots: slotsFromList(ids) }
}
