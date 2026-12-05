import { describe, expect, it, vi } from 'vitest'

import {
  buildDialogTurns,
  turnTranslation,
  type DialogSegment,
} from './dialog-transcript'
import {
  createDialogTranslationQueue,
  type DialogTranslationRequest,
} from './dialog-translation'

function segment(
  id: string,
  side: DialogSegment['side'] = 'remote',
  startMs = 0
): DialogSegment {
  return {
    id,
    side,
    startMs,
    endMs: startMs,
    text: `text ${id}`,
    isFinal: true,
    translationState: 'idle',
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, resolve, reject }
}

describe('createDialogTranslationQueue', () => {
  it('translates segments of the other side in order with earlier context', async () => {
    const timeline = [
      segment('a'),
      segment('me', 'me'),
      segment('b', 'remote', 10_000),
      segment('c', 'remote', 20_000),
    ]
    const requests: DialogTranslationRequest[] = []
    const updates: [string, unknown][] = []
    const queue = createDialogTranslationQueue({
      getSegments: () => timeline,
      translate: async (request) => {
        requests.push(request)
        return ` ${request.text.toUpperCase()} `
      },
      targetLanguage: () => 'ru-RU',
      onUpdate: (id, patch) => updates.push([id, patch]),
      contextSize: 1,
    })
    for (const item of timeline) queue.enqueue(item)
    await queue.idle()
    expect(requests.map((request) => [request.text, request.context])).toEqual([
      ['text a', []],
      ['text b', [{ side: 'me', text: 'text me' }]],
      ['text c', [{ side: 'remote', text: 'text b' }]],
    ])
    expect(requests[0].targetLanguage).toBe('ru-RU')
    expect(updates.filter(([id]) => id === 'b')).toEqual([
      ['b', { translationState: 'pending' }],
      ['b', { translationState: 'complete', translation: 'TEXT B' }],
    ])
    expect(updates.some(([id]) => id === 'me')).toBe(false)
  })

  it('keeps each waiting translation attached to its own segment', async () => {
    const first = deferred<string>()
    const requests: string[] = []
    const updates: [string, unknown][] = []
    const queue = createDialogTranslationQueue({
      getSegments: () => [],
      translate: ({ text }) => {
        requests.push(text)
        return requests.length === 1
          ? first.promise
          : Promise.resolve(text.toUpperCase())
      },
      targetLanguage: () => 'ru-RU',
      onUpdate: (id, patch) => updates.push([id, patch]),
    })
    queue.enqueue(segment('a'))
    queue.enqueue(segment('b', 'remote', 500))
    queue.enqueue(segment('c', 'remote', 1000))
    queue.enqueue(segment('reply', 'me', 1200))
    queue.enqueue(segment('d', 'remote', 1500))
    first.resolve('A')
    await queue.idle()
    expect(requests).toEqual(['text a', 'text b', 'text c', 'text d'])
    expect(updates).toContainEqual([
      'b',
      { translationState: 'complete', translation: 'TEXT B' },
    ])
    expect(updates).toContainEqual([
      'c',
      { translationState: 'complete', translation: 'TEXT C' },
    ])
  })

  it('keeps translations with their segments when a late reply splits a turn', async () => {
    const first = deferred<string>()
    const a = segment('a')
    const b = segment('b', 'remote', 1000)
    const timeline = [a, b]
    const queue = createDialogTranslationQueue({
      getSegments: () => timeline,
      translate: ({ text }) =>
        text === a.text ? first.promise : Promise.resolve('B'),
      targetLanguage: () => 'ru',
      onUpdate: (id, patch) =>
        Object.assign(
          timeline.find((item) => item.id === id)!,
          patch
        ),
    })
    queue.enqueue(a)
    queue.enqueue(b)
    expect(buildDialogTurns(timeline)).toHaveLength(1)

    timeline.splice(1, 0, segment('reply', 'me', 500))
    first.resolve('A')
    await queue.drain()

    expect(buildDialogTurns(timeline).map(turnTranslation)).toEqual([
      'A',
      '',
      'B',
    ])
  })

  it('waits for results on drain and marks the remaining work retryable at the deadline', async () => {
    vi.useFakeTimers()
    try {
      const first = deferred<string>()
      const onUpdate = vi.fn()
      const onSkipped = vi.fn()
      const queue = createDialogTranslationQueue({
        getSegments: () => [],
        translate: ({ text }) =>
          text === 'text first' ? first.promise : new Promise(() => {}),
        targetLanguage: () => 'ru',
        onUpdate,
        onSkipped,
        concurrency: 1,
      })
      queue.enqueue(segment('first'))
      queue.enqueue(segment('second'))
      queue.retry(segment('retry'))
      const drained = queue.drain()
      first.resolve('First')
      await vi.advanceTimersByTimeAsync(15_000)
      await drained

      expect(onUpdate).toHaveBeenCalledWith('first', {
        translationState: 'complete',
        translation: 'First',
      })
      expect(onSkipped.mock.calls.map(([item]) => item.id)).toEqual([
        'second',
        'retry',
      ])
      expect(onUpdate).toHaveBeenCalledWith('retry', {
        translationState: 'interrupted',
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses only earlier speech for a queued segment and for a retry', async () => {
    const initial = deferred<string>()
    const timeline: DialogSegment[] = []
    const translate = vi
      .fn<(request: DialogTranslationRequest) => Promise<string>>()
      .mockImplementationOnce(() => initial.promise)
      .mockResolvedValue('ok')
    const queue = createDialogTranslationQueue({
      getSegments: () => timeline,
      translate,
      targetLanguage: () => 'ru',
      onUpdate: vi.fn(),
    })
    for (const item of [
      segment('first'),
      segment('question', 'remote', 100),
      segment('answer', 'me', 200),
      segment('follow-up', 'remote', 300),
    ]) {
      timeline.push(item)
      queue.enqueue(item)
    }
    initial.resolve('ok')
    await queue.idle()
    queue.retry(timeline[1])
    await queue.idle()
    expect(
      translate.mock.calls.map(([request]) =>
        request.context.map(({ text }) => text)
      )
    ).toEqual([
      [],
      ['text first'],
      ['text first', 'text question', 'text answer'],
      ['text first'],
    ])
  })

  it('keeps the newest speech under backlog and leaves dropped speech retryable', async () => {
    const first = deferred<string>()
    const onUpdate = vi.fn()
    const queue = createDialogTranslationQueue({
      getSegments: () => [],
      translate: ({ text }) =>
        text === 'text first' ? first.promise : Promise.resolve(text),
      targetLanguage: () => 'ru',
      onUpdate,
      concurrency: 1,
    })
    queue.enqueue(segment('first'))
    for (let index = 0; index < 20; index += 1)
      queue.enqueue(segment(String(index), 'remote', index * 2000))
    first.resolve('ok')
    await queue.idle()
    expect(onUpdate).toHaveBeenCalledWith('0', {
      translationState: 'interrupted',
    })
    expect(onUpdate).toHaveBeenCalledWith('19', {
      translationState: 'complete',
      translation: 'text 19',
    })
  })

  it('does not evict manual retries during a burst of new speech', async () => {
    const first = deferred<string>()
    const translate = vi
      .fn<(request: DialogTranslationRequest) => Promise<string>>()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValue('translated')
    const onSkipped = vi.fn()
    const queue = createDialogTranslationQueue({
      getSegments: () => [],
      translate,
      targetLanguage: () => 'ru',
      onUpdate: vi.fn(),
      onSkipped,
      concurrency: 1,
    })
    queue.enqueue(segment('first'))
    for (let index = 0; index < 15; index += 1) {
      queue.retry(segment(`retry-${index}`))
      queue.enqueue(segment(`live-${index}`))
    }
    first.resolve('First')
    await queue.idle()

    expect(onSkipped.mock.calls.map(([item]) => item.id)).toEqual([
      'live-0',
      'live-1',
      'live-2',
    ])
    expect(
      translate.mock.calls.filter(([request]) =>
        request.text.startsWith('text retry-')
      )
    ).toHaveLength(15)
  })

  it('times out a provider that does not settle and proceeds with newer speech', async () => {
    vi.useFakeTimers()
    try {
      const onFailure = vi.fn()
      const translate = vi
        .fn<(request: DialogTranslationRequest) => Promise<string>>()
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockResolvedValueOnce('second')
      const queue = createDialogTranslationQueue({
        getSegments: () => [],
        translate,
        targetLanguage: () => 'ru',
        onUpdate: vi.fn(),
        onFailure,
      })
      queue.enqueue(segment('old'))
      await vi.advanceTimersByTimeAsync(5000)
      queue.enqueue(segment('second'))
      await vi.advanceTimersByTimeAsync(10_000)
      await queue.idle()
      expect(onFailure).toHaveBeenCalledWith(
        [expect.objectContaining({ id: 'old' })],
        expect.objectContaining({ name: 'TimeoutError' })
      )
      expect(translate.mock.calls[0][0].signal.aborted).toBe(true)
      expect(translate.mock.calls[1][0].text).toBe('text second')
    } finally {
      vi.useRealTimers()
    }
  })

  it('translates a failed segment again', async () => {
    let attempt = 0
    const updates: [string, unknown][] = []
    const queue = createDialogTranslationQueue({
      getSegments: () => [],
      translate: async () => {
        attempt += 1
        if (attempt === 1) throw new Error('offline')
        return 'ok'
      },
      targetLanguage: () => 'ru-RU',
      onUpdate: (id, patch) => updates.push([id, patch]),
    })
    const failed = segment('a')
    queue.enqueue(failed)
    await queue.idle()
    queue.retry(failed)
    await queue.idle()
    expect(updates.at(-1)).toEqual([
      'a',
      { translationState: 'complete', translation: 'ok' },
    ])
  })

  it('marks a failed segment and goes on with the next', async () => {
    const updates: [string, unknown][] = []
    const onFailure = vi.fn()
    const queue = createDialogTranslationQueue({
      getSegments: () => [],
      translate: async ({ text }) => {
        if (text === 'text a') throw new Error('offline')
        return 'ok'
      },
      targetLanguage: () => 'de-DE',
      onUpdate: (id, patch) => updates.push([id, patch]),
      onFailure,
    })
    queue.enqueue(segment('a'))
    queue.enqueue(segment('b', 'remote', 10_000))
    await queue.idle()
    expect(updates).toContainEqual(['a', { translationState: 'failed' }])
    expect(updates).toContainEqual([
      'b',
      { translationState: 'complete', translation: 'ok' },
    ])
    expect(onFailure).toHaveBeenCalledOnce()
  })

  it('does nothing without a target language', async () => {
    const translate = vi.fn()
    const onUpdate = vi.fn()
    const queue = createDialogTranslationQueue({
      getSegments: () => [],
      translate,
      targetLanguage: () => '',
      onUpdate,
    })
    queue.enqueue(segment('a'))
    await queue.idle()
    expect(translate).not.toHaveBeenCalled()
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('drops what waits when cleared', async () => {
    const first = deferred<string>()
    const updates: [string, unknown][] = []
    const queue = createDialogTranslationQueue({
      getSegments: () => [],
      translate: ({ text }) =>
        text === 'text a' ? first.promise : Promise.resolve('b'),
      targetLanguage: () => 'fr-FR',
      onUpdate: (id, patch) => updates.push([id, patch]),
    })
    queue.enqueue(segment('a'))
    queue.enqueue(segment('b'))
    queue.clear()
    first.resolve('late')
    await Promise.resolve()
    await queue.idle()
    expect(
      updates.filter(([, patch]) =>
        ['complete', 'failed'].includes(
          (patch as { translationState: string }).translationState
        )
      )
    ).toEqual([])
  })

  it('runs one request at a time after a clear during a request', async () => {
    const calls: ReturnType<typeof deferred<string>>[] = []
    let inFlight = 0
    let maxInFlight = 0
    const queue = createDialogTranslationQueue({
      getSegments: () => [],
      translate: async () => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        const call = deferred<string>()
        calls.push(call)
        try {
          return await call.promise
        } finally {
          inFlight -= 1
        }
      },
      targetLanguage: () => 'ru-RU',
      onUpdate: () => undefined,
      concurrency: 1,
    })
    queue.enqueue(segment('old'))
    await Promise.resolve()
    queue.clear()
    queue.enqueue(segment('new'))
    await Promise.resolve()
    // the request of the cleared dialog ends while the new one runs
    calls[0].resolve('old')
    await new Promise((resolve) => setTimeout(resolve))
    queue.enqueue(segment('next', 'remote', 60_000))
    await new Promise((resolve) => setTimeout(resolve))
    expect(maxInFlight).toBe(2)
    expect(inFlight).toBe(1)
    calls[1].resolve('new')
    await new Promise((resolve) => setTimeout(resolve))
    calls[2]?.resolve('next')
    await queue.idle()
    expect(calls).toHaveLength(3)
    expect(maxInFlight).toBe(2)
  })
  it('translates two segments at once so a slow answer does not hold back the next', async () => {
    const slow = deferred<string>()
    const updates: [string, unknown][] = []
    const queue = createDialogTranslationQueue({
      getSegments: () => [],
      translate: ({ text }) =>
        text === 'text a' ? slow.promise : Promise.resolve(text),
      targetLanguage: () => 'ru',
      onUpdate: (id, patch) => updates.push([id, patch]),
    })
    queue.enqueue(segment('a'))
    queue.enqueue(segment('b', 'remote', 1000))
    await new Promise((resolve) => setTimeout(resolve))
    expect(updates).toContainEqual([
      'b',
      { translationState: 'complete', translation: 'text b' },
    ])
    slow.resolve('A')
    await queue.idle()
    expect(updates.at(-1)).toEqual([
      'a',
      { translationState: 'complete', translation: 'A' },
    ])
  })

  it('does not queue a retry of a segment that is already waiting', async () => {
    const slow = deferred<string>()
    const translate = vi.fn(() => slow.promise)
    const queue = createDialogTranslationQueue({
      getSegments: () => [],
      translate,
      targetLanguage: () => 'ru',
      onUpdate: vi.fn(),
      concurrency: 1,
    })
    const failed = segment('a')
    queue.retry(failed)
    queue.retry(failed)
    slow.resolve('A')
    await queue.idle()
    expect(translate).toHaveBeenCalledOnce()
  })
})
