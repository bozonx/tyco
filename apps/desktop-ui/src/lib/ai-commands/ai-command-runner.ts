import type {
  AiCommandOperationConfig,
  CommandRunSource,
  ToolCatalogSettings,
  ProfileMemoryMode,
} from '@tyco/shared'

import {
  runChatToolLoop,
  type ChatToolLoopState,
} from '../chat-tools/chat-tool-loop'
import { createChatToolPolicy } from '../chat-tools/chat-tool-policy'
import {
  createChatToolRegistry,
  type ChatToolProvider,
} from '../chat-tools/chat-tool-registry'
import { toolCallContextOf, type ToolScope } from '../chat-tools/tool-catalog'
import type {
  LlmRunName,
  LlmStreamEvent,
  LlmStreamOptions,
} from '../llm/llm-client'
import { cleanLlmOutput } from '../llm/llm-output'
import type { CommandRunBudget } from '../operations/operation-types'
import { LlmError } from '../llm/llm-client'
import type { LlmPrompt } from '../llm/llm-prompt'

export interface AiCommandRunnerDependencies {
  stream: (
    task: LlmRunName,
    prompt: LlmPrompt,
    options?: LlmStreamOptions
  ) => AsyncIterable<LlmStreamEvent>
  /** The app's instructions for every AI command */
  instructions: () => string | Promise<string>
  /** The call limit of a command without its own, see `llm.maxToolSteps` */
  defaultMaxSteps: () => number
}

export interface AiCommandRunOptions {
  profile?: {
    scope: Extract<ToolScope, { kind: 'profileCommand' }>
    instructions: string
    memoryMode: ProfileMemoryMode
    modelId?: string
  }
  /** The model of a command without a profile; the AI command model when unset */
  modelId?: string
  isQuiet?: boolean
  callerCommandIds?: readonly string[]
  commandBudget?: CommandRunBudget
  runSource?: CommandRunSource
  signal: AbortSignal
  /** The AI command that runs, whose whitelist Rust checks its calls by */
  commandId?: string
  /**
   * The tool sources available to the run (commands, web, http, system,
   * plugins, files, memory). Only tools permitted by the scope are offered.
   */
  providers?: readonly ChatToolProvider[]
  /** The sources switched off everywhere */
  catalog?: ToolCatalogSettings
  getCurrentScope?: () => ToolScope
  /** Tells which tool the agent runs now, by its name */
  onStep?: (label: string) => void
}

/**
 * What a call over the limit gets in place of a result: parallel calls of one
 * step may exceed it, and the model must not take this for the output of the
 * command
 */
export const CALL_LIMIT_NOTICE =
  'NOT RUN: the command call limit is reached, so this command did not run and produced no output. Do not call more commands; answer using the results already available.'

/**
 * The answer of a run: the text written after the last command call. What the
 * model wrote before a call only leads up to it
 */
function answerText(state: ChatToolLoopState): string {
  let lastCall = -1
  state.parts.forEach((part, index) => {
    if (part.type === 'tool-call' || part.type === 'tool-result')
      lastCall = index
  })
  return state.parts
    .slice(lastCall + 1)
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('')
}

/** A command the agent ran in a quiet run needs the desktop */
export class QuietRunToolError extends Error {
  readonly code = 'QuietRunUnsupported'
}

const isQuietRunUnsupported = (error: unknown): error is Error =>
  error instanceof Error &&
  'code' in error &&
  (error as { code?: unknown }).code === 'QuietRunUnsupported'

/**
 * Runs the agent of an AI command on `text`: the model follows the prompt and
 * may run the permitted tools through the same loop and tool policy as the
 * chat. Resolves with its final answer, the text written after the last command
 * it ran, or the output of that command when the model wrote nothing after it.
 *
 * @throws LlmError
 */
