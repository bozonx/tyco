import { flushPromises, mount } from '@vue/test-utils'
import { installCloseWindowKeys } from '../test/close-window-keys'
import { nextTick, reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type DEFAULT_USER_CONFIG } from '@tyco/shared'
import { loadFakeDesktop, type TestDesktop } from '../test/install-fake-desktop'
import WriteView from './WriteView.vue'

const mocks = vi.hoisted(() => ({
  writer: {
    value: 'Original text',
    flushHistory: vi.fn().mockResolvedValue(null),
    requestFocus: vi.fn(),
    requestFocusAndSelectAll: vi.fn(),
    startSession: vi.fn(),
    discard: vi.fn(),
    clear: vi.fn(),
    setValue: vi.fn(),
    replaceValue: vi.fn(),
  },
  modals: {
    hasOpenModal: false,
    pendingModal: null as object | null,
    nextModal: vi.fn(),
    cancelPending: vi.fn(),
    closeAll: vi.fn(),
  },
  correction: {
    insert: vi.fn(),
    insertLive: vi.fn(),
    nextLive: vi.fn(),
    insertDirect: vi.fn(),
    cancelInsert: vi.fn(),
    schedulePrecorrection: vi.fn(),
    cancelPrecorrection: vi.fn(),
  },
  textCorrection: {
    liveStatus: 'idle' as string,
    liveCorrectedText: '',
    liveResolvedText: '',
    getCachedLiveCorrection: vi.fn(),
    handleLiveInput: vi.fn(),
    getFinalCorrection: vi.fn(),
    resetLive: vi.fn(),
    cancelLive: vi.fn(),
  },
}))
vi.mock('../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))
vi.mock('../stores/quick-input', () => ({
  useQuickInputStore: () => reactive(mocks.writer),
}))
vi.mock('../stores/text-correction', () => ({
  useTextCorrectionStore: () => reactive(mocks.textCorrection),
}))
vi.mock('../stores/menu-modals', () => ({
  MenuModals: { INSERT: 'insert' },
  useMenuModalsStore: () => reactive(mocks.modals),
}))
vi.mock('../stores/correction-workflow', () => ({
  useCorrectionWorkflowStore: () => mocks.correction,
}))
vi.mock('../stores/nav-panel', () => ({
  useNavPanelStore: () => ({ resetNavPanelState: vi.fn() }),
}))
vi.mock('../components/quick/WriteModeInput.vue', async () => {
  const { defineComponent, ref } = await import('vue')
  return {
    default: defineComponent({
      setup(_props, { expose }) {
        const element = ref<HTMLTextAreaElement | null>(null)
        expose({
          getSelection: () =>
            element.value
              ? {
                  start: element.value.selectionStart,
                  end: element.value.selectionEnd,
                }
              : null,
          focus: () => element.value?.focus(),
          select: (start: number, end: number) =>
            element.value?.setSelectionRange(start, end),
          isFocused: () => document.activeElement === element.value,
        })
        return { element }
      },
      template: '<textarea ref="element" />',
    }),
  }
})

let wrapper: ReturnType<typeof mount>
let desktop: TestDesktop
const setQuickWindow = (
  patch: Partial<typeof DEFAULT_USER_CONFIG.quickWindow>
) =>
  desktop.setUserConfig({
    quickWindow: { ...desktop.backend.userConfig.quickWindow, ...patch },
  })
const press = (code: string, options: KeyboardEventInit = {}) =>
  window.dispatchEvent(
    new KeyboardEvent('keydown', {
      code,
      key: code,
      bubbles: true,
      cancelable: true,
      ...options,
    })
  )
beforeEach(async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  desktop = await loadFakeDesktop({
    mode: 'quickInput',
    activation: { activationId: 1 },
  })
  desktop.backend.handle('hide_window', () => undefined)
  mocks.writer.value = 'Original text'
  mocks.modals.pendingModal = null
  mocks.modals.hasOpenModal = false
  mocks.textCorrection.liveStatus = 'idle'
  mocks.textCorrection.liveCorrectedText = ''
  mocks.textCorrection.liveResolvedText = ''
  wrapper = mount(WriteView, { global: { plugins: [desktop.pinia] } })
  vi.clearAllMocks()
})
afterEach(() => {
  wrapper.unmount()
  vi.unstubAllGlobals()
  desktop.dispose()
})

