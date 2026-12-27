import type { CommandConfig, CommandRunSource } from '@tyco/shared'

import { createCommandTransformer } from '../commands/command-runner'
import { commandLabel } from '../commands/command-runtime'
import { runWithinCommandLimit } from '../commands/command-run-limit'
import { invocationUnavailableReason } from '../invocation/invoke-operation'
import type {
  OperationLookup,
  OperationResult,
} from '../operations/operation-types'
import { canOperationRunQuietly } from '../operations/quiet-operation'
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
  AI_COMMAND_MAX_DEPTH,
  COMMAND_TOOL,
  COMMANDS_SOURCE,
  isCommandPicked,
  isOpenWorldTool,
  isSourceEnabledInProfile,
  toolStateIn,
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

/**
 * Execution-relevant fields of a command: unrelated metadata changes (e.g.
 * renaming, hotkeys, voice phrases) do not invalidate an in-flight call.
 */
function commandExecutionSignature(command: CommandConfig): string {
  return JSON.stringify({
    isEnabled: command.isEnabled,
    operationId: command.operationId,
    operationConfig: command.operationConfig,
    platforms: command.platforms,
    isLlmPreTransformEnabled: command.isLlmPreTransformEnabled,
    llmPreTransformPrompt: command.llmPreTransformPrompt,
  })
}

export interface CommandToolProviderDependencies {
  /** All user commands configured in the app */
  commands: () => readonly CommandConfig[]
  /** Tool registry to look up tools by command.operationId */
  operations: OperationLookup
  /** The platform and the variable values of this device */
  environment?: () => CommandEnvironment
  /** UI/dictation language for operation invoker */
  language?: () => string | undefined
  /** Optional logger for skipped or problematic tools */
  warn?: (message: string) => void
  /** `commandRunTimeoutSec`, the limit shared by all command runs */
  runLimitSec?: () => number | undefined
  /**
   * Whether a plugin comes with TyCo; third-party plugin annotations are
   * untrusted
   */
  isBuiltinPlugin?: (pluginId: string) => boolean
  /** Observes each command's raw outcome (used by AI command runner) */
  onCommandOutcome?: (outcome: OperationResult) => void
}

/**
 * Provides user commands (scripts, webhooks, plugin tools, AI commands) as chat
 * tools across all scopes: profile chats, AI commands and profile AI commands.
 */
export function createCommandToolProvider(
  deps: CommandToolProviderDependencies
): ChatToolProvider {
  const transform = createCommandTransformer({
    operations: deps.operations,
    language: deps.language,
  })

  return {
    id: 'commands',
    async tools(context: ChatToolContext): Promise<ChatToolDefinition[]> {
      const { scope } = context
      if (scope.kind === 'askAi') return []
      if (
        scope.kind === 'profile' &&
        !isSourceEnabledInProfile(scope.settings, COMMANDS_SOURCE)
      )
        return []

      const isCommandScope =
        scope.kind === 'aiCommand' || scope.kind === 'profileCommand'
      const chain = isCommandScope ? (scope.callerCommandIds ?? []) : []
      if (isCommandScope && chain.length >= AI_COMMAND_MAX_DEPTH) return []
      const isQuiet = isCommandScope ? scope.isQuiet : undefined
      const runSource: CommandRunSource = isCommandScope
        ? (scope.runSource ?? 'menu')
        : 'chat'

      const allCommands = deps.commands()
      const env = deps.environment?.()
      const definitions: ChatToolDefinition[] = []

      for (const command of allCommands) {
        if (scope.kind === 'profile') {
          if (scope.settings?.pickedCommandIds !== undefined) {
            if (!isCommandPicked(scope.settings, command.id)) continue
          } else if (
            !isCommandOfferedByDefaultForProfile(command, scope.profileId)
          ) {
            continue
          }
        } else {
          if (command.id === scope.commandId || chain.includes(command.id))
            continue
          if (
            toolStateIn(scope, {
              source: COMMANDS_SOURCE,
              name: command.id,
              annotations: COMMAND_TOOL,
            }) !== 'allow'
          )
            continue
        }
        if (!command.isEnabled) continue

        const about = command.description?.trim()
        // In a profile chat, a command cannot be offered without an LLM description.
        if (scope.kind === 'profile' && !about) continue

        if (env && !isOnPlatform(command.platforms, env.platform)) continue

        const tool = deps.operations.get(command.operationId)
        if (!tool) {
          deps.warn?.(
            `Tool "${command.operationId}" for command "${command.name}" not found`
          )
          continue
        }

        if (isQuiet && !canOperationRunQuietly(tool)) continue
        // Tools that cannot run from chat (e.g. editor paste/copy) are omitted.
        if (runSource === 'chat' && tool.canRunFromChat === false) continue
        if (tool.getUnavailableReasonKey?.(command.operationConfig)) continue
        // the model gives the input whole, so a structured one needs no parser
        if (
          env &&
          invocationUnavailableReason(command, deps.operations, {
            hasExplicitInput: true,
          })
        )
          continue

        const label = commandLabel(command)
        const description =
          scope.kind === 'profile'
            ? about
            : about
              ? `${label}: ${about}`
              : label
        const signature = commandExecutionSignature(command)
        const isThirdParty =
          tool.owner.kind === 'plugin' &&
          !(deps.isBuiltinPlugin?.(tool.owner.pluginId) ?? false)
        const chatTool = await adaptCommand(command, tool, {
          isThirdParty,
          description,
          run: async (input, signal) => {
            const current = deps
              .commands()
              .find((item) => item.id === command.id)
            if (!current || commandExecutionSignature(current) !== signature)
              throw new Error('The command changed during this turn')
            const run = await runWithinCommandLimit(
              deps.runLimitSec?.(),
              signal,
              (limited) =>
                transform(
                  command,
                  typeof input.text === 'string' ? input.text : '',
                  {
                    input,
                    signal: limited,
                    source: runSource,
                    output: 'return',
                    ...(isCommandScope ? { callerCommandIds: chain } : {}),
                    ...(isQuiet ? { isQuiet } : {}),
                  }
                )
            )
            const outcome: OperationResult = run.isTimedOut
              ? {
                  ok: false,
                  code: 'TimedOut',
                  message: `The command did not finish within ${run.seconds} s and was stopped`,
                }
              : run.value
            deps.onCommandOutcome?.(outcome)
            if (isQuiet && outcome.code === 'QuietRunUnsupported') {
              const error = new Error(
                outcome.message ?? 'A tool cannot run quietly'
              ) as Error & { code?: string }
              error.code = 'QuietRunUnsupported'
              throw error
            }
            return outcome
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
