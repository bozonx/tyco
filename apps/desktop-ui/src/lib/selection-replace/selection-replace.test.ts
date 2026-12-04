import { describe, expect, it, vi } from 'vitest'

import {
  PENDING_OVERLAY_DELAY_MS,
  createSelectionReplace,
  keepSurroundingWhitespace,
} from './selection-replace'
import {
  DEFAULT_USER_CONFIG,
  type SelectionRunEvent,
  parseSelectionAction,
} from '@tyco/shared'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function event(overrides: Partial<SelectionRunEvent> = {}): SelectionRunEvent {
  return {
    runId: 1,
    action: 'correction',
    text: 'helo world',
    userConfig: DEFAULT_USER_CONFIG,
    ...overrides,
  }
}

function setup(overrides: Record<string, unknown> = {}) {
  const request = deferred<string>()
  let signal: AbortSignal | undefined
  const deps = {
    run: vi.fn((_action, _text: string, s: AbortSignal) => {
      signal = s
      return request.promise
    }),
    finish: vi.fn().mockResolvedValue('pasted'),
    showOverlay: vi.fn(),
    notify: vi.fn(),
    saveResult: vi.fn().mockResolvedValue(undefined),
    applyUserConfig: vi.fn(),
    t: (key: string) => key,
    describeError: (error: unknown) => String(error),
    ...overrides,
  }
  const model = createSelectionReplace(deps)
  return { request, deps, model, signal: () => signal }
}

describe('selection actions', () => {
  it('parses action ids', () => {
    expect(parseSelectionAction('correction')).toEqual({ kind: 'correction' })
    // slots of translation languages and AI tasks are not actions any more
    expect(parseSelectionAction('translate.0')).toBeNull()
    expect(parseSelectionAction('aiTask.0')).toBeNull()
    expect(parseSelectionAction('other')).toBeNull()
    // a library command is never a selection action: it runs in the overlay
    expect(parseSelectionAction('command:fix')).toBeNull()
  })
})

describe('keepSurroundingWhitespace', () => {
  it('puts the whitespace of the selection around the result', () => {
    expect(keepSurroundingWhitespace('  helo\n', 'Hello.')).toBe('  Hello.\n')
    expect(keepSurroundingWhitespace('helo', '\nHello.\n')).toBe('Hello.')
  })
})

