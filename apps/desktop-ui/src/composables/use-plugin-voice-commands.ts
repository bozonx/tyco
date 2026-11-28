import type { CommandConfig, UserConfig } from '@tyco/shared'

import { messageInEveryLocale, translate } from '../lib/i18n'
import { pluginVoiceCommands } from '../lib/voice-commands/plugin-voice-commands'
import { useDesktopStore } from '../stores/desktop'
import { useOperationsStore } from '../stores/operations'

/**
 * The voice commands the plugin operations bring, for the saved settings or for
 * `userConfig`, such as a settings draft
 */
export function usePluginVoiceCommands() {
  const desktop = useDesktopStore()
  const operations = useOperationsStore()
  return (userConfig?: UserConfig): CommandConfig[] =>
    pluginVoiceCommands({
      operations,
      plugins: (userConfig ?? desktop.userConfig)?.plugins,
      messagesOf: messageInEveryLocale,
      labelOf: (tool) =>
        tool.labelKey ? translate(tool.labelKey) : (tool.label ?? tool.id),
    })
}
