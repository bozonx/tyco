import type { MainActionConfig, ShortcutSlots, UserConfig } from '@tyco/shared'

/** The parts of the config whose actions may run an item of a library */
export type ActionConfigPart = Pick<
  UserConfig,
  'actionPages' | 'customActionSlots'
>

/**
 * The action pages without the actions `isRemoved` picks and the custom actions
 * with them cleared: they would run an item that is gone
 */
export function withoutActions(
  config: ActionConfigPart,
  isRemoved: (action: MainActionConfig) => boolean
): ActionConfigPart {
  return {
    actionPages: config.actionPages.map((page) => ({
      ...page,
      slots: Object.fromEntries(
        Object.entries(page.slots ?? {}).filter(
          ([, action]) => !action || !isRemoved(action)
        )
      ) as ShortcutSlots<MainActionConfig>,
    })),
    customActionSlots: config.customActionSlots.map((slot) =>
      slot.action && isRemoved(slot.action) ? { ...slot, action: null } : slot
    ),
  }
}
