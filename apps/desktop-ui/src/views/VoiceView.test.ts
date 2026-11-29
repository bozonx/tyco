import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { APP_ROUTES } from '../lib/navigation/routes'
import { useQuickInputStore } from '../stores/quick-input'
import { useHistoryStore } from '../stores/history'
import { loadFakeDesktop, type TestDesktop } from '../test/install-fake-desktop'
import VoiceView from './VoiceView.vue'

const mocks = vi.hoisted(() => ({
  insertAction: vi.fn(),
  copyAction: vi.fn(),
  transformationAction: vi.fn(),
  toEditor: vi.fn(),
  navPanel: { resetNavPanelState: vi.fn() },
  menuModals: { hasOpenModal: false },
  navigationPush: vi.fn(),
  finishSignal: {
    mode: (): string | undefined => undefined,
    confirm: () => {},
  },
}))

vi.mock('../composables/use-editor-navigation', () => ({
  useEditorNavigation: () => ({ toEditor: mocks.toEditor }),
}))

vi.mock('../composables/use-voice-finish-signal', () => ({
  useVoiceFinishSignal: (mode: () => string | undefined, confirm: () => void) =>
    (mocks.finishSignal = { mode, confirm }),
}))

vi.mock('../navigation', () => ({
  appNavigation: { push: mocks.navigationPush },
}))

vi.mock('../components/common/ContentPadding.vue', () => ({
  default: { template: '<div class="content-padding-stub"><slot /></div>' },
}))

vi.mock('../components/menu/VoiceRecognitionMenu.vue', () => ({
  default: {
    name: 'VoiceRecognitionMenu',
    props: ['variant', 'finishBehavior', 'activationMode', 'target'],
    emits: ['corrected', 'cancelled'],
    template: '<div class="voice-menu-stub" :data-variant="variant" />',
  },
}))

vi.mock('../components/voice/QuickModeSwitch.vue', () => ({
  default: { template: '<button class="mode-switch-stub" />' },
}))
vi.mock('../components/quick/OverlayDragHandle.vue', () => ({
  default: { template: '<div />' },
}))
vi.mock('../components/menu/InsertMenu.vue', () => ({
  default: {
    name: 'InsertMenu',
    props: ['text', 'oldText', 'allowInsertButton', 'shortcutsDisabled'],
    template:
      '<div class="insert-menu-stub" :data-text="text" :data-disabled="shortcutsDisabled" />',
  },
}))

vi.mock('../stores/nav-panel', () => ({
  useNavPanelStore: () => mocks.navPanel,
}))

vi.mock('../stores/menu-modals', () => ({
  useMenuModalsStore: () => mocks.menuModals,
}))

vi.mock('../stores/action-menu', () => ({
  useActionMenuStore: () => {
    const actions = () => [
      { id: 'insertIntoWindow', action: mocks.insertAction },
      { id: 'copyToClipboard', action: mocks.copyAction },
    ]
    return {
      openPage: vi.fn(),
      getDefaultActions: actions,
      getShortcutActions: () => [
        { id: 'copyToClipboard', action: mocks.copyAction },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { id: 'transformationMenu', action: mocks.transformationAction },
      ],
      runDefaultAction: async (id: string, text: string) => {
        const action = actions().find((item) => item.id === id)
        await action?.action(text)
        return Boolean(action)
      },
    }
  },
}))

