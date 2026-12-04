import { LlmError } from '../llm/llm-client'
import type { TimerDependencies } from '../timers/single-timer'

/** The time a correction may take, longer for a longer text */
export const CORRECTION_TIMEOUT_BASE_MS = 60_000
export const CORRECTION_TIMEOUT_PER_CHAR_MS = 10
/**
 * Below the age at which the backend drops a selection run as abandoned
 * (`ABANDONED_RUN_AGE` in `services/selection_replace/coordinator.rs`): a
 * second press of the hotkey must still cancel a run that waits for the model
 */
export const CORRECTION_TIMEOUT_MAX_MS = 150_000

export const correctionTimeoutFor = (text: string) =>
  Math.min(
    CORRECTION_TIMEOUT_BASE_MS + text.length * CORRECTION_TIMEOUT_PER_CHAR_MS,
    CORRECTION_TIMEOUT_MAX_MS
  )

/** The model did not answer in time; the request was aborted */
export class CorrectionTimeoutError extends LlmError {
  constructor() {
    // an empty detail: the localized timeout summary says it all
    super('timeout', '')
    this.name = 'CorrectionTimeoutError'
  }
}

type Correct = (text: string, signal: AbortSignal) => Promise<string>

/**
 * Bounds each correction by `correctionTimeoutFor`. A hung connection may
 * ignore the abort, so the timeout rejects on its own
 */
export function withCorrectionTimeout(
  correct: Correct,
  timers: TimerDependencies = {}
): Correct {
  const setTimer =
    timers.setTimer ?? ((run, delayMs) => globalThis.setTimeout(run, delayMs))
  const clearTimer =
    timers.clearTimer ??
    ((timer) => globalThis.clearTimeout(timer as ReturnType<typeof setTimeout>))
  return (text, signal) => {
    const timeout = new AbortController()
    const combined = AbortSignal.any([signal, timeout.signal])
    let timer: unknown
    return new Promise<string>((resolve, reject) => {
      timer = setTimer(() => {
        reject(new CorrectionTimeoutError())
        timeout.abort()
      }, correctionTimeoutFor(text))
      correct(text, combined).then(resolve, reject)
    }).finally(() => clearTimer(timer))
  }
}
