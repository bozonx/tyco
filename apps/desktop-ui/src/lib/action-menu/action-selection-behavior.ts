import {
  type CommandConfig,
  type MainActionConfig,
  commandTakesSelection,
} from '@tyco/shared'

import { commandTakesText } from '../commands/command-runtime'
import type { OperationLookup } from '../operations/operation-types'

export interface ActionSelectionBehavior {
  /** Whether the user cannot toggle the switch in the settings */
  disabled: boolean
  /**
   * If locked, the forced value; if null, the slot config's takesSelection
   * value applies
   */
  forcedValue: boolean | null
}

const LOCKED_TRUE_STANDARD_ACTIONS = new Set([
  'correction',
  'directCorrection',
  'translationMenu',
  'transformationMenu',
  'stylingMenu',
  'insertIntoWindow',
  'copyToClipboard',
])

const LOCKED_FALSE_STANDARD_ACTIONS = new Set([
  'screenshotToCurrentChat',
  'screenshotQuickAiRequest',
  'voiceScreenshotQuickAiRequest',
  'voiceCommands',
  'favoritesMenu',
  'openHistory',
  'openSettings',
  'openEditor',
  'openDialog',
  'listen',
])

export function resolveActionSelectionBehavior(
  action: MainActionConfig | null | undefined,
  commands?: readonly CommandConfig[],
  operations?: OperationLookup
): ActionSelectionBehavior {
  if (!action) {
    return { disabled: true, forcedValue: true }
  }

  switch (action.type) {
    case 'translation':
    case 'transformation':
    case 'styling':
      return { disabled: true, forcedValue: true }

    case 'profile':
      if (
        action.action === 'screenshotQuickAiRequest' ||
        action.action === 'voiceScreenshotQuickAiRequest'
      ) {
        return { disabled: true, forcedValue: false }
      }
      return { disabled: false, forcedValue: null }

    case 'profileChat':
    case 'chatPrompt':
    case 'actionPage':
      return { disabled: false, forcedValue: null }

    case 'standard':
      if (LOCKED_TRUE_STANDARD_ACTIONS.has(action.actionId)) {
        return { disabled: true, forcedValue: true }
      }
      if (LOCKED_FALSE_STANDARD_ACTIONS.has(action.actionId)) {
        return { disabled: true, forcedValue: false }
      }
      return { disabled: false, forcedValue: null }

    case 'command': {
      const command = commands?.find((c) => c.id === action.commandId)
      if (command) {
        if (commandTakesSelection(command)) {
          return { disabled: true, forcedValue: true }
        }
        if (operations && !commandTakesText(command, operations)) {
          return { disabled: true, forcedValue: false }
        }
      }
      return { disabled: false, forcedValue: null }
    }

    case 'plugin':
      return { disabled: false, forcedValue: null }
  }
}
