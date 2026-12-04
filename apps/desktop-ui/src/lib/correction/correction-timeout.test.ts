import { describe, expect, it, vi } from 'vitest'

import {
  CORRECTION_TIMEOUT_BASE_MS,
  CORRECTION_TIMEOUT_MAX_MS,
  CorrectionTimeoutError,
  correctionTimeoutFor,
  withCorrectionTimeout,
} from './correction-timeout'

type Correct = (text: string, signal: AbortSignal) => Promise<string>

function setup(correct = vi.fn<Correct>(() => new Promise<string>(() => {}))) {
  const timers: { run: () => void; delayMs: number }[] = []
  const clearTimer = vi.fn()
  const corrected = withCorrectionTimeout(correct, {
    setTimer: (run, delayMs) => timers.push({ run, delayMs }),
    clearTimer,
  })
  return { correct, corrected, timers, clearTimer }
}

describe('withCorrectionTimeout', () => {
  it('rejects and aborts a request that takes too long', async () => {
    const { correct, corrected, timers } = setup()
    const pending = corrected('text', new AbortController().signal)
    expect(timers[0]!.delayMs).toBe(correctionTimeoutFor('text'))
    timers[0]!.run()
    await expect(pending).rejects.toBeInstanceOf(CorrectionTimeoutError)
    const signal = correct.mock.calls[0]![1]
    expect(signal.aborted).toBe(true)
  })

  it('passes the caller abort on and clears the timer on an answer', async () => {
    const { corrected, clearTimer } = setup(
      vi.fn<Correct>(async (_text, signal) => (signal.aborted ? '' : 'Fixed'))
    )
    await expect(corrected('text', new AbortController().signal)).resolves.toBe(
      'Fixed'
    )
    expect(clearTimer).toHaveBeenCalled()
  })

  it('gives a longer text more time, up to a limit', () => {
    expect(correctionTimeoutFor('')).toBe(CORRECTION_TIMEOUT_BASE_MS)
    expect(correctionTimeoutFor('x'.repeat(1000))).toBeGreaterThan(
      CORRECTION_TIMEOUT_BASE_MS
    )
    expect(correctionTimeoutFor('x'.repeat(1_000_000))).toBe(
      CORRECTION_TIMEOUT_MAX_MS
    )
  })
})
