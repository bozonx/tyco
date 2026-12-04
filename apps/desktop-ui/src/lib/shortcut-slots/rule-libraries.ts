import type { MainActionConfig, UserConfig } from '@tyco/shared'

import {
  type ActionConfigPart,
  withoutActions,
} from '../action-menu/action-references'
import { removeSlotItemById } from './slot-library'

/** The config keys of the rule libraries: the transformations and the styles */
export type RuleLibraryKey = 'transformations' | 'styling'

type RuleLibraryConfigPart = Pick<UserConfig, RuleLibraryKey> & ActionConfigPart

/** Whether `action` runs one of the items `ids` of the library `key` */
function runsRuleOf(
  key: RuleLibraryKey,
  ids: ReadonlySet<string>
): (action: MainActionConfig) => boolean {
  return key === 'transformations'
    ? (action) =>
        action.type === 'transformation' && ids.has(action.transformationId)
    : (action) => action.type === 'styling' && ids.has(action.stylingId)
}

/**
 * The parts of the config without the items `itemIds` of the library `key`,
 * their slots and the actions that run them
 */
export function withoutRuleItems(
  config: RuleLibraryConfigPart,
  key: RuleLibraryKey,
  itemIds: readonly string[]
): Partial<UserConfig> {
  const removed = new Set(itemIds)
  return {
    [key]: itemIds.reduce(
      (library, id) => removeSlotItemById(library, id),
      config[key]
    ),
    ...withoutActions(config, runsRuleOf(key, removed)),
  }
}
