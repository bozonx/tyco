import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useCorrectionWorkflowStore } from './correction-workflow'
import { useHistoryStore } from './history'
import { useInvocationsStore } from './invocations'
import { MenuModals, useMenuModalsStore } from './menu-modals'

const mocks = vi.hoisted(() => ({ toastKey: vi.fn(), toastText: vi.fn() }))

vi.mock('./toast', () => ({
  useToastStore: () => ({
    addToast: vi.fn(),
    toastKey: mocks.toastKey,
    toastText: mocks.toastText,
  }),
}))

describe('useCorrectionWorkflowStore', () => {
  let pinia: ReturnType<typeof createPinia>

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    vi.clearAllMocks()
  })

  afterEach(() => {
    disposePinia(pinia)
  })

  it('runs correction step and opens insert modal on success', async () => {
    const invocations = useInvocationsStore()
    const history = useHistoryStore()
    const modals = useMenuModalsStore()

    vi.spyOn(invocations, 'call').mockResolvedValueOnce({
      ok: true,
      content: 'corrected text',
    })
    vi.spyOn(history, 'saveSource').mockResolvedValueOnce('src-1')
    vi.spyOn(history, 'saveSourceResult').mockResolvedValueOnce(undefined)
    const nextModalSpy = vi.spyOn(modals, 'nextModal').mockReturnValue(1)

    const store = useCorrectionWorkflowStore()
    await store.start('orig text')

    expect(invocations.call).toHaveBeenCalledWith(
      'core.correct',
      'orig text',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    expect(history.saveSource).toHaveBeenCalledWith('orig text', 'correction')
    expect(history.saveSourceResult).toHaveBeenCalledWith(
      'src-1',
      'corrected text'
    )
    expect(nextModalSpy).toHaveBeenCalledWith(
      MenuModals.INSERT,
      expect.objectContaining({ text: 'corrected text' })
    )
  })

  it('reports error toast when correction invocation fails', async () => {
    const invocations = useInvocationsStore()
    vi.spyOn(invocations, 'call').mockResolvedValueOnce({
      ok: false,
      message: 'Backend error',
    })

    const store = useCorrectionWorkflowStore()
    await store.start('some text')

    expect(mocks.toastText).toHaveBeenCalled()
  })

  it('executes quick insert workflow successfully', async () => {
    const invocations = useInvocationsStore()
    const history = useHistoryStore()

    vi.spyOn(invocations, 'call').mockImplementation(async (operationId) => {
      if (operationId === 'core.correct') {
        return { ok: true, content: 'Raw input.' }
      }
      if (operationId === 'core.insert') {
        return { ok: true }
      }
      return { ok: false }
    })
    const saveOutputSpy = vi
      .spyOn(history, 'saveOutput')
      .mockResolvedValueOnce('out-1')

    const store = useCorrectionWorkflowStore()
    await store.insert('raw input')

    expect(invocations.call).toHaveBeenCalledWith(
      'core.correct',
      'raw input',
      expect.any(Object)
    )
    expect(saveOutputSpy).toHaveBeenCalledWith('Raw input.', 'quickInput')
    expect(invocations.call).toHaveBeenCalledWith('core.insert', 'Raw input.')
  })

  it('offers the typed text when the correction of a submission fails', async () => {
    const invocations = useInvocationsStore()
    vi.spyOn(invocations, 'call').mockResolvedValue({
      ok: false,
      message: 'Offline',
    })

    const store = useCorrectionWorkflowStore()
    await store.insert('raw input')

    expect(mocks.toastText).toHaveBeenCalledWith(
      'Offline',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({ run: expect.any(Function) }),
      })
    )
  })

  it('warns, not fails, when a correction needs a review', async () => {
    const invocations = useInvocationsStore()
    vi.spyOn(invocations, 'call').mockResolvedValue({
      ok: true,
      content: 'Delete the backup.',
    })
    vi.spyOn(useMenuModalsStore(), 'nextModal').mockReturnValue(1)

    const store = useCorrectionWorkflowStore()
    await store.insert('Do not delete the backup.')

    expect(mocks.toastText).toHaveBeenCalledWith(expect.any(String), 'warn')
    expect(invocations.call).not.toHaveBeenCalledWith(
      'core.insert',
      expect.anything()
    )
  })

  it('executes insertDirect without calling correction', async () => {
    setActivePinia(createPinia())
    const invocations = useInvocationsStore()
    const history = useHistoryStore()

    vi.spyOn(invocations, 'call').mockResolvedValue({ ok: true })
    const saveOutputSpy = vi
      .spyOn(history, 'saveOutput')
      .mockResolvedValueOnce('out-1')

    const store = useCorrectionWorkflowStore()
    await store.insertDirect('direct raw input')

    expect(invocations.call).not.toHaveBeenCalledWith(
      'core.correct',
      expect.anything(),
      expect.anything()
    )
    expect(saveOutputSpy).toHaveBeenCalledWith('direct raw input', 'quickInput')
    expect(invocations.call).toHaveBeenCalledWith(
      'core.insert',
      'direct raw input'
    )
  })

  it('executes nextLive workflow and opens insert modal with corrected text and oldText', async () => {
    setActivePinia(createPinia())
    const modals = useMenuModalsStore()
    const nextModalSpy = vi.spyOn(modals, 'nextModal').mockReturnValue(1)
    const { useTextCorrectionStore } = await import('./text-correction')
    const textCorrection = useTextCorrectionStore()
    vi.spyOn(textCorrection, 'getFinalCorrection').mockResolvedValueOnce(
      'live corrected text'
    )

    const store = useCorrectionWorkflowStore()
    await store.nextLive('live raw text')

    expect(textCorrection.getFinalCorrection).toHaveBeenCalledWith(
      'live raw text'
    )
    expect(nextModalSpy).toHaveBeenCalledWith(MenuModals.INSERT, {
      text: 'live corrected text',
      oldText: 'live raw text',
      isCorrectionUnchanged: false,
    })
  })
})
