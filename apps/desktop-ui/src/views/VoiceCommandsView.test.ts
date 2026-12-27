import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { createCommand } from '../lib/commands/command-config'
import type { OperationCommandParameter } from '../lib/operations/operation-types'
import {
  testOperations,
  testTranslateOperation,
} from '../lib/operations/testing'
import { translate } from '../lib/i18n'
import { i18n } from '../lib/i18n'
import { getLanguageLabelKey } from '../lib/locale/language'
import { loadFakeDesktop, type TestDesktop } from '../test/install-fake-desktop'
import { useMenuModalsStore } from '../stores/menu-modals'
import VoiceCommandsView from './VoiceCommandsView.vue'
import type {
  VoiceCandidate,
  VoiceResolution,
} from '../lib/voice-commands/voice-resolver'
import type { CommandConfig } from '@tyco/shared'
import { DESKTOP_EVENTS } from '@tyco/shared'

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  finish: vi.fn(),
  cancel: vi.fn(),
  cancelRun: vi.fn(),
  run: vi.fn(),
  chooseCommand: vi.fn(),
  clearCommand: vi.fn(),
  pinCommand: vi.fn(),
  pinParameter: vi.fn(),
  clearParameter: vi.fn(),
  stepBack: vi.fn(async () => true),
  choose: vi.fn(),
  setParameter: vi.fn(),
  setContext: vi.fn(),
  hide: vi.fn(),
  release: vi.fn(),
}))
const translation = {
  ...createCommand('core.translate', 'translate'),
  isVoiceEnabled: true,
}
const commands = Array.from({ length: 40 }, (_, index) => ({
  ...createCommand('script', `command-${index}`),
  name: `Command ${index}`,
  description: `Description ${index}`,
  phrases: [`save note ${index}`],
}))
const voice = reactive({
  ...mocks,
  stage: 'recording',
  transcript: '',
  liveTranscript: { committed: '', draft: '' },
  inputText: '',
  selected: undefined as VoiceCandidate | undefined,
  error: '',
  resolution: { kind: 'none', candidates: [] } as VoiceResolution,
  failedParameter: undefined as OperationCommandParameter | undefined,
  canRunLive: false,
  activeCommand: undefined as CommandConfig | undefined,
  activeParameter: undefined as OperationCommandParameter | undefined,
  activeParameters: {} as Record<string, string>,
  get recordingPhase():
    'awaiting-command' | 'awaiting-parameter' | 'capturing-args' {
    if (this.stage !== 'recording' && this.stage !== 'finishing') {
      return 'awaiting-command'
    }
    if (!this.activeCommand) return 'awaiting-command'
    if (this.activeParameter) return 'awaiting-parameter'
    return 'capturing-args'
  },
  command: undefined as CommandConfig | undefined,
  discardedText: '',
  canRun: false,
  canStepBack: false,
  inputIssue: undefined,
  catalog: [translation, ...commands] as CommandConfig[],
  unavailableReason: vi.fn<() => string | undefined>(() => undefined),
})
vi.mock('../stores/voice-commands', () => ({
  useVoiceCommandsStore: () => voice,
}))
const hotkeys = vi.hoisted(() => ({
  load: vi.fn().mockResolvedValue(undefined),
  shortcutLabel: vi.fn((_mode: string) => ''),
}))
vi.mock('../stores/global-hotkeys', () => ({
  useGlobalHotkeysStore: () => hotkeys,
}))
vi.mock('../stores/quick-dismiss', () => ({
  useQuickDismissStore: () => ({ hold: () => mocks.release }),
}))
vi.mock('../composables/use-overlay-nav', () => ({
  useOverlayNav: () => ({ handleEsc: mocks.hide }),
}))
vi.mock('../stores/operations', () => ({
  useOperationsStore: () => testOperations({}, [testTranslateOperation()]),
}))
vi.mock('../components/overlay/ActionOverlayLayout.vue', () => ({
  default: {
    template:
      '<div><slot name="header-extra" /><slot name="preview" /><slot name="actions" /></div>',
  },
}))

