import { errorMessage } from '@tyco/shared/value-guards'
import {
  type CommandConfig,
  commandTakesSelection,
  SCRIPT_CANCELLED_ERROR,
  type ScriptActionRequest,
  type ScriptExecutionResult,
} from '@tyco/shared'

import {
  buildScriptRequest,
  cancelScriptRun,
} from '../custom-actions/script-executor'
import {
  outputRequest,
  operationCallCommand,
} from '../operations/operation-call'
import { operationCallConfig } from '../operations/operation-input'
import type { OperationLookup } from '../operations/operation-types'
import {
  commandLabel,
  commandTakesText,
  commandOperation,
  commandUnavailableReason,
  preTransformCommandText,
} from './command-runtime'
import { scriptOperationConfig } from './command-config'

export interface CommandTestDependencies {
  executeScriptAction: (
    request: ScriptActionRequest
  ) => Promise<ScriptExecutionResult>
  /** False when no such run is going */
  cancelScriptAction?: (runId: string) => Promise<boolean>
  newRunId: () => string
  /**
   * Saves the settings draft and gives the command `commandId` as it is saved:
   * the backend runs saved scripts only
   */
  saveCommand: (commandId: string) => Promise<CommandConfig | undefined>
}

/** Whether the saved script runs the same as the one in the editor */
const isSameScript = (saved: CommandConfig, draft: CommandConfig): boolean => {
  const [a, b] = [scriptOperationConfig(saved), scriptOperationConfig(draft)]
  return (
    saved.operationId === 'script' &&
    a.command === b.command &&
    (a.workingDirectory ?? '') === (b.workingDirectory ?? '') &&
    a.isDetached === b.isDetached
  )
}

/**
 * How a test run from the command editor went: what a script printed and its
 * exit code, the output of another tool, or why it did not run
 */
export type CommandTestResult =
  | { kind: 'script'; result: ScriptExecutionResult }
  | { kind: 'output'; output: string }
  | { kind: 'error'; messageKey?: string; message?: string }
  | { kind: 'cancelled' }

/**
 * The commands the editor can test: a script, a webhook or an AI/profile
 * command
 */
export const canTestCommand = (command: CommandConfig): boolean =>
  command.operationId === 'script' ||
  command.operationId === 'webhook' ||
  command.operationId === 'core.aiTask' ||
  command.operationId === 'core.profileTask'

/**
 * Runs `command` on `text` as it is configured, but keeps the output: nothing
 * replaces a selection, opens a menu or goes to the log. A script is saved
 * first and always waited for, so its exit code and stderr can be shown
 */
export async function runCommandTest(
  command: CommandConfig,
  text: string,
  operations: OperationLookup,
  deps: CommandTestDependencies & {
    transformTextWithLlm?: (
      prompt: string,
      text: string,
      options?: { signal?: AbortSignal }
    ) => Promise<string>
  },
  signal: AbortSignal
): Promise<CommandTestResult> {
  // a test runs what a real run would: a disabled command, one of another
  // platform or one that cannot run here is refused alike for every tool
  if (!command.isEnabled)
    return { kind: 'error', messageKey: 'toast.commandDisabled' }
  const unavailable = commandUnavailableReason(command, operations)
  if (unavailable) return { kind: 'error', messageKey: unavailable }
  // a script or AI/profile command is saved before running so backend checks
  // and tool scopes read the current settings
  if (
    command.operationId === 'script' ||
    command.operationId === 'webhook' ||
    command.operationId === 'core.aiTask' ||
    command.operationId === 'core.profileTask'
  ) {
    if (
      command.operationId === 'script' &&
      !scriptOperationConfig(command).command.trim()
    ) {
      return { kind: 'error', messageKey: 'commands.errorNoCommand' }
    }
    let saved: CommandConfig | undefined
    try {
      saved = await deps.saveCommand(command.id)
    } catch (error) {
      if (signal.aborted) return { kind: 'cancelled' }
      return {
        kind: 'error',
        messageKey: 'commands.testNeedsSave',
        message: errorMessage(error),
      }
    }
    if (signal.aborted) return { kind: 'cancelled' }
    if (
      !saved ||
      (command.operationId === 'script' && !isSameScript(saved, command))
    ) {
      return { kind: 'error', messageKey: 'commands.testNeedsSave' }
    }
  }
  const pre = await preTransformCommandText(command, text, operations, {
    signal,
    source: 'menu',
    transformTextWithLlm: deps.transformTextWithLlm,
  })
  if (pre.cancelled || signal.aborted) return { kind: 'cancelled' }
  if (!pre.ok) {
    return { kind: 'error', messageKey: pre.messageKey, message: pre.message }
  }
  const resolvedText = pre.text ?? text
  const input = commandTakesText(command, operations) ? resolvedText : null
  // the editor has one text field: a command of `{{SELECTION}}` gets it as
  // the selection too, as the LLM never prepares the selection
  const selectionText = commandTakesSelection(command) ? text : undefined
  if (command.operationId === 'script') {
    const runId = deps.newRunId()
    let over = false
    const cancel = () => {
      cancelScriptRun(deps.cancelScriptAction, runId, () => over)
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const result = await deps.executeScriptAction({
        ...buildScriptRequest(command.id, input, {
          captureOutput: true,
          isOutputLogged: false,
          ...(selectionText !== undefined ? { selectionText } : {}),
        }),
        runId,
      })
      return signal.aborted ? { kind: 'cancelled' } : { kind: 'script', result }
    } catch (error) {
      const message = errorMessage(error)
      if (signal.aborted || message === SCRIPT_CANCELLED_ERROR) {
        return { kind: 'cancelled' }
      }
      return { kind: 'error', message }
    } finally {
      over = true
      signal.removeEventListener('abort', cancel)
    }
  }

  const tool = commandOperation(command, operations)
  if (!tool) return { kind: 'error', messageKey: 'commands.typeMissing' }
  try {
    const result = await tool.run({
      input: input === null ? {} : { text: input },
      // as a real run: the plugin settings fill what the command leaves empty
      config: operationCallConfig(tool, command.operationConfig),
      source: 'menu',
      signal,
      command: operationCallCommand(command.id, commandLabel(command), false),
      ...outputRequest(true),
      ...(selectionText !== undefined ? { context: { selectionText } } : {}),
    })
    if (signal.aborted || result.cancelled) return { kind: 'cancelled' }
    if (!result.ok) {
      return {
        kind: 'error',
        messageKey: result.messageKey,
        message: result.message,
      }
    }
    return { kind: 'output', output: result.content ?? '' }
  } catch (error) {
    if (signal.aborted) return { kind: 'cancelled' }
    return { kind: 'error', message: errorMessage(error) }
  }
}