describe('VoiceView.vue', () => {
  let desktop: TestDesktop
  const openWindow = async (label: 'main' | 'quick') => {
    desktop?.dispose()
    desktop = await loadFakeDesktop(
      { activation: { mode: 'voice', activationId: 1, windowId: '123' } },
      label
    )
    desktop.backend.handle('hide_window', () => undefined)
  }
  const hideCalls = async () => {
    await flushPromises()
    return desktop.backend.callsOf('hide_window')
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    await openWindow('quick')
    mocks.menuModals.hasOpenModal = false
  })

  afterEach(() => desktop.dispose())

  it('resets nav panel state on creation and renders voice recognition menu inside padding', () => {
    const wrapper = mount(VoiceView, { props: { bar: false } })

    expect(mocks.navPanel.resetNavPanelState).toHaveBeenCalledWith({
      panelVisible: false,
    })
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })
    expect(voiceMenu.exists()).toBe(true)
    expect(voiceMenu.props('finishBehavior')).toBe('insertIntoTarget')
    expect(voiceMenu.props('target')).toBe('external')
    expect(voiceMenu.props('variant')).toBeUndefined()
    expect(wrapper.emitted('result-shown')?.[0]).toEqual([false])
  })

  it('renders within a bar layer when bar prop is true', () => {
    const wrapper = mount(VoiceView, { props: { bar: true } })

    expect(wrapper.find('.voice-bar-layer').exists()).toBe(true)
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })
    expect(voiceMenu.props('variant')).toBe('bar')
  })

  it('keeps dictated text in quick input instead of inserting it when editing', async () => {
    desktop.backend.handle('activate_mode', () => undefined)
    const wrapper = mount(VoiceView)
    wrapper
      .findComponent({ name: 'VoiceRecognitionMenu' })
      .vm.$emit(
        'corrected',
        'Edit these words',
        'Edit these words',
        undefined,
        'edit'
      )
    await flushPromises()
    expect(useQuickInputStore().value).toBe('Edit these words')
    expect(desktop.backend.callsOf('activate_mode')).toEqual([
      { mode: 'quickInput', text: 'Edit these words' },
    ])
    expect(mocks.insertAction).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('inserts into target window directly when canInsertIntoWindow is true and intent is not next', async () => {
    const wrapper = mount(VoiceView, { props: { bar: false } })
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })

    voiceMenu.vm.$emit(
      'corrected',
      'Dictated text',
      'Dictated text',
      undefined,
      'insert'
    )
    await flushPromises()

    expect(mocks.insertAction).toHaveBeenCalledWith('Dictated text')
    expect(wrapper.findComponent({ name: 'InsertMenu' }).exists()).toBe(false)
  })

  it('separates a dictation from the one inserted into the window before', async () => {
    const wrapper = mount(VoiceView, { props: { bar: false } })
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })
    for (const text of ['First.', 'Second']) {
      voiceMenu.vm.$emit('corrected', text, text, undefined, 'insert')
      await flushPromises()
    }
    expect(mocks.insertAction.mock.calls).toEqual([['First.'], [' Second']])
  })

  it('copies to clipboard directly when intent is copy', async () => {
    const wrapper = mount(VoiceView, { props: { bar: false } })
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })

    voiceMenu.vm.$emit(
      'corrected',
      'Dictated text',
      'Dictated text',
      undefined,
      'copy'
    )
    await flushPromises()

    expect(mocks.copyAction).toHaveBeenCalledWith('Dictated text')
    expect(wrapper.findComponent({ name: 'InsertMenu' }).exists()).toBe(false)
  })

  it('shows InsertMenu and executes buffered slot action when intent is a slot action', async () => {
    const wrapper = mount(VoiceView, { props: { bar: false } })
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })

    voiceMenu.vm.$emit(
      'corrected',
      'Corrected text',
      'Raw text',
      'Corrected text',
      {
        slotIndex: 8,
        key: 'F',
        label: 'action.transformationMenu',
        icon: 'mdi:auto-fix',
      }
    )
    await flushPromises()

    const insertMenu = wrapper.findComponent({ name: 'InsertMenu' })
    expect(insertMenu.exists()).toBe(true)
    expect(insertMenu.props('text')).toBe('Corrected text')
    expect(mocks.transformationAction).toHaveBeenCalledWith('Corrected text')
  })

  it('transfers dictated text to editor when intent is editor', async () => {
    const wrapper = mount(VoiceView, { props: { bar: false } })
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })

    voiceMenu.vm.$emit(
      'corrected',
      'Dictated text',
      'Dictated text',
      undefined,
      'editor'
    )
    await flushPromises()

    expect(mocks.toEditor).toHaveBeenCalledWith('Dictated text')
    expect(wrapper.findComponent({ name: 'InsertMenu' }).exists()).toBe(false)
  })

  it('shows InsertMenu when canInsertIntoWindow is false', async () => {
    desktop.setState({ windowId: null })
    const wrapper = mount(VoiceView, { props: { bar: false } })
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })

    voiceMenu.vm.$emit(
      'corrected',
      'Review text',
      'Review text',
      undefined,
      'insert'
    )
    await flushPromises()

    expect(mocks.insertAction).not.toHaveBeenCalled()
    const insertMenu = wrapper.findComponent({ name: 'InsertMenu' })
    expect(insertMenu.exists()).toBe(true)
    expect(insertMenu.props('text')).toBe('Review text')
    expect(insertMenu.props('allowInsertButton')).toBe(true)
    expect(wrapper.emitted('result-shown')?.at(-1)).toEqual([true])
  })

  it('shows InsertMenu when intent is next even if canInsertIntoWindow is true', async () => {
    const wrapper = mount(VoiceView, { props: { bar: false } })
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })

    voiceMenu.vm.$emit(
      'corrected',
      'Styled result',
      'Raw transcript',
      'Styled result',
      'next'
    )
    await flushPromises()

    expect(mocks.insertAction).not.toHaveBeenCalled()
    const insertMenu = wrapper.findComponent({ name: 'InsertMenu' })
    expect(insertMenu.exists()).toBe(true)
    expect(insertMenu.props('text')).toBe('Styled result')
    expect(insertMenu.props('oldText')).toBe('Raw transcript')
  })

  it('starts a new dictation when its hotkey comes again in the actions step', async () => {
    const wrapper = mount(VoiceView, { props: { bar: true } })
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })
    expect(voiceMenu.props('activationMode')).toBe('voice')
    expect(mocks.finishSignal.mode()).toBeUndefined()

    voiceMenu.vm.$emit('corrected', 'Text', 'Text', undefined, 'next')
    await flushPromises()
    expect(mocks.finishSignal.mode()).toBe('voice')

    mocks.finishSignal.confirm()
    await flushPromises()
    expect(wrapper.findComponent({ name: 'InsertMenu' }).exists()).toBe(false)
    expect(
      wrapper.findComponent({ name: 'VoiceRecognitionMenu' }).exists()
    ).toBe(true)
  })

  it('leaves the hotkey to the quick window', async () => {
    await openWindow('main')
    const wrapper = mount(VoiceView, { props: { bar: false } })
    expect(
      wrapper
        .findComponent({ name: 'VoiceRecognitionMenu' })
        .props('activationMode')
    ).toBeUndefined()
  })

  it('hides quick window on cancellation when window label is quick', async () => {
    await openWindow('quick')
    const wrapper = mount(VoiceView, { props: { bar: false } })
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })

    voiceMenu.vm.$emit('cancelled')
    await flushPromises()

    expect(await hideCalls()).toHaveLength(1)
    expect(mocks.navigationPush).not.toHaveBeenCalled()
  })

  it('navigates to editor on cancellation when window label is main', async () => {
    await openWindow('main')
    const wrapper = mount(VoiceView, { props: { bar: false } })
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })

    voiceMenu.vm.$emit('cancelled')
    await flushPromises()

    expect(mocks.navigationPush).toHaveBeenCalledWith(APP_ROUTES.EDITOR.path)
    expect(await hideCalls()).toEqual([])
  })

  it('ignores cancellation if window is hidden or mode is not voice', async () => {
    desktop.setState({ isWindowShown: false })
    const wrapper = mount(VoiceView, { props: { bar: false } })
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })

    voiceMenu.vm.$emit('cancelled')
    await flushPromises()

    expect(await hideCalls()).toEqual([])
    expect(mocks.navigationPush).not.toHaveBeenCalled()
  })

  it('keeps an untaken result in the quick window until it leaves the app', async () => {
    const wrapper = mount(VoiceView, { props: { bar: false } })
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })
    const insertMenu = () => wrapper.findComponent({ name: 'InsertMenu' })

    voiceMenu.vm.$emit('corrected', 'Text', 'Text', undefined, 'next')
    await flushPromises()
    expect(insertMenu().exists()).toBe(true)

    desktop.setState({ isWindowShown: false })
    await nextTick()
    desktop.setState({ activationId: 2, isWindowShown: true })
    await flushPromises()
    expect(insertMenu().exists()).toBe(true)
    wrapper.unmount()

    // a switch to another mode and back still finds it
    const reopened = mount(VoiceView, { props: { bar: false } })
    expect(reopened.findComponent({ name: 'InsertMenu' }).exists()).toBe(true)

    await useHistoryStore().saveOutput('Text')
    await flushPromises()
    expect(reopened.findComponent({ name: 'InsertMenu' }).exists()).toBe(false)
  })

  it('clears the result when the main window hides or activationId changes', async () => {
    await openWindow('main')
    const wrapper = mount(VoiceView, { props: { bar: false } })
    const voiceMenu = wrapper.findComponent({ name: 'VoiceRecognitionMenu' })

    voiceMenu.vm.$emit('corrected', 'Text', 'Text', undefined, 'next')
    await flushPromises()
    expect(wrapper.findComponent({ name: 'InsertMenu' }).exists()).toBe(true)

    desktop.setState({ activationId: 2 })
    await nextTick()
    await flushPromises()

    expect(wrapper.findComponent({ name: 'InsertMenu' }).exists()).toBe(false)
  })
})
