import type { EditorHistoryFailure } from '@tyco/shared'

import { LlmError } from '../llm/llm-client'

const isTimeoutError = (error: unknown): boolean =>
  (error instanceof LlmError && error.kind === 'timeout') ||
  (typeof error === 'object' &&
    error !== null &&
    'timedOut' in error &&
    (error as { timedOut?: unknown }).timedOut === true)

/**
 * What the history keeps about an AI operation that produced nothing: whether
 * it failed, ran out of time or was cancelled, and the error the user saw
 */
export function historyFailureOf(
  error: unknown,
  message: string | undefined,
  isCancelled = false,
  isTimedOut = false
): EditorHistoryFailure {
  if (isCancelled || (error instanceof LlmError && error.kind === 'aborted'))
    return { kind: 'cancelled' }
  const kind = isTimedOut || isTimeoutError(error) ? 'timeout' : 'error'
  return message?.trim() ? { kind, message } : { kind }
}