export function createAiCommandRunner(deps: AiCommandRunnerDependencies) {
  return async (
    config: AiCommandOperationConfig,
    text: string,
    options: AiCommandRunOptions
  ): Promise<string> => {
    const maxSteps = deps.defaultMaxSteps()
    const quietAbort = options.isQuiet ? new AbortController() : undefined
    const signal = quietAbort
      ? AbortSignal.any([options.signal, quietAbort.signal])
      : options.signal
    const failQuietRun = (message: string) => {
      const error = new QuietRunToolError(message)
      quietAbort?.abort(error)
      return error
    }
    const checkQuietRun = () => {
      if (quietAbort?.signal.aborted) quietAbort.signal.throwIfAborted()
    }
    let callsUsed = 0
    let modelStepsUsed = 0
    /** What the last command that ran returned */
    let lastResult = ''
    const labels = new Map<string, string>()
    /** Counts a call against the limit; parallel calls share the budget */
    const commandBudget = options.commandBudget ?? {
      reserveToolCall() {
        if (callsUsed >= maxSteps) return false
        callsUsed += 1
        return true
      },
      reserveModelStep() {
        // Each tool can take a model step and launch a child with a final
        // answer of its own. One final answer belongs to the root.
        if (modelStepsUsed >= 2 * maxSteps + 1) return false
        modelStepsUsed += 1
        return true
      },
    }
    /** Every tool source, counted against the same call budget */
    const limited = (provider: ChatToolProvider): ChatToolProvider => ({
      ...provider,
      tools: async (context) =>
        (await provider.tools(context)).map((tool) => {
          labels.set(tool.name, tool.label ?? tool.name)
          return {
            ...tool,
            execute: async (input, executeOptions) => {
              if (!commandBudget.reserveToolCall()) return CALL_LIMIT_NOTICE
              try {
                const result = await tool.execute(input, executeOptions)
                if (
                  tool.source.kind === 'commands' &&
                  typeof result === 'string' &&
                  result.trim() &&
                  result !== 'Done'
                ) {
                  lastResult = result
                }
                return result
              } catch (error) {
                if (options.isQuiet && isQuietRunUnsupported(error))
                  throw failQuietRun(
                    error.message || 'A tool cannot run quietly'
                  )
                throw error
              }
            },
          }
        }),
    })

    // the whitelist grants every tool on it: an AI command never asks, in a
    // visible run as in a quiet one
    const policy = createChatToolPolicy({ canAsk: false })
    // the profile's memory is in the instructions: as in its chat, the run
    // holds personal data from the start
    if (options.profile && options.profile.memoryMode !== 'off')
      policy.notePersonalData()
    const modelId = options.profile?.modelId ?? options.modelId
    const scope: ToolScope = options.profile?.scope ?? {
      kind: 'aiCommand',
      isQuiet: options.isQuiet,
      callerCommandIds: options.callerCommandIds,
      runSource: options.runSource,
      commandId: options.commandId ?? '',
      tools: config.tools,
      catalog: options.catalog,
    }
    const providers: ChatToolProvider[] = (options.providers ?? []).map(limited)
    const toolSet =
      (options.profile || config.tools.length) && providers.length
        ? await createChatToolRegistry({
            providers: () => providers,
            policy,
          }).resolve({
            profileId: options.profile?.scope.profileId ?? null,
            modelId: modelId ?? '',
            memoryMode: options.profile?.memoryMode,
            scope,
            getCurrentScope: options.getCurrentScope,
            commandBudget,
            callContext: toolCallContextOf(scope),
          })
        : null

    const system = [
      (await deps.instructions()).trim(),
      options.profile?.instructions,
      toolSet?.instructions,
      `Command instructions:\n\n${config.prompt.trim()}`,
    ]
      .filter(Boolean)
      .join('\n\n')

    let reportedCalls = 0
    const state = await runChatToolLoop(
      {
        stream: (prompt, streamOptions) => {
          const reserveStep = () => {
            if (!commandBudget.reserveModelStep()) {
              throw new LlmError(
                'step_limit',
                'The command tree used up its model steps'
              )
            }
          }
          reserveStep()
          return deps.stream('aiTask', prompt, {
            ...streamOptions,
            ...(modelId ? { modelId } : {}),
            ...(streamOptions?.tools
              ? {
                  prepareStep: (step) => {
                    if (step.stepNumber > 0) reserveStep()
                    return streamOptions.prepareStep?.(step)
                  },
                }
              : {}),
          })
        },
        // nothing asks: a call the whitelist does not grant is denied
        requestApproval: () => Promise.resolve('deny'),
        policy,
      },
      {
        prompt: {
          system,
          messages: [
            {
              role: 'user',
              content: text.trim()
                ? text
                : 'Carry out the command instructions.',
            },
          ],
        },
        tools: toolSet,
        // the calls the command allows, then the answer
        maxStepCount: maxSteps + 1,
        signal,
        onUpdate: (update) => {
          const calls = update.parts.filter((part) => part.type === 'tool-call')
          for (const call of calls.slice(reportedCalls)) {
            const label = labels.get(call.toolName)
            if (label) options.onStep?.(label)
          }
          reportedCalls = calls.length
        },
      }
    ).catch((error: unknown) => {
      checkQuietRun()
      throw error
    })
    checkQuietRun()
    const final = cleanLlmOutput(answerText(state), text)
    // commands ran but the model said nothing after them: their output is the answer
    return final.trim() ? final : lastResult
  }
}
