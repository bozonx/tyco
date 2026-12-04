import { ref } from 'vue'
import { APP_CONFIG } from '@tyco/shared'

import { isLongEnoughForCorrection } from '../correction/correction-length'
import { LlmError } from '../llm/llm-client'
import { CorrectionAbortedError } from './quick-correction'
import {
  type TimerDependencies,
  createSingleTimer,
} from '../timers/single-timer'

export const DEFAULT_LIVE_DEBOUNCE_MS = 900
export const DEFAULT_BOUNDARY_COOLDOWN_MS = 2000
export const DEFAULT_TYPING_TIMEOUT_MS = 3500
export const DEFAULT_MIN_LIVE_LENGTH = APP_CONFIG.minCorrectionLength
/** A speculative request that hangs must not block live correction for long */
export const DEFAULT_LIVE_REQUEST_TIMEOUT_MS = 15_000
/** The final correction the user waits for may take longer than a preview */
export const DEFAULT_FINAL_REQUEST_TIMEOUT_MS = 60_000
/**
 * A longer text takes the model longer to write back: without this a long text
 * on a slow model would time out on every preview
 */
export const DEFAULT_REQUEST_TIMEOUT_PER_CHAR_MS = 10
/** Ends a sentence or a line: the moment a preview is worth the request */
const BOUNDARY_PATTERN = /(?:[.!?…]\s+|\n|[。！？])$/u

export type LiveCorrectionStatus = 'idle' | 'loading' | 'ready' | 'error'

/** The model did not answer in time; the request was aborted */
export class LiveCorrectionTimeoutError extends LlmError {
  constructor() {
    // an empty detail: the localized timeout summary says it all
    super('timeout', '')
    this.name = 'LiveCorrectionTimeoutError'
  }
}

export interface LiveCorrectionDependencies extends TimerDependencies {
  correct: (text: string, signal: AbortSignal) => Promise<string>
  debounceMs?: number
  boundaryCooldownMs?: number
  typingTimeoutMs?: number
  minLength?: number
  requestTimeoutMs?: number
  finalRequestTimeoutMs?: number
  requestTimeoutPerCharMs?: number
  now?: () => number
}

interface ActiveRun {
  text: string
  controller: AbortController
  promise: Promise<string>
  extendDeadline: () => void
  /** Somebody waits for it: a settings change does not abort it */
  isFinal: boolean
  /** Started under settings changed since: its result is not kept */
  isOutdated?: boolean
}

/**
 * Manages live, speculative text correction for quick text input:
 *
 * - Debounces rapid typing and skips very short fragments.
 * - Triggers early on sentence boundaries (punctuation + space) and word
 *   boundaries after sustained typing.
 * - Coalesces typing while a request is already in flight instead of aborting it
 *   mid-stream, preserving intermediate feedback and token budget.
 * - Avoids duplicate requests when text has not changed, is already resolved, or
 *   matches the accepted correction.
 * - Bounds every request by a timeout, so a dead connection fails fast instead of
 *   freezing the preview, and does not retry a failed text on its own.
 */
