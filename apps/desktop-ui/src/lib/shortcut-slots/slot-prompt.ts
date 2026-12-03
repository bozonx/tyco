import { SHORTCUT_SLOT_KEYS, type ShortcutSlotKey } from '@tyco/shared'

const NAME_LIMIT = 32

/** A stable id for a library entry that can be created on any device. */
export function createLibraryItemId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`
}

/** A short name of an item saved from an own request: its first line, cut */
export function nameFromPrompt(prompt: string): string {
  const firstLine = prompt.trim().split('\n')[0]?.trim() ?? ''
  if (firstLine.length <= NAME_LIMIT) return firstLine
  return `${firstLine.slice(0, NAME_LIMIT - 1).trimEnd()}…`
}

/** The index of the first empty shortcut slot, or -1 when all are taken */
export function firstFreeSlotIndex(
  slots: Partial<Record<ShortcutSlotKey, unknown>>
): number {
  return SHORTCUT_SLOT_KEYS.findIndex((key) => !slots[key])
}
