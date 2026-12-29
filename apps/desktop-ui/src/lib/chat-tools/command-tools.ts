import type { CommandConfig, CommandRunSource } from '@tyco/shared'

import { createCommandTransformer } from '../commands/command-runner'
import { commandRecipientRevision } from '../commands/command-revision'
import { commandLabel, commandTakesText } from '../commands/command-runtime'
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
  canOfferCommandOperation,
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

export interface CommandToolProviderDependencies {
  /** All user commands configured in the app */
  commands: () => readonly CommandConfig[]
  liveCommands?: () => readonly CommandConfig[]
  refreshLiveConfig?: () => Promise<unknown>
  revision?: (command: CommandConfig) => string
  liveRevision?: (command: CommandConfig) => string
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
  const revisionOf = deps.revision ?? commandRecipientRevision
  const liveRevisionOf = deps.liveRevision ?? revisionOf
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
        const recipientRevision = revisionOf(command)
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
              recipientRevision,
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
        if (
          !canOfferCommandOperation(
            tool,
            scope.catalog,
            scope.kind === 'profile' ? scope.settings : undefined
          )
        )
          continue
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
        const isThirdParty =
          tool.owner.kind === 'plugin' &&
          !(deps.isBuiltinPlugin?.(tool.owner.pluginId) ?? false)
        const checkBeforeInvoke = () => {
          const current = (deps.liveCommands ?? deps.commands)().find(
            (item) => item.id === command.id
          )
          if (
            !current?.isEnabled ||
            liveRevisionOf(current) !== recipientRevision
          )
            throw new Error('The command changed during this turn')
          const currentScope = context.getCurrentScope?.() ?? scope
          const currentOperation = deps.operations.get(command.operationId)
          if (
            currentOperation?.plugin?.revision !== tool.plugin?.revision ||
            !canOfferCommandOperation(
              currentOperation,
              currentScope.kind === 'askAi' ? undefined : currentScope.catalog,
              currentScope.kind === 'profile'
                ? currentScope.settings
                : undefined
            )
          )
            throw new Error('The command operation is no longer available')
          const state = toolStateIn(currentScope, {
            source: COMMANDS_SOURCE,
            name: command.id,
            recipientRevision,
            annotations: COMMAND_TOOL,
          })
          if (state === 'off' || (isCommandScope && state !== 'allow')) {
            throw new Error('The command permission changed during this turn')
          }
        }
        const chatTool = await adaptCommand(command, tool, {
          isThirdParty,
          capabilities: tool.plugin?.capabilities,
          description,
          run: async (input, signal) => {
            if (isCommandScope && runSource !== 'chat' && runSource !== 'voice')
              await deps.refreshLiveConfig?.()
            signal.throwIfAborted()
            checkBeforeInvoke()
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
                    commandBudget: context.commandBudget,
                    source: runSource,
                    output: 'return',
                    ...(isCommandScope ? { callerCommandIds: chain } : {}),
                    ...(isQuiet ? { isQuiet } : {}),
                  },
                  checkBeforeInvoke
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
        const preTransforms =
          command.isLlmPreTransformEnabled &&
          command.operationId !== 'core.aiTask' &&
          command.operationId !== 'core.profileTask' &&
          commandTakesText(command, deps.operations)
        const annotations = preTransforms
          ? { ...chatTool.annotations, openWorldHint: true }
          : chatTool.annotations
        definitions.push({
          ...chatTool,
          annotations,
          recipientRevision,
          // Keep historical results personal even if the command later
          // changes operation under the same ID.
          readsPersonalData: true,
          ...(tool.owner.kind !== 'core' || isOpenWorldTool(annotations)
            ? { givesUntrustedContent: true }
            : {}),
        })
      }

      return definitions
    },
  }
}
