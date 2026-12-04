import { describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_BOUNDARY_COOLDOWN_MS,
  DEFAULT_FINAL_REQUEST_TIMEOUT_MS,
  DEFAULT_LIVE_DEBOUNCE_MS,
  DEFAULT_LIVE_REQUEST_TIMEOUT_MS,
  DEFAULT_MIN_LIVE_LENGTH,
  DEFAULT_TYPING_TIMEOUT_MS,
  LiveCorrectionTimeoutError,
  createLiveCorrection,
} from './live-correction'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface TestSetupOptions {
  debounceMs?: number
  boundaryCooldownMs?: number
  typingTimeoutMs?: number
  minLength?: number
  requestTimeoutPerCharMs?: number
}

function setup(options: TestSetupOptions = {}) {
  let currentTime = 1000
  let nextTimerId = 1
  const timers = new Map<number, { run: () => void; delay: number }>()
  const debounceMs = options.debounceMs ?? DEFAULT_LIVE_DEBOUNCE_MS
  const requestTimeoutMs = DEFAULT_LIVE_REQUEST_TIMEOUT_MS
  const finalRequestTimeoutMs = DEFAULT_FINAL_REQUEST_TIMEOUT_MS

  const deps = {
    correct: vi.fn(
      async (text: string, _signal: AbortSignal) => `Fixed: ${text}`
    ),
    setTimer: vi.fn((run: () => void, delay: number) => {
      const id = nextTimerId++
      timers.set(id, { run, delay })
      return id
    }),
    clearTimer: vi.fn((id: unknown) => {
      timers.delete(id as number)
    }),
    now: vi.fn(() => currentTime),
    debounceMs,
    boundaryCooldownMs:
      options.boundaryCooldownMs ?? DEFAULT_BOUNDARY_COOLDOWN_MS,
    typingTimeoutMs: options.typingTimeoutMs ?? DEFAULT_TYPING_TIMEOUT_MS,
    minLength: options.minLength ?? DEFAULT_MIN_LIVE_LENGTH,
    requestTimeoutMs,
    finalRequestTimeoutMs,
    requestTimeoutPerCharMs: options.requestTimeoutPerCharMs ?? 0,
  }

  const model = createLiveCorrection(deps)

  const advanceTime = (ms: number) => {
    currentTime += ms
  }

  const fireTimerWithDelay = (delay: number) => {
    for (const [id, timer] of timers) {
      if (timer.delay !== delay) continue
      timers.delete(id)
      timer.run()
      return true
    }
    return false
  }

  const fireTimer = () => fireTimerWithDelay(debounceMs)
  const fireRequestTimeout = () => fireTimerWithDelay(requestTimeoutMs)
  const fireFinalRequestTimeout = () =>
    fireTimerWithDelay(finalRequestTimeoutMs)
  const hasDebounceTimer = () =>
    [...timers.values()].some((timer) => timer.delay === debounceMs)

  return {
    deps,
    model,
    advanceTime,
    fireTimer,
    fireRequestTimeout,
    fireFinalRequestTimeout,
    hasDebounceTimer,
    getCurrentTime: () => currentTime,
  }
}