export function createLiveCorrection(deps: LiveCorrectionDependencies) {
  const timer = createSingleTimer(deps)
  const requestTimer = createSingleTimer(deps)
  const now = deps.now ?? (() => Date.now())
  const debounceMs = deps.debounceMs ?? DEFAULT_LIVE_DEBOUNCE_MS
  const boundaryCooldownMs =
    deps.boundaryCooldownMs ?? DEFAULT_BOUNDARY_COOLDOWN_MS
  const typingTimeoutMs = deps.typingTimeoutMs ?? DEFAULT_TYPING_TIMEOUT_MS
  const minLength = deps.minLength ?? DEFAULT_MIN_LIVE_LENGTH
  const requestTimeoutMs =
    deps.requestTimeoutMs ?? DEFAULT_LIVE_REQUEST_TIMEOUT_MS
  const finalRequestTimeoutMs =
    deps.finalRequestTimeoutMs ?? DEFAULT_FINAL_REQUEST_TIMEOUT_MS
  const timeoutPerCharMs =
    deps.requestTimeoutPerCharMs ?? DEFAULT_REQUEST_TIMEOUT_PER_CHAR_MS
  const previewTimeoutFor = (text: string) =>
    Math.min(
      requestTimeoutMs + text.length * timeoutPerCharMs,
      finalRequestTimeoutMs
    )
  const finalTimeoutFor = (text: string) =>
    finalRequestTimeoutMs + text.length * timeoutPerCharMs

  const status = ref<LiveCorrectionStatus>('idle')
  const correctedText = ref<string>('')
  /** The text `correctedText` is the correction of */
  const resolvedText = ref<string>('')
  const error = ref<unknown>(null)

  let isDisposed = false
  let activeRun: ActiveRun | null = null
  let lastRequestedText = ''
  // a failed text is not retried on its own: offline, it would fail forever
  let lastFailedText = ''
  let lastRequestTime = 0
  let typingStartTime = 0
  let latestText = ''

  const abortActive = () => {
    if (activeRun) {
      requestTimer.stop()
      activeRun.controller.abort()
      activeRun = null
      lastRequestedText = resolvedText.value
    }
  }

  const getCachedCorrection = (text: string): string | undefined => {
    if (!correctedText.value) return undefined
    if (text === resolvedText.value || text === correctedText.value) {
      return correctedText.value
    }
    return undefined
  }

  const canRequest = (text: string) =>
    !activeRun &&
    isLongEnoughForCorrection(text, minLength) &&
    getCachedCorrection(text) === undefined &&
    text !== lastRequestedText &&
    text !== lastFailedText

  const schedulePending = () => {
    if (isDisposed || !canRequest(latestText)) return
    timer.start(() => {
      if (canRequest(latestText)) {
        // the failure lands in `error` and `status`, where the UI shows it
        void sendRequest(latestText).catch(() => {})
      }
    }, debounceMs)
  }

  const sendRequest = (text: string, isFinal = false): Promise<string> => {
    const timeoutMs = isFinal ? finalTimeoutFor(text) : previewTimeoutFor(text)
    if (isDisposed) return Promise.reject(new CorrectionAbortedError())

    abortActive()

    const controller = new AbortController()
    lastRequestedText = text
    lastRequestTime = now()
    typingStartTime = 0
    status.value = 'loading'
    error.value = null
    let isTimedOut = false

    // a hung connection may ignore the abort: the timeout rejects on its own
    let onTimeout!: () => void
    const request = new Promise<string>((resolve, reject) => {
      controller.signal.addEventListener(
        'abort',
        () => reject(new CorrectionAbortedError()),
        { once: true }
      )
      onTimeout = () => {
        isTimedOut = true
        reject(new LiveCorrectionTimeoutError())
        controller.abort()
      }
      requestTimer.start(onTimeout, timeoutMs)
      deps.correct(text, controller.signal).then(resolve, reject)
    })

    const run: ActiveRun = {
      text,
      controller,
      isFinal,
      extendDeadline: () => {
        run.isFinal = true
        requestTimer.start(onTimeout, finalTimeoutFor(text))
      },
      promise: request.then(
        (result) => {
          // a request layer may resolve with a partial or empty text on abort
          if (controller.signal.aborted) throw new CorrectionAbortedError()
          if (activeRun === run && run.isOutdated) {
            requestTimer.stop()
            activeRun = null
            status.value = 'idle'
            schedulePending()
          } else if (activeRun === run) {
            requestTimer.stop()
            activeRun = null
            resolvedText.value = text
            lastFailedText = ''
            correctedText.value = result
            status.value = text === latestText ? 'ready' : 'idle'
            schedulePending()
          }
          return result
        },
        (err: unknown) => {
          if (controller.signal.aborted && !isTimedOut)
            throw new CorrectionAbortedError()
          if (activeRun === run) {
            requestTimer.stop()
            activeRun = null
            lastRequestedText = resolvedText.value
            lastFailedText = text
            error.value = err
            status.value = text === latestText ? 'error' : 'idle'
            // the user kept typing meanwhile: the newer text gets its chance
            schedulePending()
          }
          throw err
        }
      ),
    }

    activeRun = run
    return run.promise
  }

  const handleInput = (text: string) => {
    if (isDisposed) return
    latestText = text

    if (!text.trim()) {
      reset()
      return
    }

    // Already resolved for this exact input or user accepted the corrected text
    const cached = getCachedCorrection(text)
    if (cached !== undefined) {
      timer.stop()
      abortActive()
      error.value = null
      status.value = 'ready'
      return
    }

    if (status.value !== 'loading' && text !== lastFailedText) {
      status.value = 'idle'
      error.value = null
    }

    if (!isLongEnoughForCorrection(text, minLength)) {
      timer.stop()
      return
    }

    // Coalesce while a request is already in flight; follow-up runs on completion
    if (activeRun) {
      timer.stop()
      return
    }

    if (typingStartTime === 0) {
      typingStartTime = now()
    }

    const timeSinceLastRequest = now() - lastRequestTime
    const isSentenceBoundary = BOUNDARY_PATTERN.test(text)
    const isTimeoutSpace =
      text.endsWith(' ') && now() - typingStartTime >= typingTimeoutMs

    const isBoundaryTrigger =
      (isSentenceBoundary || isTimeoutSpace) &&
      timeSinceLastRequest >= boundaryCooldownMs

    if (isBoundaryTrigger) {
      timer.stop()
      // the failure lands in `error` and `status`, where the UI shows it
      void sendRequest(text).catch(() => {})
      return
    }

    schedulePending()
  }

  const getFinalCorrection = async (text: string): Promise<string> => {
    if (!text.trim()) return ''
    latestText = text
    timer.stop()
    const cached = getCachedCorrection(text)
    if (cached !== undefined) {
      abortActive()
      status.value = 'ready'
      return cached
    }
    if (activeRun?.text === text) {
      activeRun.extendDeadline()
      return await activeRun.promise
    }
    // the user asked for it: a text that failed before is tried again
    return await sendRequest(text, true)
  }

  const cancel = () => {
    timer.stop()
    abortActive()
    if (status.value === 'loading') {
      status.value =
        getCachedCorrection(latestText) === undefined ? 'idle' : 'ready'
    }
  }

  const reset = () => {
    cancel()
    lastRequestedText = ''
    resolvedText.value = ''
    lastFailedText = ''
    correctedText.value = ''
    error.value = null
    status.value = 'idle'
    typingStartTime = 0
    latestText = ''
  }

  /**
   * Forgets what was corrected under the old settings. A final correction the
   * user waits for still answers them, but its result is not kept
   */
  const invalidate = () => {
    const run = activeRun
    if (!run?.isFinal) {
      reset()
      return
    }
    timer.stop()
    run.isOutdated = true
    lastRequestedText = ''
    resolvedText.value = ''
    lastFailedText = ''
    correctedText.value = ''
    error.value = null
  }

  const dispose = () => {
    isDisposed = true
    reset()
  }

  return {
    status,
    correctedText,
    resolvedText,
    error,
    getCachedCorrection,
    handleInput,
    getFinalCorrection,
    cancel,
    reset,
    invalidate,
    dispose,
  }
}
