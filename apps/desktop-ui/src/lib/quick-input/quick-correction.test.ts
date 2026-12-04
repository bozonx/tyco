import { describe, expect, it, vi } from 'vitest'

import { createQuickCorrection, isCorrectionAborted } from './quick-correction'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function setup() {
  const calls: {
    text: string
    signal: AbortSignal
    result: ReturnType<typeof deferred<string>>
  }[] = []
  const correct = vi.fn((text: string, signal: AbortSignal) => {
    const result = deferred<string>()
    calls.push({ text, signal, result })
    return result.promise
  })
  let timerCallback: (() => void) | null = null
  const model = createQuickCorrection({
    correct,
    setTimer: (callback) => {
      timerCallback = callback
      return 1
    },
    clearTimer: () => {
      timerCallback = null
    },
  })
  const fireTimer = () => {
    const callback = timerCallback
    timerCallback = null
    callback?.()
  }
  return { model, correct, calls, fireTimer, hasTimer: () => !!timerCallback }
}

describe('createQuickCorrection', () => {
  it('shares a running correction of the same text', async () => {
    const { model, correct, calls } = setup()

    const first = model.correct('text')
    const second = model.correct('text')
    calls[0].result.resolve('fixed')

    await expect(first).resolves.toBe('fixed')
    await expect(second).resolves.toBe('fixed')
    expect(correct).toHaveBeenCalledTimes(1)
  })

  it('reuses a finished correction without a new request', async () => {
    const { model, correct, calls } = setup()

    const first = model.correct('text')
    calls[0].result.resolve('fixed')
    await first

    await expect(model.correct('text')).resolves.toBe('fixed')
    expect(model.getCachedCorrection('text')).toBe('fixed')
    expect(model.getCachedCorrection('other')).toBeUndefined()
    expect(correct).toHaveBeenCalledTimes(1)
  })

  it('keeps explicit corrections for different texts independent', async () => {
    const { model, calls } = setup()
    const first = model.correct('old')
    const second = model.correct('new')
    expect(calls[0].signal.aborted).toBe(false)
    calls[0].result.resolve('fixed old')
    calls[1].result.resolve('fixed new')
    await expect(first).resolves.toBe('fixed old')
    await expect(second).resolves.toBe('fixed new')
  })

  it('rejects an aborted run even when the request layer resolves', async () => {
    const { model, calls } = setup()

    const pending = model.correct('text')
    model.dispose()
    calls[0].result.resolve('partial')

    await expect(pending).rejects.toSatisfy(isCorrectionAborted)
    expect(model.getCachedCorrection('text')).toBeUndefined()
  })

  it('passes real failures through and allows a retry', async () => {
    const { model, correct, calls } = setup()

    const pending = model.correct('text')
    calls[0].result.reject(new Error('offline'))
    await expect(pending).rejects.toThrow('offline')

    void model.correct('text')
    expect(correct).toHaveBeenCalledTimes(2)
  })

  it('corrects speculatively after a pause and drops stale work on edits', async () => {
    const { model, correct, calls, fireTimer, hasTimer } = setup()

    model.schedulePrecorrection('draft')
    expect(correct).not.toHaveBeenCalled()
    fireTimer()
    expect(calls[0].text).toBe('draft')

    model.schedulePrecorrection('draft more')
    expect(calls[0].signal.aborted).toBe(true)
    expect(hasTimer()).toBe(true)

    model.schedulePrecorrection(null)
    expect(hasTimer()).toBe(false)
  })

  it('lets the submit take over a speculative run', async () => {
    const { model, correct, calls, fireTimer } = setup()

    model.schedulePrecorrection('text')
    fireTimer()
    const submitted = model.correct('text')
    calls[0].result.resolve('fixed')

    await expect(submitted).resolves.toBe('fixed')
    expect(correct).toHaveBeenCalledTimes(1)
  })
})

