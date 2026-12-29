import type { CommandRunBudget } from '../operations/operation-types'
import type { EditorInputSnapshot } from '@tyco/plugin-sdk'
import type { CommandOutputAction, CommandRunSource } from '@tyco/shared'

/**
 * One run of a tool: a command of the library, or a built-in action of the app
 * that needs no saved command
 */
export interface Invocation {
  operationId: string
  /** `operationConfig` of the command, or the settings of a built-in action */
  operationConfig: Record<string, unknown>
  /** The name shown in messages, never empty */
  label: string
  /** The command it comes from; a built-in action has none */
  commandId?: string
  /** Fill a structured input from the text with the LLM */
  isLlmArgumentParsingEnabled?: boolean
  /** The tool writes its output to the action log */
  isOutputLogged?: boolean
  /** Where the command runner sends the output, see `resolveSink` */
  outputAction?: CommandOutputAction
  /** The platforms the command runs on; absent or empty for every one */
  platforms?: readonly string[]
}

/** What happens to the text a tool returns */
export type ResultSink = CommandOutputAction | 'return'

export interface InvocationOptions {
  editorSnapshot?: EditorInputSnapshot
  /** The input as it is, in place of the one parsed from the text */
  input?: Record<string, unknown>
  /**
   * Open command parameters supplied by the caller (e.g. spoken in a voice
   * command); merged into the parsed input without skipping `parseText` or LLM
   * argument parsing
   */
  parameters?: Readonly<Record<string, string>>
  /**
   * Explicit output handling in place of the output action of the command:
   * callers that return or consume results themselves, or a context that has a
   * rule of its own, such as a voice translation
   */
  output?: ResultSink
  /** Cancels the run: the script is killed, the request is aborted */
  signal?: AbortSignal
  /** Where the run is invoked from; the action menu by default */
  source?: CommandRunSource
  /** Context captured at invocation time, such as selected text */
  context?: { selectionText: string }
  /** The stages of a long run, see `OperationCall.onProgress` */
  onProgress?: (stage: string) => void
  isQuiet?: boolean
  /** The AI commands that led to this run, see `HostOperationCall` */
  callerCommandIds?: readonly string[]
  commandBudget?: CommandRunBudget
  /** Whether to report successful execution to the user (e.g. via toast) */
  notifySuccess?: boolean
  /** Whether to report failed execution to the user via toast (default true) */
  notifyFailure?: boolean
  /** Receives the text output of a successful tool call, if any */
  onOutput?: (output: string) => void
}

/** How a run ended; the user has been told already */
export interface InvocationOutcome {
  success: boolean
  output?: string
  code?: string
  /** The user cancelled it; nothing was reported */
  cancelled?: boolean
  /** Why it failed, for the log */
  message?: string
  /** Optional i18n key for the failure message */
  messageKey?: string
}
