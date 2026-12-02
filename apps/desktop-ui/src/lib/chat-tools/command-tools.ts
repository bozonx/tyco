import type { CommandConfig } from '@tyco/shared'

import { createCommandTransformer } from '../commands/command-runner'
import { runWithinCommandLimit } from '../commands/command-run-limit'
import { invocationUnavailableReason } from '../invocation/invoke-operation'
import type { OperationLookup } from '../operations/operation-types'
import {
  isOnPlatform,
  type CommandEnvironment,
} from '../variables/command-variables'
import type {
  ChatToolContext,
  ChatToolDefinition,
  ChatToolProvider,
} from './chat-tool-registry'
import { adaptCommand } from './registered-operation-adapter'
import {
  PROFILE_COMMAND_OPERATION_ID,
  profileCommandOperationConfigOf,
  profileCommandProfileKey,
} from '../profile-commands/profile-command-config'
import {
  COMMANDS_SOURCE,
  isCommandPicked,
  isOpenWorldTool,
  isSourceEnabledInProfile,
} from './tool-catalog'

/**
 * Whether `command` is offered to `profileId` by default (when
 * `pickedCommandIds` is unset): all regular commands and `core.profileTask`
 * commands belonging to `profileId`. Other profiles' `core.profileTask`
 * commands are excluded by default and can still be explicitly picked.
 */
export function isCommandOfferedByDefaultForProfile(
  command: Pick<CommandConfig, 'operationId' | 'operationConfig'>,
  profileId: string
): boolean {
  if (command.operationId !== PROFILE_COMMAND_OPERATION_ID) return true
  const target = profileCommandProfileKey(
    profileCommandOperationConfigOf(command.operationConfig)
  )
  return target === profileId
}

export interface CommandToolProviderDependencies {
  /** All user commands configured in the app */
  commands: () => readonly CommandConfig[]
  /** Tool registry to look up tools by command.operationId */
  operations: OperationLookup
  /** The platform and the variable values of this device */
  environment?: () => CommandEnvironment
  /** Optional logger for skipped or problematic tools */
  warn?: (message: string) => void
  /** `commandRunTimeoutSec`, the limit shared by all command runs */
  runLimitSec?: () => number | undefined
  /**
   * Whether a plugin comes with TyCo; third-party plugin annotations are
   * untrusted
   */
  isBuiltinPlugin?: (pluginId: string) => boolean
}

/**
 * Provides user commands (scripts, webhooks, plugin tools) as chat tools,
 * offering only those explicitly selected in the profile and equipped with a
 * description for the LLM.
 */
export function createCommandToolProvider(
  deps: CommandToolProviderDependencies
): ChatToolProvider {
  return {
    id: 'commands',
    async tools(context: ChatToolContext): Promise<ChatToolDefinition[]> {
      // the chat runs a command as an AI command does: the input is checked
      // and the command's pre-transformation applies
      const transform = createCommandTransformer({
        operations: deps.operations,
      })
      if (context.scope.kind !== 'profile') return []
      const settings = context.scope.settings
      if (!isSourceEnabledInProfile(settings, COMMANDS_SOURCE)) return []

      const allCommands = deps.commands()
      const env = deps.environment?.()
      const definitions: ChatToolDefinition[] = []

      for (const command of allCommands) {
        if (settings?.pickedCommandIds !== undefined) {
          if (!isCommandPicked(settings, command.id)) continue
        } else if (
          !isCommandOfferedByDefaultForProfile(command, context.scope.profileId)
        ) {
          continue
        }
        if (!command.isEnabled) continue

        const description = command.description?.trim()
        // A command cannot be offered to the model without an LLM description.
        if (!description) continue

        if (env && !isOnPlatform(command.platforms, env.platform)) continue

        const tool = deps.operations.get(command.operationId)
        if (!tool) {
          deps.warn?.(
            `Tool "${command.operationId}" for command "${command.name}" not found`
          )
          continue
        }

        // Tools that cannot run from chat (e.g. editor paste/copy) are omitted.
        if (tool.canRunFromChat === false) continue
        if (tool.getUnavailableReasonKey?.(command.operationConfig)) continue
        // the model gives the input whole, so a structured one needs no parser
        if (
          env &&
          invocationUnavailableReason(command, deps.operations, {
            hasExplicitInput: true,
          })
        )
          continue

        const isThirdParty =
          tool.owner.kind === 'plugin' &&
          !(deps.isBuiltinPlugin?.(tool.owner.pluginId) ?? false)
        const chatTool = await adaptCommand(command, tool, {
          isThirdParty,
          run: async (input, signal) => {
            const current = deps
              .commands()
              .find((item) => item.id === command.id)
            if (
              !current?.isEnabled ||
              JSON.stringify(current) !== JSON.stringify(command)
            )
              throw new Error('The command changed during this turn')
            const run = await runWithinCommandLimit(
              deps.runLimitSec?.(),
              signal,
              (limited) =>
                transform(
                  command,
                  typeof input.text === 'string' ? input.text : '',
                  { input, signal: limited, source: 'chat', output: 'return' }
                )
            )
            return run.isTimedOut
              ? {
                  ok: false,
                  message: `The command did not finish within ${run.seconds} s and was stopped`,
                }
              : run.value
          },
        })
        // Built-in local operations (e.g. text transforms) do not fetch
        // untrusted external content; scripts, webhooks and plugins do.
        const isBuiltinLocal =
          tool.owner.kind === 'core' && !isOpenWorldTool(chatTool.annotations)
        definitions.push(
          isBuiltinLocal
            ? chatTool
            : { ...chatTool, givesUntrustedContent: true }
        )
      }

      return definitions
    },
  }
}
