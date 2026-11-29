import type { CommandConfig } from '@tyco/shared'

import { commandRiskLookup } from '../ai-commands/ai-command-config'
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
  AI_COMMAND_MAX_DEPTH,
  COMMANDS_SOURCE,
  type CatalogTool,
  commandRisk,
  highestRisk,
  isCommandPicked,
  isSourceEnabledInProfile,
} from './tool-catalog'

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
      type ProfileToolsCache = Map<
        string,
        Promise<readonly CatalogTool[] | undefined>
      >
      const toolsFetched: ProfileToolsCache = new Map()

      const riskOf = async (
        root: CommandConfig,
        commands: readonly CommandConfig[],
        cache: ProfileToolsCache
      ) => {
        const lookup = commandRiskLookup(commands)
        const byId = new Map(commands.map((command) => [command.id, command]))
        const seen = new Set<string>()
        const profileTools = new Map<
          string,
          readonly CatalogTool[] | undefined
        >()
        let layer: CommandConfig[] = [root]
        for (
          let depth = 1;
          depth <= AI_COMMAND_MAX_DEPTH && layer.length;
          depth++
        ) {
          const branches = await Promise.all(
            layer.map(async (command) => {
              if (command.isEnabled === false || seen.has(command.id)) return []
              seen.add(command.id)
              const read = deps.operations.get(
                command.operationId
              )?.profileCommandTools
              if (read) {
                if (!cache.has(command.id)) {
                  cache.set(
                    command.id,
                    read(command).catch((error: unknown) => {
                      deps.warn?.(String(error))
                      return undefined
                    })
                  )
                }
                const tools = await cache.get(command.id)
                profileTools.set(command.id, tools)
                return (
                  tools?.flatMap((tool) =>
                    tool.source.kind === 'commands' ? [tool.name] : []
                  ) ?? []
                )
              }
              return (
                lookup
                  .whitelistOf(command)
                  ?.flatMap((ref) =>
                    ref.sourceKind === 'commands' && ref.toolName
                      ? [ref.toolName]
                      : []
                  ) ?? []
              )
            })
          )
          layer = branches.flat().flatMap((id) => {
            const command = byId.get(id)
            return command ? [command] : []
          })
        }
        return commandRisk(root, {
          ...lookup,
          profileToolsOf: ({ id }) => profileTools.get(id),
        })
      }
      const env = deps.environment?.()
      const definitions: ChatToolDefinition[] = []

      for (const command of allCommands) {
        if (!isCommandPicked(settings, command.id)) continue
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

        const risk = await riskOf(command, allCommands, toolsFetched)
        const chatTool = await adaptCommand(command, tool, {
          risk,
          run: async (input, signal) => {
            const current = deps
              .commands()
              .find((item) => item.id === command.id)
            if (
              !current?.isEnabled ||
              JSON.stringify(current) !== JSON.stringify(command)
            )
              throw new Error('The command changed during this turn')
            if (risk !== 'external') {
              const currentRisk = await riskOf(
                current,
                deps.commands(),
                new Map()
              )
              if (highestRisk([risk, currentRisk]) !== risk)
                throw new Error(
                  'The command permissions changed during this turn'
                )
            }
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
        // a script or a webhook returns what somebody else may have written
        definitions.push({ ...chatTool, givesUntrustedContent: true })
      }

      return definitions
    },
  }
}