describe('createLiveCorrection', () => {
  it('keeps the ready preview when the draft returns to its cached text', async () => {
    const { deps, model, fireTimer } = setup()
    const later = deferred<string>()
    deps.correct.mockResolvedValueOnce('First correction.')
    deps.correct.mockReturnValueOnce(later.promise)
    await model.getFinalCorrection('First draft.')
    model.handleInput('Second draft.')
    fireTimer()
    model.handleInput('First draft.')
    expect(deps.correct.mock.calls[1]?.[1].aborted).toBe(true)
    later.resolve('Second correction.')
    await Promise.resolve()
    expect(model.status.value).toBe('ready')
    expect(model.getCachedCorrection('First draft.')).toBe('First correction.')
    expect(fireTimer()).toBe(false)
  })

  it('starts in idle status with empty corrected text', () => {
    const { model } = setup()
    expect(model.status.value).toBe('idle')
    expect(model.correctedText.value).toBe('')
  })

  it('resets when text is empty or blank', () => {
    const { deps, model } = setup()
    model.handleInput('   ')
    expect(deps.setTimer).not.toHaveBeenCalled()
    expect(model.status.value).toBe('idle')
    expect(model.correctedText.value).toBe('')
  })

  it('skips speculative requests for text shorter than minLength', () => {
    const { deps, model } = setup({ minLength: 4 })
    model.handleInput('Hi')
    expect(deps.setTimer).not.toHaveBeenCalled()
    expect(deps.correct).not.toHaveBeenCalled()
  })

  it('debounces rapid typing and summarizes remaining characters once paused', async () => {
    const { deps, model, fireTimer, advanceTime } = setup()

    model.handleInput('Hell')
    expect(deps.setTimer).toHaveBeenCalledOnce()
    expect(deps.correct).not.toHaveBeenCalled()

    advanceTime(100)
    model.handleInput('Hello')
    expect(deps.clearTimer).toHaveBeenCalledOnce()
    expect(deps.setTimer).toHaveBeenCalledTimes(2)

    // User stops typing, debounce timer triggers
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()

    expect(deps.correct).toHaveBeenCalledOnce()
    expect(deps.correct).toHaveBeenCalledWith('Hello', expect.any(AbortSignal))
    expect(model.status.value).toBe('loading')

    await vi.waitFor(() => expect(model.status.value).toBe('ready'))
    expect(model.correctedText.value).toBe('Fixed: Hello')

    // If user paused and doesn't type further, no new request is sent
    model.handleInput('Hello')
    expect(deps.correct).toHaveBeenCalledOnce()
  })

  it('does not trigger a duplicate request when the user accepts the corrected text', async () => {
    const { deps, model, fireTimer, advanceTime } = setup()

    model.handleInput('Helo world')
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()

    await vi.waitFor(() => expect(model.status.value).toBe('ready'))
    expect(model.correctedText.value).toBe('Fixed: Helo world')
    expect(deps.correct).toHaveBeenCalledOnce()

    // User clicks preview to accept the corrected text into the input
    model.handleInput('Fixed: Helo world')
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()

    expect(deps.correct).toHaveBeenCalledOnce()
    expect(model.status.value).toBe('ready')
    expect(model.getCachedCorrection('Fixed: Helo world')).toBe(
      'Fixed: Helo world'
    )
    model.handleInput('Helo world')
    expect(model.getCachedCorrection('Helo world')).toBe('Fixed: Helo world')
    expect(fireTimer()).toBe(false)
  })

  it('triggers early on sentence punctuation followed by a space', async () => {
    const { deps, model, advanceTime } = setup()

    advanceTime(DEFAULT_BOUNDARY_COOLDOWN_MS + 100)
    model.handleInput('Hello world. ')

    // Should fire immediately without waiting for debounce timer
    expect(deps.correct).toHaveBeenCalledOnce()
    expect(deps.correct).toHaveBeenCalledWith(
      'Hello world. ',
      expect.any(AbortSignal)
    )
    expect(model.status.value).toBe('loading')

    await vi.waitFor(() => expect(model.status.value).toBe('ready'))
    expect(model.correctedText.value).toBe('Fixed: Hello world. ')
  })

  it('triggers on word boundary when typing continues past timeout', async () => {
    const { deps, model, advanceTime, fireTimer } = setup()

    advanceTime(DEFAULT_BOUNDARY_COOLDOWN_MS + 100)
    model.handleInput('Start')
    advanceTime(DEFAULT_TYPING_TIMEOUT_MS + 100)
    model.handleInput('Start continuing ')

    expect(deps.correct).toHaveBeenCalledOnce()
    expect(deps.correct).toHaveBeenCalledWith(
      'Start continuing ',
      expect.any(AbortSignal)
    )

    // User adds more characters, pauses: summarized on debounce
    await vi.waitFor(() => expect(model.status.value).toBe('ready'))
    model.handleInput('Start continuing more')
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()

    expect(deps.correct).toHaveBeenCalledTimes(2)
    expect(deps.correct).toHaveBeenLastCalledWith(
      'Start continuing more',
      expect.any(AbortSignal)
    )
  })

  it('respects boundary cooldown to prevent spamming requests', async () => {
    const { deps, model, advanceTime } = setup()

    advanceTime(DEFAULT_BOUNDARY_COOLDOWN_MS + 100)
    model.handleInput('Sentence one. ')
    expect(deps.correct).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(model.status.value).toBe('ready'))

    // Another punctuation typed immediately (less than cooldown)
    advanceTime(200)
    model.handleInput('Sentence one. Wait! ')
    // Should NOT trigger immediately; should schedule debounce instead
    expect(deps.correct).toHaveBeenCalledOnce()
    expect(deps.setTimer).toHaveBeenCalled()
  })

  it('coalesces typing while a request is in flight and schedules follow-up on completion', async () => {
    const { deps, model, fireTimer, advanceTime } = setup()
    const firstRequest = deferred<string>()
    deps.correct.mockImplementationOnce(() => firstRequest.promise)

    model.handleInput('Part1')
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()

    expect(deps.correct).toHaveBeenCalledTimes(1)
    const firstSignal = deps.correct.mock.calls[0]![1] as AbortSignal
    expect(firstSignal.aborted).toBe(false)

    // User continues typing while first request is still running
    advanceTime(DEFAULT_BOUNDARY_COOLDOWN_MS + 100)
    model.handleInput('Part1 completed. ')
    expect(firstSignal.aborted).toBe(false)
    expect(deps.correct).toHaveBeenCalledTimes(1)

    // First request finishes, but its result is already outdated.
    firstRequest.resolve('Fixed: Part1')
    await vi.waitFor(() => expect(model.status.value).toBe('idle'))
    expect(model.correctedText.value).toBe('Fixed: Part1')

    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()
    expect(deps.correct).toHaveBeenCalledTimes(2)
    expect(deps.correct).toHaveBeenLastCalledWith(
      'Part1 completed. ',
      expect.any(AbortSignal)
    )
  })

  it('aborts stale in-flight request when getFinalCorrection is called with newer text', async () => {
    const { deps, model, fireTimer, advanceTime } = setup()
    const firstRequest = deferred<string>()
    deps.correct.mockImplementationOnce(() => firstRequest.promise)

    model.handleInput('Part1')
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()

    const firstSignal = deps.correct.mock.calls[0]![1] as AbortSignal
    expect(firstSignal.aborted).toBe(false)

    const finalResult = await model.getFinalCorrection('Part1 and Part2')
    expect(firstSignal.aborted).toBe(true)
    expect(finalResult).toBe('Fixed: Part1 and Part2')
  })

  it('provides getFinalCorrection from cache if already resolved', async () => {
    const { deps, model, fireTimer, advanceTime } = setup()

    model.handleInput('Complete sentence')
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()
    await vi.waitFor(() => expect(model.status.value).toBe('ready'))

    // getFinalCorrection resolves immediately without extra call
    const finalResult = await model.getFinalCorrection('Complete sentence')
    expect(finalResult).toBe('Fixed: Complete sentence')
    expect(deps.correct).toHaveBeenCalledOnce()
  })

  it('keeps the preview unavailable after changing or shortening its source', async () => {
    const { model } = setup()
    await model.getFinalCorrection('Original text')
    for (const text of ['Original text plus more', 'Hi']) {
      model.handleInput(text)
      expect(model.status.value).toBe('idle')
      expect(model.getCachedCorrection(text)).toBeUndefined()
    }
  })

  it('does not reschedule old input after an explicit request for newer text', async () => {
    const { model, deps, hasDebounceTimer } = setup()
    model.handleInput('Older text')
    await model.getFinalCorrection('Current text')
    expect(deps.correct).toHaveBeenCalledExactlyOnceWith(
      'Current text',
      expect.any(AbortSignal)
    )
    expect(hasDebounceTimer()).toBe(false)
  })

  it('awaits in-flight request on getFinalCorrection', async () => {
    const { deps, model, fireTimer, advanceTime } = setup()
    const inFlight = deferred<string>()
    deps.correct.mockImplementationOnce(() => inFlight.promise)

    model.handleInput('Pending input')
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()

    expect(model.status.value).toBe('loading')
    const finalPromise = model.getFinalCorrection('Pending input')
    expect(deps.setTimer).toHaveBeenLastCalledWith(
      expect.any(Function),
      DEFAULT_FINAL_REQUEST_TIMEOUT_MS
    )
    expect(deps.correct).toHaveBeenCalledOnce()
    inFlight.resolve('Fixed: Pending input')

    const result = await finalPromise
    expect(result).toBe('Fixed: Pending input')
  })

  it('sends immediate request on getFinalCorrection if pending characters were not sent', async () => {
    const { deps, model } = setup()

    model.handleInput('Fast typed text')
    // Enter pressed before debounce fires
    const result = await model.getFinalCorrection('Fast typed text')
    expect(deps.correct).toHaveBeenCalledWith(
      'Fast typed text',
      expect.any(AbortSignal)
    )
    expect(result).toBe('Fixed: Fast typed text')
  })

  it('propagates errors on getFinalCorrection instead of returning uncorrected text', async () => {
    const { deps, model } = setup()
    deps.correct.mockRejectedValueOnce(new Error('Network error'))

    await expect(model.getFinalCorrection('Broken text')).rejects.toThrow(
      'Network error'
    )
  })

  it('handles errors cleanly without breaking state', async () => {
    const { deps, model, fireTimer, advanceTime } = setup()
    deps.correct.mockRejectedValueOnce(new Error('Network error'))

    model.handleInput('Broken')
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()

    await vi.waitFor(() => expect(model.status.value).toBe('error'))
    expect(model.error.value).toBeInstanceOf(Error)
  })

  it('times out a hung speculative request and reports an error', async () => {
    const { deps, model, fireTimer, fireRequestTimeout, advanceTime } = setup()
    // a dead connection: the request never settles, even when aborted
    deps.correct.mockImplementationOnce(() => new Promise<string>(() => {}))

    model.handleInput('Hanging text')
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()
    expect(model.status.value).toBe('loading')
    const signal = deps.correct.mock.calls[0]![1] as AbortSignal

    expect(fireRequestTimeout()).toBe(true)
    await vi.waitFor(() => expect(model.status.value).toBe('error'))
    expect(model.error.value).toBeInstanceOf(LiveCorrectionTimeoutError)
    expect(signal.aborted).toBe(true)
  })

  it('does not retry a failed text by itself but corrects newer typing', async () => {
    const { deps, model, fireTimer, hasDebounceTimer, advanceTime } = setup()
    deps.correct.mockRejectedValueOnce(new Error('Network error'))

    model.handleInput('Offline text')
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()
    await vi.waitFor(() => expect(model.status.value).toBe('error'))
    expect(hasDebounceTimer()).toBe(false)

    model.handleInput('Offline text more')
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()
    expect(deps.correct).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(model.status.value).toBe('ready'))
    expect(model.correctedText.value).toBe('Fixed: Offline text more')
  })

  it('corrects text typed during a timed-out request once it fails', async () => {
    const {
      deps,
      model,
      fireTimer,
      fireRequestTimeout,
      hasDebounceTimer,
      advanceTime,
    } = setup()
    deps.correct.mockImplementationOnce(() => new Promise<string>(() => {}))

    model.handleInput('First part')
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()
    model.handleInput('First part and more')
    expect(deps.correct).toHaveBeenCalledOnce()

    fireRequestTimeout()
    await vi.waitFor(() => expect(model.status.value).toBe('idle'))
    expect(hasDebounceTimer()).toBe(true)
    fireTimer()
    expect(deps.correct).toHaveBeenLastCalledWith(
      'First part and more',
      expect.any(AbortSignal)
    )
  })

  it('bounds the final correction by its own, longer timeout', async () => {
    const { deps, model, fireRequestTimeout, fireFinalRequestTimeout } = setup()
    deps.correct.mockImplementationOnce(() => new Promise<string>(() => {}))

    const final = model.getFinalCorrection('Final text')
    expect(fireRequestTimeout()).toBe(false)
    expect(fireFinalRequestTimeout()).toBe(true)
    await expect(final).rejects.toBeInstanceOf(LiveCorrectionTimeoutError)
    expect(model.status.value).toBe('error')
  })

  it('retries a failed text when the final correction is requested', async () => {
    const { deps, model, fireTimer, advanceTime } = setup()
    deps.correct.mockRejectedValueOnce(new Error('Network error'))

    model.handleInput('Retry me')
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()
    await vi.waitFor(() => expect(model.status.value).toBe('error'))

    await expect(model.getFinalCorrection('Retry me')).resolves.toBe(
      'Fixed: Retry me'
    )
    expect(model.status.value).toBe('ready')
  })

  it('gives a longer text a longer preview timeout', () => {
    const { deps, model, fireTimer, advanceTime } = setup({
      requestTimeoutPerCharMs: 10,
    })
    deps.correct.mockImplementationOnce(() => new Promise<string>(() => {}))
    const text = 'x'.repeat(1000)
    model.handleInput(text)
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()
    const delays = deps.setTimer.mock.calls.map(([, delay]) => delay)
    expect(delays).toContain(DEFAULT_LIVE_REQUEST_TIMEOUT_MS + 10_000)
  })

  it.each(['Done…\n', 'Line\n', '終わり。'])(
    'corrects at once at the end of a sentence or line: %j',
    (text) => {
      const { deps, model, advanceTime } = setup()
      advanceTime(DEFAULT_BOUNDARY_COOLDOWN_MS)
      model.handleInput(text)
      expect(deps.correct).toHaveBeenCalledWith(text, expect.any(AbortSignal))
    }
  )

  it('keeps a final correction across a settings change without caching it', async () => {
    const { deps, model } = setup()
    let resolve!: (value: string) => void
    deps.correct.mockImplementationOnce(
      () => new Promise<string>((res) => (resolve = res))
    )
    const final = model.getFinalCorrection('Final text')
    model.invalidate()
    const signal = deps.correct.mock.calls[0]![1] as AbortSignal
    expect(signal.aborted).toBe(false)
    resolve('Old rules')
    await expect(final).resolves.toBe('Old rules')
    expect(model.getCachedCorrection('Final text')).toBeUndefined()
  })

  it('aborts a preview on a settings change', () => {
    const { deps, model, fireTimer, advanceTime } = setup()
    deps.correct.mockImplementationOnce(() => new Promise<string>(() => {}))
    model.handleInput('Preview text')
    advanceTime(DEFAULT_LIVE_DEBOUNCE_MS)
    fireTimer()
    model.invalidate()
    const signal = deps.correct.mock.calls[0]![1] as AbortSignal
    expect(signal.aborted).toBe(true)
    expect(model.status.value).toBe('idle')
  })

  it('cancels and resets on dispose', () => {
    const { deps, model } = setup()
    model.handleInput('Hello')
    model.dispose()

    expect(deps.clearTimer).toHaveBeenCalled()
    expect(model.status.value).toBe('idle')
    expect(model.correctedText.value).toBe('')
  })
})
