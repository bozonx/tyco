import type { EditorHistoryFailure, SelectionAction } from '@tyco/shared'

import type { createHistoryModel } from '../history/history-model'
import { toolResultMessage } from '../invocation/invocation-result'
import type { OperationResult } from '../operations/operation-types'

export class SelectionActionAbortedError extends Error {}

export interface SelectionActionDependencies {
  correct: (text: string, signal: AbortSignal) => Promise<OperationResult>
  history: Pick<
    ReturnType<typeof createHistoryModel>,
    'saveSource' | 'saveSourceResult' | 'saveSourceFailure' | 'saveOutput'
  >
  t: (key: string, params?: Record<string, string>) => string
  reportError: (error: unknown) => void
}

/** Runs a selection action and records text that leaves the application. */
export function createSelectionAction(deps: SelectionActionDependencies) {
  const run = async (
    _action: SelectionAction,
    text: string,
    signal: AbortSignal
  ): Promise<string> => {
    const result = await deps.correct(text, signal)
    if (result.cancelled) throw new SelectionActionAbortedError()
    if (!result.ok) {
      const error = Object.assign(
        new Error(
          toolResultMessage(result, deps.t) || deps.t('toast.commandFailed')
        ),
        result.timedOut ? { timedOut: true } : {}
      )
      throw error
    }
    return result.content ?? ''
  }
  const saveSource = async (
    _action: SelectionAction,
    text: string
  ): Promise<string | null> => {
    try {
      return await deps.history.saveSource(text, 'correction')
    } catch (error) {
      deps.reportError(error)
      return null
    }
  }
  const saveSourceResult = async (sourceId: string | null, result: string) => {
    try {
      await deps.history.saveSourceResult(sourceId, result)
    } catch (error) {
      deps.reportError(error)
    }
  }
  const saveSourceFailure = async (
    sourceId: string | null,
    failure: EditorHistoryFailure
  ) => {
    try {
      await deps.history.saveSourceFailure(sourceId, failure)
    } catch (error) {
      deps.reportError(error)
    }
  }
  const saveOutput = async (result: string) => {
    try {
      await deps.history.saveOutput(result)
    } catch (error) {
      // Insertion already succeeded; a history failure must not undo it.
      deps.reportError(error)
    }
  }
  const saveResult = async (
    action: SelectionAction,
    text: string,
    result: string
  ) => {
    const sourceId = await saveSource(action, text)
    await saveSourceResult(sourceId, result)
    await saveOutput(result)
  }
  return {
    run,
    saveSource,
    saveSourceResult,
    saveSourceFailure,
    saveOutput,
    saveResult,
    isAborted: (error: unknown) => error instanceof SelectionActionAbortedError,
  }
}