const candidate = (commandId: string, text = 'Hello') => ({
  commandId,
  text,
  parameters: {},
  consumedWordCount: 1,
  textOffset: 0,
  commandOffset: 0,
})
let desktop: TestDesktop
const mountView = (
  props: { text?: string; selectionActivationId?: number } = {}
) =>
  mount(VoiceCommandsView, {
    props,
    global: { plugins: [i18n, desktop.pinia] },
    attachTo: document.body,
  })
const entry = (wrapper: ReturnType<typeof mountView>, key: string) =>
  wrapper.find(`.voice-entry[data-key="${key}"]`)
const TRANSLATE_KEY = 'translate'
const contextField = (wrapper: ReturnType<typeof mountView>) =>
  wrapper.find<HTMLTextAreaElement>('.voice-context textarea')

describe('separate voice command overlay', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    desktop = await loadFakeDesktop({
      mode: 'voiceCommands',
      activation: { activationId: 12 },
    })
    Element.prototype.scrollIntoView = vi.fn()
    voice.unavailableReason.mockReturnValue(undefined)
    voice.stage = 'recording'
    voice.selected = undefined
    voice.command = undefined
    voice.error = ''
    voice.inputText = ''
    voice.resolution = { kind: 'none', candidates: [] }
    voice.canRunLive = false
    voice.activeCommand = undefined
    voice.activeParameter = undefined
    voice.activeParameters = {}
    voice.discardedText = ''
    voice.catalog = [translation, ...commands]
  })
  afterEach(() => desktop.dispose())
  it('lists the voice commands as one list and starts recording', () => {
    const wrapper = mountView()
    // the translation is one row whatever the language
    expect(wrapper.findAll('.voice-entry')).toHaveLength(41)
    expect(entry(wrapper, TRANSLATE_KEY).text()).toContain(
      translate('operations.translate')
    )
    expect(wrapper.text()).toContain('save note 39')
    expect(entry(wrapper, 'command-39').attributes('title')).toContain(
      'Description 39'
    )
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false)
    expect(mocks.start).toHaveBeenCalledOnce()
    expect(mocks.run).not.toHaveBeenCalled()
    wrapper.unmount()
    expect(mocks.cancel).toHaveBeenCalled()
    expect(mocks.release).toHaveBeenCalledOnce()
  })
  it('stops the recording on release of the held hotkey, never runs a review', async () => {
    const wrapper = mountView()
    await flushPromises()
    const release = async () => {
      await desktop.emit(DESKTOP_EVENTS.VOICE_RELEASE, 12)
      await flushPromises()
    }
    await release()
    expect(mocks.finish).toHaveBeenCalledExactlyOnceWith('run', {
      allowUnrecognized: true,
    })
    voice.stage = 'review'
    await release()
    expect(mocks.run).not.toHaveBeenCalled()
    expect(mocks.finish).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
  it('presses Run only for the current activation on a repeat activation and cancels on hiding', async () => {
    const wrapper = mountView()
    await flushPromises()
    const finish = async (activationId: number) => {
      await desktop.emit(DESKTOP_EVENTS.VOICE_FINISH, activationId)
      await flushPromises()
    }
    await finish(11)
    expect(mocks.finish).not.toHaveBeenCalled()
    await finish(12)
    expect(mocks.finish).toHaveBeenCalledExactlyOnceWith('run')
    expect(mocks.run).not.toHaveBeenCalled()
    voice.stage = 'review'
    voice.command = translation
    await finish(12)
    expect(mocks.run).toHaveBeenCalledOnce()
    expect(mocks.finish).toHaveBeenCalledOnce()
    // without a chosen command, repeating the hotkey restarts recording
    voice.command = undefined
    await finish(12)
    expect(mocks.start).toHaveBeenCalledTimes(2)
    desktop.setState({ isWindowShown: false })
    await flushPromises()
    expect(mocks.cancel).toHaveBeenCalled()
    wrapper.unmount()
  })
  it('shows the global hotkey in the Run tooltip', async () => {
    hotkeys.shortcutLabel.mockImplementation((mode) =>
      mode === 'voiceCommands' ? 'Ctrl+Alt+K' : ''
    )
    const wrapper = mountView()
    await flushPromises()
    expect(hotkeys.load).toHaveBeenCalled()
    const button = wrapper.get('.shortcut.is-primary')
    expect(button.findAll('kbd').map((key) => key.text())).toEqual([
      'Space',
      'Enter',
    ])
    expect(button.attributes('title')).toContain('Ctrl+Alt+K')
    hotkeys.shortcutLabel.mockImplementation(() => '')
    wrapper.unmount()
  })
  it('runs on Space only once recognized and stops to edit the text on Shift+Space', async () => {
    const wrapper = mountView()
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    expect(mocks.finish).not.toHaveBeenCalled()
    // no text is spoken before the command: there is nothing to edit
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Space', shiftKey: true })
    )
    expect(mocks.finish).not.toHaveBeenCalled()

    voice.activeCommand = translation
    voice.canRunLive = false
    await flushPromises()
    // during text capture phase with activeCommand and no activeParameter, canSubmitLive is true
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    expect(mocks.finish).toHaveBeenLastCalledWith('run')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    expect(mocks.finish).toHaveBeenLastCalledWith('run')

    voice.canRunLive = true
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    expect(mocks.finish).toHaveBeenLastCalledWith('run')
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter' }))
    expect(mocks.finish).toHaveBeenLastCalledWith('run')
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Space', shiftKey: true })
    )
    expect(mocks.finish).toHaveBeenLastCalledWith('review')
    wrapper.unmount()
  })
  it('marks the live match in the list instead of repeating it', async () => {
    const wrapper = mountView()
    voice.resolution = { kind: 'match', candidates: [candidate('command-30')] }
    await flushPromises()
    const row = entry(wrapper, 'command-30')
    expect(row.classes()).toContain('is-marked')
    expect(row.attributes('aria-current')).toBe('true')
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    expect(wrapper.findAll('.voice-entry.is-marked')).toHaveLength(1)
    wrapper.unmount()
  })
  it('lets the user pin a command during recording and pick after recording is finished', async () => {
    const wrapper = mountView()
    await entry(wrapper, 'command-0').trigger('click')
    expect(mocks.pinCommand).toHaveBeenCalledWith('command-0')
    expect(mocks.chooseCommand).not.toHaveBeenCalled()
    voice.stage = 'review'
    await flushPromises()
    await entry(wrapper, 'command-0').trigger('click')
    expect(mocks.chooseCommand).toHaveBeenCalledWith('command-0')
    wrapper.unmount()
  })
  it('picks an ambiguous candidate with its recognized text', async () => {
    const first = candidate('command-1', 'Stripped')
    voice.stage = 'review'
    voice.resolution = {
      kind: 'ambiguous',
      candidates: [first, candidate('command-2')],
    }
    const wrapper = mountView()
    expect(wrapper.findAll('.voice-entry.is-marked')).toHaveLength(2)
    expect(wrapper.text()).toContain(translate('voiceCommands.ambiguous'))
    await entry(wrapper, 'command-1').trigger('click')
    expect(mocks.choose).toHaveBeenCalledWith(first)
    expect(mocks.run).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it('recovers an unrecognized language through the translation row', async () => {
    const choice = {
      ...candidate('translate', 'Klingon Hello!'),
      parameters: { language: 'es-AR' },
    }
    voice.stage = 'review'
    voice.resolution = {
      kind: 'parameter-error',
      candidates: [],
      parameterChoices: [choice],
      failedParameter: { commandId: 'translate', name: 'language' },
    }
    voice.failedParameter = {
      name: 'language',
      description: '',
      voiceErrorKey: 'voiceCommands.languageMissing',
    }
    const wrapper = mountView()
    expect(wrapper.text()).toContain(translate('voiceCommands.languageMissing'))
    voice.failedParameter = undefined
    await entry(wrapper, TRANSLATE_KEY).trigger('click')
    expect(mocks.choose).toHaveBeenCalledWith(choice)
    expect(mocks.run).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it('shows the chosen language as a chip like the live view', () => {
    voice.stage = 'review'
    voice.selected = {
      ...candidate(translation.id),
      parameters: { language: 'en-US' },
    }
    voice.command = translation
    const wrapper = mountView()
    expect(wrapper.find('.voice-catalog').exists()).toBe(false)
    expect(wrapper.find('.voice-language').exists()).toBe(false)
    expect(wrapper.find('.voice-param-chip').text()).toBe(
      translate(getLanguageLabelKey('en-US'))
    )
    wrapper.unmount()
  })
  it('asks for a language the recording did not set', async () => {
    voice.stage = 'review'
    voice.selected = { ...candidate(translation.id), parameters: {} }
    voice.command = translation
    const wrapper = mountView()
    await wrapper.get('.voice-language').trigger('click')
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find(
      (item) => item.textContent === translate(getLanguageLabelKey('es-AR'))
    )
    option!.click()
    expect(mocks.setParameter).toHaveBeenCalledWith('language', 'es-AR')
    expect(mocks.run).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it('runs the reviewed command on Enter and keeps Shift+Enter for new lines', async () => {
    voice.stage = 'review'
    const wrapper = mountView()
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Enter', shiftKey: true })
    )
    expect(mocks.run).not.toHaveBeenCalled()
    // Enter that confirms an IME composition belongs to the text
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Enter', isComposing: true })
    )
    expect(mocks.run).not.toHaveBeenCalled()
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter' }))
    expect(mocks.run).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
  it('edits the recognized text of the chosen command in place', async () => {
    voice.stage = 'review'
    voice.command = translation
    voice.selected = { ...candidate(translation.id), parameters: {} }
    voice.inputText = 'Hello there'
    const wrapper = mountView()
    const field = wrapper.find<HTMLTextAreaElement>('.voice-body textarea')
    expect(field.element.value).toBe('Hello there')
    await field.setValue('Hello, there')
    expect(voice.inputText).toBe('Hello, there')
    expect(wrapper.text()).not.toContain(translate('menu.actions'))
    wrapper.unmount()
  })
  it('shows a short hint when no commands are enabled', () => {
    voice.catalog = []
    const wrapper = mountView()
    expect(wrapper.text()).toContain(translate('voiceCommands.empty'))
    wrapper.unmount()
  })
  it('explains unavailable functions and does not let them be picked', async () => {
    voice.unavailableReason.mockReturnValue('operations.noTranslator')
    voice.stage = 'review'
    const wrapper = mountView()
    const row = entry(wrapper, TRANSLATE_KEY)
    expect(row.attributes('aria-disabled')).toBe('true')
    expect(row.find('.voice-entry-warning').attributes('title')).toBe(
      translate('operations.noTranslator')
    )
    await row.trigger('click')
    expect(mocks.choose).not.toHaveBeenCalled()
    expect(mocks.chooseCommand).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('receives a late selection from its action-menu activation', async () => {
    const wrapper = mountView({ selectionActivationId: 12 })
    expect(mocks.setContext).toHaveBeenLastCalledWith(undefined)

    desktop.setState({ selectedText: 'Late selected text' })
    await flushPromises()
    expect(mocks.setContext).toHaveBeenLastCalledWith({
      selectionText: 'Late selected text',
    })
    expect(contextField(wrapper).element.value).toBe('Late selected text')

    desktop.setState({ activationId: 13, selectedText: 'Another activation' })
    await flushPromises()
    expect(mocks.setContext).toHaveBeenLastCalledWith(undefined)
    expect(wrapper.find('.voice-context').exists()).toBe(false)
    wrapper.unmount()
  })

  it('does not adopt desktop selection without an action-menu context', async () => {
    const wrapper = mountView()
    desktop.setState({ selectedText: 'Unrelated selection' })
    await flushPromises()
    expect(mocks.setContext).toHaveBeenLastCalledWith(undefined)
    expect(wrapper.find('.voice-context').exists()).toBe(false)
    wrapper.unmount()
  })

  it('sets selection context from props and shows preview', async () => {
    const wrapper = mountView({ text: 'Selected text preview' })
    expect(mocks.setContext).toHaveBeenCalledWith({
      selectionText: 'Selected text preview',
    })
    expect(contextField(wrapper).element.value).toBe('Selected text preview')
    await contextField(wrapper).setValue('Corrected selection')
    expect(mocks.setContext).toHaveBeenLastCalledWith({
      selectionText: 'Corrected selection',
    })
    wrapper.unmount()
  })

  it('disables context on remove and restores it on restore', async () => {
    const wrapper = mountView({ text: 'Selected text preview' })
    expect(mocks.setContext).toHaveBeenLastCalledWith({
      selectionText: 'Selected text preview',
    })

    const removeBtn = wrapper.find(
      `button[aria-label="${translate('action.removeContext')}"]`
    )
    expect(removeBtn.exists()).toBe(true)
    await removeBtn.trigger('click')
    await flushPromises()

    expect(wrapper.find('.context-disabled-banner').exists()).toBe(true)
    expect(mocks.setContext).toHaveBeenLastCalledWith(undefined)

    const restoreBtn = wrapper.find('.context-restore-btn')
    expect(restoreBtn.exists()).toBe(true)
    await restoreBtn.trigger('click')
    await flushPromises()

    expect(wrapper.find('.context-disabled-banner').exists()).toBe(false)
    expect(mocks.setContext).toHaveBeenLastCalledWith({
      selectionText: 'Selected text preview',
    })
    wrapper.unmount()
  })

  it('opens and clears the shared pending modal while a command is running', async () => {
    const menuModalsStore = useMenuModalsStore()
    const wrapper = mountView()
    expect(menuModalsStore.pendingModal).toBeNull()

    voice.command = commands[0]
    voice.stage = 'running'
    await flushPromises()
    expect(menuModalsStore.pendingModal).toMatchObject({
      label: translate('commands.running', { name: 'Command 0' }),
    })

    // cancelling the run keeps the overlay on its review
    menuModalsStore.pendingModal?.onCancel?.()
    expect(mocks.cancelRun).toHaveBeenCalledOnce()
    expect(mocks.cancel).not.toHaveBeenCalled()
    expect(mocks.hide).not.toHaveBeenCalled()

    voice.stage = 'review'
    await flushPromises()
    expect(menuModalsStore.pendingModal).toBeNull()
    wrapper.unmount()
  })

  it('renders slot shortcut keys on the first 15 command cards and picks via slot key', async () => {
    const wrapper = mountView()
    await flushPromises()

    const slotKeys = wrapper.findAll('.voice-entry-slot-key')
    expect(slotKeys).toHaveLength(15)
    expect(slotKeys[0].text()).toBe('Q')
    expect(slotKeys[1].text()).toBe('W')
    expect(slotKeys[14].text()).toBe('B')

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'q', code: 'KeyQ' })
    )
    await flushPromises()
    expect(mocks.pinCommand).toHaveBeenCalledWith(translation.id)
    wrapper.unmount()
  })

  it('picks active parameter option via slot key and steps back on Backspace', async () => {
    voice.activeCommand = translation
    voice.activeParameter = {
      name: 'language',
      description: '',
      voiceErrorKey: 'voiceCommands.languageMissing',
      options: [
        { value: 'es-AR', label: 'Spanish' },
        { value: 'en-US', label: 'English' },
      ],
    }
    voice.activeParameters = {}
    voice.canStepBack = true
    const wrapper = mountView()
    await flushPromises()

    const paramSlots = wrapper.findAll('.voice-param-slot-key')
    expect(paramSlots).toHaveLength(2)
    expect(paramSlots[0].text()).toBe('Q')
    expect(paramSlots[1].text()).toBe('W')

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'q', code: 'KeyQ' })
    )
    await flushPromises()
    expect(mocks.pinParameter).toHaveBeenCalledWith('language', 'en-US')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace' }))
    await flushPromises()
    expect(mocks.stepBack).toHaveBeenCalledOnce()

    voice.canStepBack = false
    wrapper.unmount()
  })
})
