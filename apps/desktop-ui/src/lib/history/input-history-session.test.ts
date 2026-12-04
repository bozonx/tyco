import { afterEach, describe, expect, it, vi } from 'vitest'
import { createInputHistorySession } from './input-history-session'

function setup() {
  vi.useFakeTimers()
  const save = vi.fn().mockResolvedValue('input-id')
  const reportError = vi.fn()
  return {
    save,
    reportError,
    session: createInputHistorySession({ save, reportError }),
  }
}
afterEach(() => vi.useRealTimers())

describe('input history checkpoints', () => {
  it('saves changing input every five seconds under the same identity', async () => {
    const { save, session } = setup()
    session.update('First')
    await vi.advanceTimersByTimeAsync(4999)
    expect(save).not.toHaveBeenCalled()
    session.update('First words')
    await vi.advanceTimersByTimeAsync(1)
    expect(save).toHaveBeenLastCalledWith({
      id: undefined,
      text: 'First words',
      kind: 'draft',
      operation: undefined,
    })
    session.update('First words continued')
    await vi.advanceTimersByTimeAsync(5000)
    expect(save).toHaveBeenLastCalledWith({
      id: 'input-id',
      text: 'First words continued',
      kind: 'draft',
      operation: undefined,
    })
    await session.flush()
    expect(save).toHaveBeenCalledTimes(2)
    session.dispose()
  })
  it('flushes cancellation immediately and starts the next input independently', async () => {
    const { save, session } = setup()
    session.update('Cancelled words')
    session.end()
    await session.flush()
    expect(save).toHaveBeenCalledOnce()
    session.update('New input')
    await session.flush()
    expect(save).toHaveBeenLastCalledWith({
      id: undefined,
      text: 'New input',
      kind: 'draft',
      operation: undefined,
    })
    session.dispose()
  })
  it('waits for a checkpoint before promoting it to an AI source', async () => {
    const { save, session } = setup()
    let resolve!: (id: string) => void
    save.mockImplementationOnce(
      () =>
        new Promise<string>((done) => {
          resolve = done
        })
    )
    session.update('Partial')
    const checkpoint = session.flush()
    await Promise.resolve()
    await Promise.resolve()
    const completed = session.complete(
      'Final words',
      'source',
      'voiceCorrection'
    )
    resolve('stable-id')
    await checkpoint
    await completed
    expect(save).toHaveBeenLastCalledWith({
      id: 'stable-id',
      text: 'Final words',
      kind: 'source',
      operation: 'voiceCorrection',
    })
    session.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('retries failed writes and does not write empty inputs', async () => {
    const { save, reportError, session } = setup()
    session.update(' ')
    await session.flush()
    expect(save).not.toHaveBeenCalled()
    save.mockRejectedValueOnce(new Error('Disk full'))
    session.update('Recoverable')
    await vi.advanceTimersByTimeAsync(5000)
    expect(reportError).toHaveBeenCalledOnce()
    await session.flush()
    expect(save).toHaveBeenCalledTimes(2)
    session.dispose()
  })
})

it('retries an ended record on flush after storage recovers', async () => {
  const { save, session } = setup()
  save.mockRejectedValueOnce(new Error('Temporary failure'))
  session.update('Cancelled input')
  session.end()
  // Observe the failed attempt without starting another one.
  await vi.advanceTimersByTimeAsync(0)
  expect(save).toHaveBeenCalledOnce()
  await session.flush()
  expect(save).toHaveBeenCalledTimes(2)
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ text: 'Cancelled input', kind: 'draft' })
  )
  session.dispose()
})

it('retries a failed source promotion with its original identity and operation', async () => {
  const { save, session } = setup()
  session.update('Partial speech')
  await session.flush()
  save.mockRejectedValueOnce(new Error('Temporary failure'))
  await expect(
    session.complete('Final speech', 'source', 'voiceCorrection')
  ).rejects.toThrow('Temporary failure')
  await session.flush()
  expect(save).toHaveBeenLastCalledWith({
    id: 'input-id',
    text: 'Final speech',
    kind: 'source',
    operation: 'voiceCorrection',
  })
  await vi.advanceTimersByTimeAsync(30_000)
  expect(save).toHaveBeenCalledTimes(3)
  session.dispose()
})

it('keeps failed cancelled input while saving a new session', async () => {
  const { save, session } = setup()
  save.mockRejectedValueOnce(new Error('Temporary failure'))
  session.update('First input')
  session.end()
  await vi.advanceTimersByTimeAsync(0)
  session.update('Second input')
  await session.flush()
  expect(save.mock.calls.map(([entry]) => entry.text)).toEqual([
    'First input',
    'First input',
    'Second input',
  ])
  expect(save.mock.calls[2]?.[0].id).toBeUndefined()
  session.dispose()
})

it('retries disposed input with bounded backoff and stops after success', async () => {
  const { save, session } = setup()
  save
    .mockRejectedValueOnce(new Error('Temporary failure'))
    .mockRejectedValueOnce(new Error('Still unavailable'))
  session.update('Keep after unmount')
  session.dispose()
  await vi.advanceTimersByTimeAsync(0)
  expect(save).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1000)
  expect(save).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1999)
  expect(save).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(save).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
})

