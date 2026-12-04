import {
  type TimerDependencies,
  createSingleTimer,
} from '../timers/single-timer'

const DEFAULT_PRECORRECTION_DELAY_MS = 1000

export interface QuickCorrectionDependencies extends TimerDependencies {
  correct: (text: string, signal: AbortSignal) => Promise<string>
  /** Idle time after the last edit before a speculative correction starts */
  precorrectionDelayMs?: number
}

export class CorrectionAbortedError extends Error {
  constructor() {
    super('Correction aborted')
    this.name = 'CorrectionAbortedError'
  }
}

export const isCorrectionAborted = (error: unknown): boolean =>
  error instanceof CorrectionAbortedError

interface CorrectionRun {
  controller: AbortController
  promise: Promise<string>
  callerCount: number
  /** Left by `invalidate` to the callers waiting for it */
  isOrphan?: boolean
}

/** Shares requests for the same text while giving each caller its own lifetime. */
export function createQuickCorrection(deps: QuickCorrectionDependencies) {
  const timer = createSingleTimer(deps)
  const precorrectionDelayMs =
    deps.precorrectionDelayMs ?? DEFAULT_PRECORRECTION_DELAY_MS

  const runs = new Map<string, CorrectionRun>()
  let speculativeText: string | null = null
  let cachedCorrection: { text: string; result: string } | null = null
  let isDisposed = false
  // settings changes; a result of a run under older settings is not cached
  let generation = 0

  const getCachedCorrection = (text: string): string | undefined =>
    cachedCorrection?.text === text ? cachedCorrection.result : undefined

  const abort = (text: string, run: CorrectionRun) => {
    if (runs.get(text) === run) runs.delete(text)
    run.controller.abort()
  }

  const getRun = (text: string): CorrectionRun => {
    const existing = runs.get(text)
    if (existing) return existing

    const controller = new AbortController()
    const runGeneration = generation
    const finish = () => {
      if (runs.get(text) === run) {
        runs.delete(text)
        if (speculativeText === text) speculativeText = null
      }
    }
    const response = new Promise<string>((resolve, reject) => {
      controller.signal.addEventListener(
        'abort',
        () => reject(new CorrectionAbortedError()),
        { once: true }
      )
      deps.correct(text, controller.signal).then(resolve, reject)
    })
    const run: CorrectionRun = {
      controller,
      callerCount: 0,
      promise: response
        .then((result) => {
          if (controller.signal.aborted) throw new CorrectionAbortedError()
          if (runGeneration === generation) cachedCorrection = { text, result }
          return result
        })
        .finally(finish),
    }
    runs.set(text, run)
    return run
  }

  const correct = async (
    text: string,
    signal?: AbortSignal
  ): Promise<string> => {
    if (isDisposed || signal?.aborted) throw new CorrectionAbortedError()
    timer.stop()
    const cached = getCachedCorrection(text)
    if (cached !== undefined) return cached

    const run = getRun(text)
    run.callerCount++
    // A submitted correction takes ownership from the speculative request.
    if (speculativeText === text) speculativeText = null

    let onAbort: (() => void) | undefined
    try {
      if (!signal) return await run.promise
      const result = await new Promise<string>((resolve, reject) => {
        onAbort = () => reject(new CorrectionAbortedError())
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) onAbort()
        run.promise.then(resolve, reject)
      })
      if (signal.aborted) throw new CorrectionAbortedError()
      return result
    } finally {
      if (onAbort) signal?.removeEventListener('abort', onAbort)
      run.callerCount--
      if (
        !run.callerCount &&
        (run.isOrphan || (speculativeText !== text && runs.get(text) === run))
      )
        abort(text, run)
    }
  }

  const cancelPrecorrection = () => {
    timer.stop()
    if (speculativeText === null) return
    const text = speculativeText
    speculativeText = null
    const run = runs.get(text)
    if (run && !run.callerCount) abort(text, run)
  }

  const schedulePrecorrection = (text: string | null) => {
    if (isDisposed || (text !== null && speculativeText === text)) return
    cancelPrecorrection()
    if (
      text === null ||
      getCachedCorrection(text) !== undefined ||
      runs.has(text)
    )
      return

    timer.start(() => {
      if (getCachedCorrection(text) !== undefined || runs.has(text)) return
      speculativeText = text
      // The submission reports its own failure.
      void getRun(text).promise.catch(() => {})
    }, precorrectionDelayMs)
  }

  /**
   * Forgets what was corrected under the old settings. A run somebody waits for
   * goes on to answer them, but nobody else joins or reuses it
   */
  const invalidate = () => {
    cancelPrecorrection()
    generation++
    for (const [text, run] of runs) {
      if (run.callerCount) {
        run.isOrphan = true
        runs.delete(text)
      } else abort(text, run)
    }
    cachedCorrection = null
  }

  const dispose = () => {
    isDisposed = true
    cancelPrecorrection()
    for (const [text, run] of runs) abort(text, run)
    cachedCorrection = null
  }

  return {
    correct,
    getCachedCorrection,
    schedulePrecorrection,
    cancelPrecorrection,
    invalidate,
    dispose,
  }
}
