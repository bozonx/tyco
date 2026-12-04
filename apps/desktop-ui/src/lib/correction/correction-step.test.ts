import type { PendingModalParams } from '../modals/menu-modal-params'
import type {
  CorrectionStepParams,
  CorrectionStepExtra,
} from './correction-step'
import { describe, expect, it, vi } from 'vitest'

import { MenuModals, createMenuModalsModel } from '../modals/menu-modals-model'
import { createCorrectionStep } from './correction-step'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function setup(overrides: Record<string, unknown> = {}) {
  const menu = createMenuModalsModel()
  const request = deferred<string>()
  let signal: AbortSignal | undefined
  const deps = {
    correct: vi.fn((_text: string, s: AbortSignal) => {
      signal = s
      return request.promise
    }),
    openStep: (params: CorrectionStepParams & CorrectionStepExtra) =>
      menu.nextModal(MenuModals.INSERT, params),
    setPending: (params: PendingModalParams) => menu.setPendingModal(params),
    clearPending: (owner?: number | void) =>
      menu.clearPendingModal(owner ?? undefined),
    isPending: (owner: number | void) =>
      owner !== undefined && menu.isPendingModal(owner),
    consumeBufferedIntent: menu.consumeBufferedIntent,
    saveResult: vi.fn().mockResolvedValue(undefined),
    reportError: vi.fn(),
    ...overrides,
  }
  const step = createCorrectionStep(deps)
  return { menu, request, deps, step, signal: () => signal }
}