it('returns the submitted source identity when an older input also needs recovery', async () => {
  const { save, session } = setup()
  save.mockRejectedValueOnce(new Error('Temporary failure'))
  session.update('Old cancelled input')
  session.end()
  await vi.advanceTimersByTimeAsync(0)
  save.mockResolvedValueOnce('old-id').mockResolvedValueOnce('new-source-id')
  session.update('New input')
  await expect(
    session.complete('New input', 'source', 'correction')
  ).resolves.toBe('new-source-id')
  await expect(session.flush()).resolves.toBe('new-source-id')
  session.dispose()
})

it('clears a stale id when the backend returns null after deletion', async () => {
  const { save, session } = setup()
  save
    .mockResolvedValueOnce('draft-1')
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce('draft-2')
  session.update('First')
  await session.flush()
  session.update('First edited')
  await session.flush()
  session.update('First edited again')
  await session.flush()
  expect(save.mock.calls[1]?.[0].id).toBe('draft-1')
  expect(save.mock.calls[2]?.[0].id).toBeUndefined()
  session.dispose()
})

it('preserves the longest seen draft text when cleared char-by-char via handleEmpty', async () => {
  const { save, session } = setup()
  session.update('Full important draft')
  session.update('Full')
  session.update('F')
  session.handleEmpty()
  await vi.advanceTimersByTimeAsync(0)
  expect(save).toHaveBeenCalledOnce()
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ text: 'Full important draft', kind: 'draft' })
  )
  session.dispose()
})

it('claims the active draft id so output/source can promote it in place', async () => {
  const { save, session } = setup()
  save.mockResolvedValueOnce('draft-1')
  session.update('Editor text')
  await session.flush()
  await expect(session.claim()).resolves.toMatchObject({ id: 'draft-1' })
  await vi.advanceTimersByTimeAsync(5000)
  expect(save).toHaveBeenCalledOnce()
  session.dispose()
})

it('keeps the latest text when a rewritten draft is cleared char-by-char', async () => {
  const { save, session } = setup()
  session.update('A long first version that the user later rewrote')
  await vi.advanceTimersByTimeAsync(5000)
  session.update('A')
  session.update('Short final')
  session.update('S')
  session.handleEmpty()
  await vi.advanceTimersByTimeAsync(0)
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: 'input-id', text: 'Short final' })
  )
  session.dispose()
})

it('saves no fragments when the claimed text is deleted char-by-char', async () => {
  const { save, session } = setup()
  save.mockResolvedValueOnce('draft-1')
  session.update('Sent text')
  await session.flush()
  const claim = await session.claim()
  claim.finish(true)
  session.update('Sent tex')
  session.update('Sent te')
  await vi.advanceTimersByTimeAsync(5000)
  session.handleEmpty()
  await vi.advanceTimersByTimeAsync(0)
  expect(save).toHaveBeenCalledOnce()

  session.update('New text')
  await session.flush()
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: undefined, text: 'New text' })
  )
  session.dispose()
})

it('starts from a text put in from outside without saving or rewriting it', async () => {
  const { save, session } = setup()
  save.mockResolvedValueOnce('typed-1').mockResolvedValueOnce('edited-1')
  session.update('Unfinished typed text')
  session.startFrom('Dictated text')
  await vi.advanceTimersByTimeAsync(0)
  expect(save).toHaveBeenCalledOnce()
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: undefined, text: 'Unfinished typed text' })
  )

  session.update('Dictated text')
  await session.flush()
  expect(save).toHaveBeenCalledOnce()

  session.update('Dictated text, edited')
  await session.flush()
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: undefined, text: 'Dictated text, edited' })
  )
  session.dispose()
})

it('keeps a dropped input as cancelled, and a text left as it was not at all', async () => {
  const { save, session } = setup()
  session.update('Dropped text')
  session.cancel()
  await vi.advanceTimersByTimeAsync(0)
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({
      text: 'Dropped text',
      kind: 'draft',
      failure: { kind: 'cancelled' },
    })
  )

  session.startFrom('Put in from outside')
  session.cancel()
  await vi.advanceTimersByTimeAsync(0)
  expect(save).toHaveBeenCalledOnce()
  session.dispose()
})

it('reports a run of failed writes once', async () => {
  const { save, reportError, session } = setup()
  save.mockRejectedValue(new Error('unavailable'))
  session.update('Text')
  session.checkpoint()
  await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000)
  expect(save.mock.calls.length).toBeGreaterThan(2)
  expect(reportError).toHaveBeenCalledOnce()

  save.mockResolvedValue('input-id')
  await vi.advanceTimersByTimeAsync(8000)
  save.mockRejectedValue(new Error('unavailable again'))
  session.update('Text changed')
  session.checkpoint()
  await vi.advanceTimersByTimeAsync(0)
  expect(reportError).toHaveBeenCalledTimes(2)
  session.stop()
})