describe('quick input screen', () => {
  it('loads explicit text delivered with a new activation', async () => {
    desktop.setState({ activationId: 2, quickInputText: 'Transferred words' })
    await nextTick()
    expect(mocks.writer.replaceValue).toHaveBeenCalledWith('Transferred words')
  })

  it('corrects and inserts on Enter without opening the next step', () => {
    press('Enter')
    expect(mocks.correction.insert).toHaveBeenCalledWith('Original text')
    expect(mocks.modals.nextModal).not.toHaveBeenCalled()
  })

  it('opens actions on Shift+Space with original text and ignores other Enters', () => {
    press('Enter', { altKey: true })
    press('Enter', { ctrlKey: true })
    expect(mocks.correction.insert).not.toHaveBeenCalled()
    expect(mocks.modals.nextModal).not.toHaveBeenCalled()
    press('Space', { shiftKey: true })
    expect(mocks.modals.nextModal).toHaveBeenCalledWith('insert', {
      text: 'Original text',
    })
    expect(mocks.correction.insert).not.toHaveBeenCalled()
  })

  it('stops what the input started on Shift+Escape too', async () => {
    installCloseWindowKeys()
    press('Escape', { shiftKey: true })
    expect(mocks.writer.discard).toHaveBeenCalledOnce()
    expect(mocks.correction.cancelInsert).toHaveBeenCalledOnce()
    expect(mocks.correction.cancelPrecorrection).toHaveBeenCalledOnce()
    await flushPromises()
    expect(desktop.backend.callsOf('hide_window')).toHaveLength(1)
  })

  it('closes on close button click', async () => {
    installCloseWindowKeys()
    await wrapper.find('.action-overlay-close').trigger('click')
    expect(mocks.writer.discard).toHaveBeenCalledOnce()
    expect(mocks.correction.cancelInsert).toHaveBeenCalledOnce()
    await flushPromises()
    expect(desktop.backend.callsOf('hide_window')).toHaveLength(1)
  })

  it('keeps newline and cancel behavior', async () => {
    press('Enter', { shiftKey: true })
    expect(mocks.writer.setValue).toHaveBeenCalled()
    press('Escape')
    expect(mocks.writer.discard).toHaveBeenCalledOnce()
    expect(mocks.correction.cancelInsert).toHaveBeenCalledOnce()
    await flushPromises()
    expect(desktop.backend.callsOf('hide_window')).toHaveLength(1)
  })

  it('blocks duplicate submissions while pending but allows cancellation', async () => {
    reactive(mocks.modals).pendingModal = {}
    await nextTick()
    press('Enter')
    press('Space', { shiftKey: true })
    expect(mocks.correction.insert).not.toHaveBeenCalled()
    expect(mocks.modals.nextModal).not.toHaveBeenCalled()
    press('Escape')
    expect(mocks.modals.cancelPending).toHaveBeenCalledOnce()
  })

  it('sends with Ctrl+Enter in that mode and updates the hint', async () => {
    desktop.setUserConfig({
      editor: { ...desktop.backend.userConfig.editor, submitKey: 'Ctrl+Enter' },
    })
    await nextTick()
    press('Enter')
    expect(mocks.correction.insert).not.toHaveBeenCalled()
    expect(mocks.writer.setValue).toHaveBeenCalledOnce()
    press('Enter', { ctrlKey: true })
    expect(mocks.correction.insert).toHaveBeenCalledWith('Original text')
    expect(wrapper.text()).toContain('Ctrl+Enter')
  })

  it('ignores composition and repeated submission keys', () => {
    press('Enter', { isComposing: true })
    press('Enter', { repeat: true })
    expect(mocks.correction.insert).not.toHaveBeenCalled()
  })

  it('cancels pending insertion when hidden or reactivated', async () => {
    desktop.setState({ isWindowShown: false })
    await nextTick()
    expect(mocks.correction.cancelInsert).toHaveBeenCalledOnce()
    desktop.setState({ activationId: 2 })
    await nextTick()
    expect(mocks.correction.cancelInsert).toHaveBeenCalledTimes(2)
  })

  it('focuses kept text without selecting it on reopening', async () => {
    mocks.writer.startSession.mockReturnValueOnce(true)
    desktop.setState({ activationId: 2 })
    await nextTick()
    expect(mocks.writer.requestFocusAndSelectAll).not.toHaveBeenCalled()
    expect(mocks.writer.requestFocus).toHaveBeenCalledOnce()

    mocks.writer.startSession.mockReturnValueOnce(false)
    desktop.setState({ activationId: 3 })
    await nextTick()
    expect(mocks.writer.requestFocus).toHaveBeenCalledTimes(2)
  })

  it('brings back no earlier text on ArrowUp in an empty input', () => {
    const writer = reactive(mocks.writer)
    writer.value = ''
    press('ArrowUp')
    expect(mocks.writer.setValue).not.toHaveBeenCalled()
    writer.value = 'Original text'
  })

  it('handles live correction mode and submits via insertLive', async () => {
    setQuickWindow({ correctionMode: 'live' })
    await nextTick()

    const writer = reactive(mocks.writer)
    writer.value = 'Live input'
    await nextTick()
    expect(mocks.textCorrection.handleLiveInput).toHaveBeenCalledWith(
      'Live input'
    )

    press('Enter')
    expect(mocks.correction.insertLive).toHaveBeenCalledWith('Live input')

    press('Space', { shiftKey: true })
    expect(mocks.correction.nextLive).toHaveBeenCalledWith('Live input')
    expect(mocks.modals.nextModal).not.toHaveBeenCalled()
  })

  it('handles off correction mode and submits via insertDirect', async () => {
    setQuickWindow({ correctionMode: 'off' })
    await nextTick()

    press('Enter')
    expect(mocks.correction.insertDirect).toHaveBeenCalledWith('Original text')
  })

  it('inserts a text too short to correct as typed', async () => {
    const writer = reactive(mocks.writer)
    writer.value = 'ok'
    await nextTick()
    press('Enter')
    expect(mocks.correction.insertDirect).toHaveBeenCalledWith('ok')
    expect(mocks.correction.insert).not.toHaveBeenCalled()
  })

  it('takes the live correction on Tab', async () => {
    setQuickWindow({ correctionMode: 'live' })
    const writer = reactive(mocks.writer)
    writer.value = 'Live inpt'
    const textCorrection = reactive(mocks.textCorrection)
    textCorrection.liveStatus = 'ready'
    textCorrection.liveResolvedText = 'Live inpt'
    textCorrection.liveCorrectedText = 'Live input'
    mocks.textCorrection.getCachedLiveCorrection.mockReturnValue('Live input')
    await nextTick()
    await nextTick()
    press('Tab', { key: 'Tab' })
    expect(mocks.writer.setValue).toHaveBeenCalledWith('Live input')
  })
})