describe('createCorrectionStep', () => {
  it('keeps the source step when correction returns empty text', async () => {
    const { menu, request, deps, step } = setup()
    menu.nextModal(MenuModals.INSERT, { text: 'Original' })
    const done = step.start('Original')
    request.resolve('  ')
    await done
    expect(menu.pendingModal.value).toBeNull()
    expect(menu.menuBreadcrumbs.value).toHaveLength(1)
    expect(menu.currentModalParams.value).toMatchObject({ text: 'Original' })
    expect(deps.saveResult).not.toHaveBeenCalled()
    expect(deps.reportError).toHaveBeenCalledOnce()
    step.dispose()
  })

  it('shows pending overlay while correcting and opens diff on success', async () => {
    const { menu, request, deps, step } = setup()
    menu.nextModal(MenuModals.INSERT, { text: 'helo' })

    const done = step.start('helo')

    expect(menu.pendingModal.value).toMatchObject({ correction: true })
    expect(menu.menuBreadcrumbs.value).toHaveLength(1)

    request.resolve('hello')
    await done

    expect(menu.pendingModal.value).toBeNull()
    expect(menu.menuBreadcrumbs.value).toHaveLength(2)
    expect(menu.currentModalParams.value).toMatchObject({
      text: 'hello',
      oldText: 'helo',
      originalText: 'helo',
      correction: true,
      isCorrectionUnchanged: false,
    })
    expect(deps.saveResult).toHaveBeenCalledWith('helo', 'hello')
  })

  it('shows the result without waiting for the history', async () => {
    const source = deferred<string | null>()
    const saveSourceResult = vi.fn().mockResolvedValue(undefined)
    const { menu, request, deps, step } = setup({
      saveSource: () => source.promise,
      saveSourceResult,
    })
    const done = step.start('helo')
    // the request starts before the source is in the history
    expect(deps.correct).toHaveBeenCalledOnce()
    request.resolve('hello')
    await vi.waitFor(() =>
      expect(menu.currentModalParams.value).toMatchObject({ text: 'hello' })
    )
    source.resolve('source-id')
    await done
    expect(saveSourceResult).toHaveBeenCalledWith('source-id', 'hello')
  })

  it('records the result before a buffered action runs on it', async () => {
    const source = deferred<string | null>()
    const executeBufferedIntent = vi.fn()
    const { menu, request, step } = setup({
      saveSource: () => source.promise,
      saveSourceResult: vi.fn().mockResolvedValue(undefined),
      executeBufferedIntent,
    })
    const done = step.start('helo')
    menu.setBufferedIntent('copy')
    request.resolve('hello')
    await new Promise((resolve) => setTimeout(resolve))
    expect(executeBufferedIntent).not.toHaveBeenCalled()
    source.resolve('source-id')
    await done
    expect(executeBufferedIntent).toHaveBeenCalledWith(
      'copy',
      'hello',
      'helo',
      {}
    )
  })

  it('opens a correction made in advance without waiting', async () => {
    const { menu, deps, step } = setup({ getCachedCorrection: () => 'hello' })

    await step.start('helo')

    expect(deps.correct).not.toHaveBeenCalled()
    expect(menu.currentModalParams.value).toMatchObject({
      text: 'hello',
      oldText: 'helo',
      isCorrectionUnchanged: false,
    })
    expect(deps.saveResult).toHaveBeenCalledWith('helo', 'hello')
  })

  it('marks a text that needed no changes', async () => {
    const { menu, request, step } = setup()

    const done = step.start('hello')
    request.resolve('hello')
    await done

    expect(menu.currentModalParams.value).toMatchObject({
      text: 'hello',
      oldText: '',
      isCorrectionUnchanged: true,
    })
  })

  it('passes extra params to the step', async () => {
    const { menu, request, step } = setup()

    const done = step.start('helo', { isEditorButtonVisible: true })
    request.resolve('hello')
    await done

    expect(menu.currentModalParams.value).toHaveProperty(
      'isEditorButtonVisible',
      true
    )
  })

  it('keeps a newer overlay after an old correction is cancelled', async () => {
    const { menu, request, step } = setup()
    const pending = step.start('helo')
    menu.cancelPending()
    menu.setPendingModal({ label: 'New request' })
    request.resolve('Late correction')
    await pending
    expect(menu.pendingModal.value).toEqual({ label: 'New request' })
    expect(menu.currentModal.value).toBe(MenuModals.NONE)
  })

  it('saves a result without reopening a closed menu', async () => {
    const { menu, request, deps, step } = setup()
    const pending = step.start('helo')
    menu.closeAll()
    request.resolve('hello')
    await pending
    expect(menu.currentModal.value).toBe(MenuModals.NONE)
    expect(deps.saveResult).toHaveBeenCalledWith('helo', 'hello')
  })

  it('aborts and clears pending when user cancels without opening a new step', async () => {
    const { menu, request, deps, step, signal } = setup()
    menu.nextModal(MenuModals.INSERT, { text: 'helo' })

    const done = step.start('helo')

    expect(menu.pendingModal.value).toMatchObject({ correction: true })
    menu.cancelPending()

    expect(signal()?.aborted).toBe(true)
    expect(menu.pendingModal.value).toBeNull()
    expect(menu.menuBreadcrumbs.value).toHaveLength(1)
    expect(menu.currentModalParams.value).toEqual({ text: 'helo' })

    request.resolve('hello')
    await done
    expect(deps.saveResult).not.toHaveBeenCalled()
  })

  it('invokes extra.onCancel when provided and user cancels', async () => {
    const { menu, request, step, signal } = setup()
    const onCancel = vi.fn()

    const done = step.start('helo', { onCancel })

    expect(menu.pendingModal.value).toMatchObject({ correction: true })
    menu.cancelPending()

    expect(signal()?.aborted).toBe(true)
    expect(onCancel).toHaveBeenCalledOnce()
    expect(menu.pendingModal.value).toBeNull()

    request.resolve('hello')
    await done
  })

  it('clears pending and reports error without leaving a failed step on error', async () => {
    const { menu, request, deps, step } = setup()
    menu.nextModal(MenuModals.INSERT, { text: 'helo' })

    const done = step.start('helo')
    expect(menu.pendingModal.value).toMatchObject({ correction: true })

    request.reject(new Error('offline'))
    await done

    expect(deps.reportError).toHaveBeenCalledOnce()
    expect(menu.pendingModal.value).toBeNull()
    expect(menu.menuBreadcrumbs.value).toHaveLength(1)
    expect(menu.currentModalParams.value).toEqual({ text: 'helo' })
  })

  it('stops waiting quietly when the correction is aborted elsewhere', async () => {
    const { menu, request, deps, step } = setup({ isAborted: () => true })

    const done = step.start('helo')
    request.reject(new Error('aborted'))
    await done

    expect(deps.reportError).not.toHaveBeenCalled()
    expect(menu.pendingModal.value).toBeNull()
    expect(menu.currentModal.value).toBe(MenuModals.NONE)
  })

  it('executes buffered intent directly and skips opening the step when handled', async () => {
    const executeBufferedIntent = vi.fn().mockResolvedValue(true)
    const { menu, request, deps, step } = setup({ executeBufferedIntent })

    const done = step.start('helo', { insertOnly: true })
    menu.setBufferedIntent('insert')
    request.resolve('hello')
    await done

    expect(deps.saveResult).toHaveBeenCalledWith('helo', 'hello')
    expect(executeBufferedIntent).toHaveBeenCalledWith(
      'insert',
      'hello',
      'helo',
      { insertOnly: true }
    )
    expect(menu.currentModal.value).toBe(MenuModals.NONE)
  })
})

describe('correction step disposal', () => {
  it('aborts work and ignores a late result after disposal', async () => {
    const { step, request, deps, menu, signal } = setup()
    const pending = step.start('helo')
    step.dispose()
    expect(signal()?.aborted).toBe(true)
    expect(menu.pendingModal.value).toBeNull()
    request.resolve('hello')
    await pending
    expect(deps.saveResult).not.toHaveBeenCalled()
    expect(menu.currentModal.value).toBe(MenuModals.NONE)
    await step.start('again')
    expect(deps.correct).toHaveBeenCalledOnce()
  })
})
