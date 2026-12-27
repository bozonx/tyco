import type {
  CommandConfig,
  PluginEntryConfig,
  PluginVoiceConfig,
} from '@tyco/shared'
import type { RegisteredOperation } from '../operations/operation-types'
import { openCommandParameters } from '../operations/command-parameters'
import { operationCallConfig } from '../operations/operation-input'
import { grammarVariants } from './voice-resolver'

/** Plugin voice calls are commands of no library: their ids never collide */
const PLUGIN_VOICE_COMMAND_PREFIX = 'plugin-voice:'

/** The id of the voice command of a plugin operation, by its full id */
export const pluginVoiceCommandId = (operationId: string) =>
  `${PLUGIN_VOICE_COMMAND_PREFIX}${operationId}`

export const isPluginVoiceCommandId = (commandId: string) =>
  commandId.startsWith(PLUGIN_VOICE_COMMAND_PREFIX)

/** The id of a plugin operation inside its plugin, the key of its voice config */
export function pluginOperationLocalId(tool: RegisteredOperation): string {
  return tool.owner.kind === 'plugin'
    ? tool.id.slice(tool.owner.pluginId.length + 1)
    : tool.id
}

/** Whether the plugin operation can be called by voice without a command */
export const hasPluginVoice = (tool: RegisteredOperation) =>
  tool.owner.kind === 'plugin' && Boolean(tool.voicePhrasesKey)

/** The voice config of a plugin operation, with the defaults of an absent one */
export function pluginVoiceConfig(
  plugins: Readonly<Record<string, PluginEntryConfig>> | undefined,
  tool: RegisteredOperation
): PluginVoiceConfig {
  const pluginId = tool.owner.kind === 'plugin' ? tool.owner.pluginId : ''
  const own = plugins?.[pluginId]?.voice?.[pluginOperationLocalId(tool)]
  return { isEnabled: own?.isEnabled !== false, phrases: own?.phrases ?? [] }
}

export interface PluginVoiceCommandDependencies {
  operations: { list(): readonly RegisteredOperation[] }
  plugins: Readonly<Record<string, PluginEntryConfig>> | undefined
  /** The message of the key in every locale, the operation's phrases */
  messagesOf(key: string): readonly string[]
  /** The label of the operation in the UI language */
  labelOf(tool: RegisteredOperation): string
}

/**
 * The phrases a plugin operation is spoken with: those the user set, or those
 * of the operation in every locale
 */
export function pluginVoicePhrases(
  tool: RegisteredOperation,
  config: PluginVoiceConfig,
  messagesOf: (key: string) => readonly string[]
): string[] {
  const own = config.phrases.map((phrase) => phrase.trim()).filter(Boolean)
  if (own.length) return [...new Set(own)]
  if (!tool.voicePhrasesKey) return []
  return [...new Set(messagesOf(tool.voicePhrasesKey).flatMap(grammarVariants))]
}

/**
 * The voice commands the plugin operations bring without a command of the user:
 * they run the operation with the plugin settings, and are not stored
 */
export function pluginVoiceCommands(
  deps: PluginVoiceCommandDependencies
): CommandConfig[] {
  return deps.operations
    .list()
    .filter(hasPluginVoice)
    .flatMap((tool): CommandConfig[] => {
      const config = pluginVoiceConfig(deps.plugins, tool)
      if (!config.isEnabled) return []
      const ownPhrases = config.phrases
        .map((phrase) => phrase.trim())
        .filter(Boolean)
      const hasOpenParams =
        openCommandParameters(tool, operationCallConfig(tool, {})).length > 0
      const phrases =
        !ownPhrases.length && hasOpenParams
          ? []
          : pluginVoicePhrases(tool, config, deps.messagesOf)
      if (!phrases.length && !hasOpenParams) return []
      return [
        {
          id: pluginVoiceCommandId(tool.id),
          name: deps.labelOf(tool),
          description: '',
          phrases,
          isVoiceEnabled: true,
          operationId: tool.id,
          // empty settings fall back to those of the plugin
          operationConfig: {},
          isLlmArgumentParsingEnabled: false,
          isLlmPreTransformEnabled: false,
          llmPreTransformPrompt: '',
          outputAction: tool.defaultOutputAction ?? 'none',
          isOutputLogged: false,
          isAvailableExternally: false,
          isEnabled: true,
        },
      ]
    })
}