describe('createSelectionReplace', () => {
  it('stays quiet about a run cancelled from within', async () => {
    const { request, deps, model } = setup({
      isAborted: (error: unknown) => error === 'cancelled',
    })
    const running = model.handleRun(event())
    request.reject('cancelled')
    await running
    expect(deps.notify).not.toHaveBeenCalled()
    // the clipboard comes back and the pending bubble goes
    expect(deps.finish).toHaveBeenCalledWith(1, null)
    expect(deps.showOverlay).toHaveBeenLastCalledWith(null)
  })

  it('shows the pending bubble with a delay and pastes the result', async () => {
    const { request, deps, model } = setup()
    const done = model.handleRun(event())

    expect(deps.applyUserConfig).toHaveBeenCalledWith(DEFAULT_USER_CONFIG)
    expect(deps.run).toHaveBeenCalledWith(
      { kind: 'correction' },
      'helo world',
      expect.any(AbortSignal)
    )
    expect(deps.showOverlay).toHaveBeenCalledWith({
      kind: 'pending',
      text: 'selection.working.correction',
      delayMs: PENDING_OVERLAY_DELAY_MS,
    })

    request.resolve('Hello world.')
    await done
    expect(deps.finish).toHaveBeenCalledWith(1, 'Hello world.')
    expect(deps.saveResult).toHaveBeenCalledWith(
      { kind: 'correction' },
      'helo world',
      'Hello world.'
    )
    // only a bubble already on screen confirms the success
    expect(deps.showOverlay).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'success', onlyIfVisible: true })
    )
    expect(deps.notify).not.toHaveBeenCalled()
  })

  it('pastes nothing when the text did not change', async () => {
    const { request, deps, model } = setup()
    const done = model.handleRun(event())
    request.resolve(' helo world\n')
    await done
    expect(deps.finish).toHaveBeenCalledWith(1, null)
    expect(deps.saveResult).not.toHaveBeenCalled()
    expect(deps.showOverlay).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'info',
        text: 'selection.unchanged.correction',
      })
    )
  })

  it('keeps a substantial correction in history for review without replacing the selection', async () => {
    const saveSourceResult = vi.fn()
    const { request, deps, model } = setup({
      saveSource: async () => 'source-id',
      saveSourceResult,
    })
    const done = model.handleRun(event({ text: 'Do not delete the backup.' }))
    request.resolve('Delete the backup.')
    await done
    expect(deps.finish).toHaveBeenCalledExactlyOnceWith(1, null)
    expect(saveSourceResult).toHaveBeenCalledWith(
      'source-id',
      'Delete the backup.'
    )
    expect(deps.notify).toHaveBeenCalledExactlyOnceWith(
      'selection.review.correction',
      'selection.reviewInHistory'
    )
    // not a failure: the bubble is a notice
    expect(deps.showOverlay).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'info' })
    )
  })

  it('corrects a single misspelled short word in place', async () => {
    const { request, deps, model } = setup()
    const done = model.handleRun(event({ text: 'teh' }))
    request.resolve('the')
    await done
    expect(deps.finish).toHaveBeenCalledExactlyOnceWith(1, 'the')
  })

  it('leaves a text too short to correct without a request', async () => {
    const { deps, model } = setup()
    await model.handleRun(event({ text: ' a ' }))
    expect(deps.run).not.toHaveBeenCalled()
    expect(deps.finish).toHaveBeenCalledExactlyOnceWith(1, null)
    expect(deps.showOverlay).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'info',
        text: 'toast.textTooShortForCorrection',
      })
    )
  })

  it('starts the request without waiting for the history', async () => {
    const source = deferred<string>()
    const { deps, model } = setup({ saveSource: () => source.promise })
    void model.handleRun(event())
    await Promise.resolve()
    expect(deps.run).toHaveBeenCalledOnce()
    source.resolve('source-id')
  })

  it('takes Windows line breaks for unchanged text', async () => {
    const { request, deps, model } = setup()
    const done = model.handleRun(event({ text: 'first\r\nsecond' }))
    request.resolve('first\nsecond')
    await done
    expect(deps.finish).toHaveBeenCalledWith(1, null)
  })

  it('reports a failed request in the bubble and a notification', async () => {
    const { request, deps, model } = setup()
    const done = model.handleRun(event())
    request.reject(new Error('quota'))
    await done
    expect(deps.finish).toHaveBeenCalledWith(1, null)
    expect(deps.showOverlay).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'error', text: 'Error: quota' })
    )
    expect(deps.notify).toHaveBeenCalledWith(
      'selection.failed.correction',
      'Error: quota'
    )
  })

  it('treats an empty result as a failure', async () => {
    const { request, deps, model } = setup()
    const done = model.handleRun(event())
    request.resolve('  ')
    await done
    expect(deps.finish).toHaveBeenCalledWith(1, null)
    expect(deps.notify).toHaveBeenCalledWith(
      'selection.failed.correction',
      'selection.emptyResult'
    )
  })

  it('keeps the result in the clipboard when the focus moved', async () => {
    const { request, deps, model } = setup({
      finish: vi.fn().mockResolvedValue('clipboard'),
    })
    const done = model.handleRun(event())
    request.resolve('Hello world.')
    await done
    expect(deps.saveResult).toHaveBeenCalled()
    expect(deps.notify).toHaveBeenCalledWith(
      'selection.resultInClipboard',
      'selection.focusChanged'
    )
  })

  it.each([
    ['selectionChanged', 'selection.selectionChanged'],
    ['terminal', 'selection.terminalSelection'],
  ] as const)(
    'tells why a %s result waits in the clipboard',
    async (status, messageKey) => {
      const { request, deps, model } = setup({
        finish: vi.fn().mockResolvedValue(status),
      })
      const done = model.handleRun(event())
      request.resolve('Hello world.')
      await done
      expect(deps.notify).toHaveBeenCalledWith(
        'selection.resultInClipboard',
        messageKey
      )
    }
  )

  it('reports a failed paste', async () => {
    const { request, deps, model } = setup({
      finish: vi.fn().mockRejectedValue('ydotoold is not running'),
    })
    const done = model.handleRun(event())
    request.resolve('Hello world.')
    await done
    expect(deps.notify).toHaveBeenCalledWith(
      'selection.failed.correction',
      'ydotoold is not running'
    )
  })

  it('aborts the request on cancellation and drops its result', async () => {
    const { request, deps, model, signal } = setup()
    const done = model.handleRun(event())
    model.handleCancel(1)
    expect(signal()?.aborted).toBe(true)
    expect(deps.showOverlay).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'info', text: 'selection.cancelled' })
    )
    request.resolve('partial')
    await done
    // only a stale finish: the backend has restored the run already
    expect(deps.finish).toHaveBeenCalledWith(1, null)
    expect(deps.finish).not.toHaveBeenCalledWith(1, 'partial')
    expect(deps.showOverlay).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'info', text: 'selection.cancelled' })
    )
  })

  it('tells a missing selection apart from a failure', async () => {
    const { deps, model } = setup()
    await model.handleRun(
      event({
        text: undefined,
        error: { code: 'noSelection', message: 'Nothing is selected' },
      })
    )
    expect(deps.run).not.toHaveBeenCalled()
    expect(deps.notify).not.toHaveBeenCalled()
    expect(deps.showOverlay).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'info', text: 'selection.noSelection' })
    )

    await model.handleRun(
      event({
        text: undefined,
        error: { code: 'capture', message: 'ydotoold is not running' },
      })
    )
    expect(deps.notify).toHaveBeenCalledWith(
      'selection.failed.correction',
      'ydotoold is not running'
    )
  })

  it('gives the clipboard back for an unknown action', async () => {
    const { deps, model } = setup()
    await model.handleRun(event({ action: 'bogus' }))
    expect(deps.run).not.toHaveBeenCalled()
    expect(deps.finish).toHaveBeenCalledWith(1, null)
  })
})

describe('selection replacement disposal', () => {
  it('releases the capture and never pastes a late result', async () => {
    const { model, request, deps, signal } = setup()
    const pending = model.handleRun(event())
    model.dispose()
    model.dispose()
    expect(signal()?.aborted).toBe(true)
    expect(deps.finish).toHaveBeenCalledExactlyOnceWith(1, null)
    deps.showOverlay.mockClear()
    request.resolve('hello world')
    await pending
    expect(deps.finish).toHaveBeenCalledOnce()
    expect(deps.showOverlay).not.toHaveBeenCalled()
    expect(deps.saveResult).not.toHaveBeenCalled()
    await model.handleRun(event({ runId: 2 }))
    expect(deps.run).toHaveBeenCalledOnce()
  })
})
