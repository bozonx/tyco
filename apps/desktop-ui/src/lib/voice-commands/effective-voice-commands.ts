import {
  BUILTIN_TRANSLATE_COMMAND_ID,
  type CommandConfig,
  type UserConfig,
  builtinTranslateCommand,
} from '@tyco/shared'

/**
 * The full list of voice-eligible commands: user commands, the built-in
 * translate command (when enabled and not overridden), and plugin voice calls.
 */
export function effectiveVoiceCommands(
  config: Pick<UserConfig, 'commands' | 'translation'> | undefined,
  pluginCommands: readonly CommandConfig[]
): CommandConfig[] {
  const userCommands = config?.commands ?? []
  const isTranslateAdded =
    config?.translation?.isVoiceCommandEnabled !== false &&
    !userCommands.some((item) => item.id === BUILTIN_TRANSLATE_COMMAND_ID)
  return [
    ...userCommands,
    ...(isTranslateAdded ? [builtinTranslateCommand()] : []),
    ...pluginCommands,
  ]
}
