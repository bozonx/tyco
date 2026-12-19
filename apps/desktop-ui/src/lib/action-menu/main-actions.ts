import {
  DEFAULT_ACTION_PAGES,
  PROFILE_ACTION_KINDS,
  SHORTCUT_SLOT_KEYS,
  STANDARD_ACTION_IDS,
  type MainActionConfig,
  type ProfileActionKind,
  type ShortcutSlots,
  type StandardActionId,
  type UserConfig,
} from '@tyco/shared'

import { isDialogAvailable } from '../app/development-features'
import { isPluginVisible } from '../plugins/development-plugins'
import { slotList } from '../shortcut-slots/shortcut-slots'

function isValidActionSlot(slot: unknown): slot is MainActionConfig {
  if (!slot || typeof slot !== 'object') return false
  const item = slot as Record<string, unknown>
  if (item.type === 'standard') {
    return (
      typeof item.actionId === 'string' &&
      STANDARD_ACTION_IDS.includes(item.actionId as StandardActionId)
    )
  }
  if (item.type === 'plugin') {
    return typeof item.actionId === 'string' && item.actionId.trim().length > 0
  }
  if (item.type === 'command') {
    return (
      typeof item.commandId === 'string' && item.commandId.trim().length > 0
    )
  }
  if (item.type === 'transformation') {
    return (
      typeof item.transformationId === 'string' &&
      item.transformationId.trim().length > 0
    )
  }
  if (item.type === 'styling') {
    return (
      typeof item.stylingId === 'string' && item.stylingId.trim().length > 0
    )
  }
  if (item.type === 'chatPrompt') {
    return typeof item.promptId === 'string' && item.promptId.trim().length > 0
  }
  if (item.type === 'translation') {
    return typeof item.language === 'string' && item.language.trim().length > 0
  }
  if (item.type === 'profileChat') {
    return (
      typeof item.profileId === 'string' && item.profileId.trim().length > 0
    )
  }
  if (item.type === 'profile') {
    return (
      typeof item.profileId === 'string' &&
      item.profileId.trim().length > 0 &&
      typeof item.action === 'string' &&
      PROFILE_ACTION_KINDS.includes(item.action as ProfileActionKind)
    )
  }
  if (item.type === 'actionPage') {
    return (
      typeof item.pageIndex === 'number' &&
      Number.isInteger(item.pageIndex) &&
      item.pageIndex >= 0
    )
  }
  return false
}

function normalizeSlot(slot: unknown): MainActionConfig | null {
  if (!slot || typeof slot !== 'object') return null
  const item = slot as Record<string, unknown>
  if (
    item.type === 'standard' &&
    item.actionId === 'voiceCommandsWithoutContext'
  ) {
    return { type: 'standard', actionId: 'voiceCommands' }
  }
  if (item.type === 'standard' && item.actionId === 'askInChat') {
    return { type: 'standard', actionId: 'askInCurrentChat' }
  }
  if (!isValidActionSlot(slot)) return null
  return slot
}

/** The items of the action menu grid in key order; an empty slot is `null` */
export function normalizeMainActions(
  value: unknown
): (MainActionConfig | null)[] {
  if (value === undefined) {
    return slotList(DEFAULT_ACTION_PAGES[0]?.slots ?? {})
  }
  if (!value || typeof value !== 'object') {
    return slotList({})
  }
  const filtered: ShortcutSlots<MainActionConfig> = {}
  for (const [key, slot] of Object.entries(value as Record<string, unknown>)) {
    if (
      SHORTCUT_SLOT_KEYS.includes(key as (typeof SHORTCUT_SLOT_KEYS)[number])
    ) {
      const normalized = normalizeSlot(slot)
      if (normalized) {
        filtered[key as (typeof SHORTCUT_SLOT_KEYS)[number]] = normalized
      }
    }
  }
  return slotList(filtered)
}

export function isMainActionVisible(
  action: MainActionConfig,
  config: Pick<UserConfig, 'isInDevelopment' | 'dialog' | 'chatPrompts'>
): boolean {
  switch (action.type) {
    case 'plugin':
      return isPluginVisible(
        action.actionId.split(':')[0],
        config.isInDevelopment
      )
    case 'standard':
      switch (action.actionId) {
        case 'openDialog':
          return isDialogAvailable(config)
        case 'voiceCommands':
          return Boolean(config.isInDevelopment)
        default:
          return true
      }
    case 'command':
    case 'profile':
    case 'profileChat':
      return Boolean(config.isInDevelopment)
    case 'chatPrompt':
      return (
        Boolean(config.isInDevelopment) ||
        !config.chatPrompts.items.find(
          (prompt) => prompt.id === action.promptId
        )?.profileId
      )
    default:
      return true
  }
}
