import { isRecord } from '@tyco/shared/value-guards'
import {
  DEFAULT_USER_CONFIG,
  normalizeUserConfig,
  normalizeAppearance,
  type UserConfig,
  type AppearanceSettings,
} from '@tyco/shared'
import { applyPluginDefaults } from '../plugins/plugin-config'
import type { PluginFactory } from '../../types/plugins'

export interface SettingsConfigDependencies {
  pluginFactories: () => PluginFactory[]
  appearance: () => AppearanceSettings
  mainWorkspaceId?: () => string | undefined
}

const recordOf = (value: unknown): Record<string, unknown> =>
  isRecord(value) ? value : {}

const hasText = (value: unknown) =>
  typeof value === 'string' && value.trim().length > 0

/**
 * The library `section` without the items the user added but left without any
 * of `fields`; `normalizeUserConfig` then drops their slots and actions
 */
function withoutBlankItems(section: unknown, fields: readonly string[]) {
  if (!isRecord(section) || !Array.isArray(section.items)) return section
  return {
    ...section,
    items: section.items.filter(
      (item) => !isRecord(item) || fields.some((field) => hasText(item[field]))
    ),
  }
}

const RULE_FIELDS = ['name', 'rule'] as const
const FAVORITE_FIELDS = ['name', 'text'] as const

/** Normalizes the input without changing the persisted source object. */
export function createSettingsConfig(deps: SettingsConfigDependencies) {
  function prepare(value: unknown): UserConfig {
    // Clone serialized settings before normalizing; Vue drafts may be reactive.
    const cloned: unknown = JSON.parse(
      JSON.stringify(isRecord(value) ? value : DEFAULT_USER_CONFIG)
    )
    const input = recordOf(cloned)
    // `normalizeUserConfig` applies the rules the backend applies; here only
    // what the webview knows: the cached appearance and the plugin defaults.
    // A library item added in the settings and left empty stays in the draft
    // while it is edited, but is never saved
    return normalizeUserConfig(
      {
        ...input,
        transformations: withoutBlankItems(input.transformations, RULE_FIELDS),
        styling: withoutBlankItems(input.styling, RULE_FIELDS),
        chatPrompts: withoutBlankItems(input.chatPrompts, RULE_FIELDS),
        favorites: withoutBlankItems(input.favorites, FAVORITE_FIELDS),
        appearance: normalizeAppearance(input.appearance ?? deps.appearance()),
        plugins: applyPluginDefaults(
          deps.pluginFactories(),
          recordOf(input.plugins)
        ),
      },
      deps.mainWorkspaceId?.()
    )
  }
  return { prepare }
}