describe('correction caller cancellation', () => {
  it('rejects only the caller that cancels a shared correction', async () => {
    const { model, calls } = setup()
    const controller = new AbortController()
    const cancelled = model.correct('Same text', controller.signal)
    const remaining = model.correct('Same text')
    controller.abort()
    await expect(cancelled).rejects.toSatisfy(isCorrectionAborted)
    expect(calls[0].signal.aborted).toBe(false)
    calls[0].result.resolve('Same text.')
    await expect(remaining).resolves.toBe('Same text.')
  })

  it('keeps a submitted correction running when the next draft is scheduled', async () => {
    const { model, calls, fireTimer } = setup()
    model.schedulePrecorrection('Draft')
    fireTimer()
    const submitted = model.correct('Draft')
    model.schedulePrecorrection('Next draft')
    fireTimer()
    model.cancelPrecorrection()
    expect(calls[0].signal.aborted).toBe(false)
    expect(calls[1].signal.aborted).toBe(true)
    calls[0].result.resolve('Draft.')
    await expect(submitted).resolves.toBe('Draft.')
  })

  it('does not start a correction for an already aborted signal', async () => {
    const { model, correct } = setup()
    const controller = new AbortController()
    controller.abort()
    await expect(
      model.correct('text', controller.signal)
    ).rejects.toMatchObject({ name: 'CorrectionAbortedError' })
    expect(correct).not.toHaveBeenCalled()
  })

  it('removes the abort listener after completion', async () => {
    const { model, calls } = setup()
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const first = model.correct('first', controller.signal)
    calls[0].result.resolve('fixed')
    await first
    const second = model.correct('second')
    controller.abort()
    expect(calls[1].signal.aborted).toBe(false)
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
    calls[1].result.resolve('second fixed')
    await second
  })

  it('does not let an obsolete caller abort the replacement request', async () => {
    const { model, calls } = setup()
    const controller = new AbortController()
    const first = model.correct('first', controller.signal)
    const rejected = expect(first).rejects.toMatchObject({
      name: 'CorrectionAbortedError',
    })
    const second = model.correct('second')
    controller.abort()
    expect(calls[1].signal.aborted).toBe(false)
    calls[0].result.resolve('obsolete')
    calls[1].result.resolve('current')
    await rejected
    await expect(second).resolves.toBe('current')
  })
})

describe('correction cache invalidation', () => {
  it('drops cached results and keeps a request somebody waits for', async () => {
    const { model, calls, correct } = setup()
    const first = model.correct('text')
    calls[0].result.resolve('old rules')
    await first
    model.cancelPrecorrection()
    expect(model.getCachedCorrection('text')).toBe('old rules')
    model.invalidate()
    expect(model.getCachedCorrection('text')).toBeUndefined()
    const pending = model.correct('text')
    model.invalidate()
    expect(calls[1].signal.aborted).toBe(false)
    // a caller after the change does not join the run under the old settings
    const fresh = model.correct('text')
    expect(correct).toHaveBeenCalledTimes(3)
    calls[1].result.resolve('late result')
    expect(await pending).toBe('late result')
    expect(model.getCachedCorrection('text')).toBeUndefined()
    calls[2].result.resolve('new rules')
    expect(await fresh).toBe('new rules')
    expect(model.getCachedCorrection('text')).toBe('new rules')
  })

  it('aborts a request left by invalidate once its caller leaves', async () => {
    const { model, calls } = setup()
    const controller = new AbortController()
    const pending = model.correct('text', controller.signal)
    model.invalidate()
    controller.abort()
    await expect(pending).rejects.toSatisfy(isCorrectionAborted)
    expect(calls[0].signal.aborted).toBe(true)
  })

  it('aborts a speculative request without callers', () => {
    const { model, calls, fireTimer } = setup()
    model.schedulePrecorrection('text')
    fireTimer()
    model.invalidate()
    expect(calls[0].signal.aborted).toBe(true)
  })
})
