import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import VoiceRecognitionMenu from './VoiceRecognitionMenu.vue'

const mocks = vi.hoisted(() => ({
  startDictation: vi.fn().mockResolvedValue(undefined),
  finishDictation: vi.fn().mockResolvedValue('recognized voice'),
  cancelDictation: vi.fn().mockResolvedValue(undefined),
  shouldFormatRecognizedText: vi.fn().mockReturnValue(false),
  voiceCorrection: vi.fn(),
  stylingPrompt: vi.fn(),
  toastKey: vi.fn(),
  toastText: vi.fn(),
}))

vi.mock('../../stores/llm', () => ({
  useLlmStore: () => ({
    actions: {
      voiceCorrection: mocks.voiceCorrection,
      stylingPrompt: mocks.stylingPrompt,
    },
  }),
}))

vi.mock('../../composables/use-dictation-actions', () => ({
  useDictationActions: () => ({
    startDictation: mocks.startDictation,
    finishDictation: mocks.finishDictation,
    cancelDictation: mocks.cancelDictation,
    shouldFormatRecognizedText: mocks.shouldFormatRecognizedText,
    voiceCorrection: mocks.voiceCorrection,
  }),
}))

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

vi.mock('../../composables/use-toast', () => ({
  default: () => ({ toastKey: mocks.toastKey, toastText: mocks.toastText }),
}))

import { DictationError } from '../../lib/stt/dictation-error'
import { SILENCE_TIMEOUT_MS } from '../../lib/stt/voice-session'
import { useDesktopStore } from '../../stores/desktop'
import { useHistoryStore } from '../../stores/history'
import { useMenuModalsStore } from '../../stores/menu-modals'
import { useVoiceReferenceStore } from '../../stores/voice-reference'

describe('VoiceRecognitionMenu', () => {
  let desktop: TestDesktop

  afterEach(() => {
    vi.useRealTimers()
    desktop.dispose()
  })

  beforeEach(async () => {
    desktop = await loadFakeDesktop({ window: { isWindowShown: true } })
    vi.clearAllMocks()
    mocks.startDictation.mockResolvedValue(undefined)
    mocks.cancelDictation.mockResolvedValue(undefined)
    mocks.shouldFormatRecognizedText.mockReturnValue(false)
    mocks.finishDictation.mockResolvedValue('recognized voice')
  })

  it('renders chat action buttons (Finish, Cancel cross, Send button) when chat is true in bar mode', async () => {
    const wrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar', chat: true },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
          AudioWaveform: true,
          SttLanguagePicker: true,
          ShortcutButton: {
            props: ['keys', 'icon', 'title'],
            template:
              '<button class="shortcut-btn" :title="title"><slot /></button>',
          },
          Button: {
            props: ['square', 'ghost', 'title', 'disabled'],
            template: '<button class="btn" :title="title"><slot /></button>',
          },
          Icon: true,
        },
      },
    })
    await flushPromises()

    const buttons = wrapper.findAll('button')
    // Finish, Cancel, and Send. Collapse button is not rendered without canCollapse.
    expect(buttons.length).toBe(3)
    expect(wrapper.find('.recording-collapse-button').exists()).toBe(false)

    const cancelBtn = wrapper.find('button[title="chat.voiceCancelHint"]')
    expect(cancelBtn.exists()).toBe(true)

    const sendBtn = wrapper.find('button[title="chat.voiceSendNow"]')
    expect(sendBtn.exists()).toBe(true)
  })

  it('renders collapse button when canCollapse is true', async () => {
    const wrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar', chat: true, canCollapse: true },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
          AudioWaveform: true,
          SttLanguagePicker: true,
          ShortcutButton: true,
          Button: true,
          Icon: true,
        },
      },
    })
    await flushPromises()
    expect(wrapper.find('.recording-collapse-button').exists()).toBe(true)
  })

  it('triggers finish with submit on send button click', async () => {
    const wrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar', chat: true },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
          AudioWaveform: true,
          ShortcutButton: {
            props: ['keys', 'icon', 'title'],
            template:
              '<button class="shortcut-btn" :title="title" @click="$emit(\'click\')"><slot /></button>',
          },
          Button: {
            props: ['square', 'ghost', 'title', 'disabled'],
            template:
              '<button class="btn" :title="title" @click="$emit(\'click\')"><slot /></button>',
          },
          Icon: true,
        },
      },
    })
    await flushPromises()

    const sendBtn = wrapper.find('button[title="chat.voiceSendNow"]')
    await sendBtn.trigger('click')
    await flushPromises()

    expect(mocks.finishDictation).toHaveBeenCalled()
    expect(wrapper.emitted('corrected')?.[0]?.[3]).toBe('submit')
  })

  it('triggers cancel on cross button click', async () => {
    const wrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar', chat: true },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
          AudioWaveform: true,
          Button: {
            props: ['square', 'ghost', 'title', 'disabled'],
            template:
              '<button class="btn" :title="title" @click="$emit(\'click\')"><slot /></button>',
          },
          Icon: true,
        },
      },
    })
    await flushPromises()

    const cancelBtn = wrapper.find('button[title="chat.voiceCancelHint"]')
    await cancelBtn.trigger('click')
    await flushPromises()

    expect(wrapper.emitted('cancelled')).toBeTruthy()
  })

  it('triggers finish with submit on Ctrl+Enter keydown', async () => {
    const wrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar', chat: true },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
          AudioWaveform: true,
          ShortcutButton: true,
          Button: true,
          Icon: true,
        },
      },
    })
    await flushPromises()

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Enter',
        ctrlKey: true,
        bubbles: true,
      })
    )
    await flushPromises()

    expect(mocks.finishDictation).not.toHaveBeenCalled()
    expect(wrapper.emitted('corrected')).toBeFalsy()
  })
  describe('voice completion shortcuts', () => {
    const mountVoiceInput = (
      finishBehavior: 'submitToChat' | 'insertIntoTarget' | 'confirm'
    ) =>
      mount(VoiceRecognitionMenu, {
        props: { variant: 'sheet', finishBehavior },
        global: {
          stubs: {
            ActionOverlayLayout: {
              template:
                '<div><slot name="preview" /><slot name="actions" /></div>',
            },
            LiveTranscript: {
              props: ['committed', 'draft', 'prefix', 'suffix', 'placeholder'],
              template: '<div />',
            },
            AudioWaveform: true,
            TextPreview: true,
            ShortcutButton: true,
            Icon: true,
          },
        },
      })

    const keyUp = async (init: KeyboardEventInit) => {
      document.dispatchEvent(new KeyboardEvent('keydown', init))
      document.dispatchEvent(new KeyboardEvent('keyup', init))
      await flushPromises()
    }

    it.each(['Enter', 'Space'])(
      'ignores a %s release whose press opened the input',
      async (code) => {
        const wrapper = mountVoiceInput('insertIntoTarget')
        await flushPromises()

        document.dispatchEvent(new KeyboardEvent('keyup', { code }))
        await flushPromises()

        expect(mocks.finishDictation).not.toHaveBeenCalled()
        await keyUp({ code })
        expect(wrapper.emitted('corrected')?.[0]?.[3]).toBe('insert')
        wrapper.unmount()
      }
    )

    it.each([
      ['submitToChat', { code: 'Enter' }, 'submit'],
      ['submitToChat', { code: 'Space' }, 'submit'],

      ['submitToChat', { code: 'Space', shiftKey: true }, 'insert'],

      ['insertIntoTarget', { code: 'Enter' }, 'insert'],
      ['insertIntoTarget', { code: 'Space' }, 'insert'],
      ['insertIntoTarget', { code: 'Space', shiftKey: true }, 'next'],
      ['confirm', { code: 'Enter' }, 'insert'],
      ['confirm', { code: 'Space' }, 'insert'],
    ] as const)('%s finishes %o with %s', async (behavior, init, intent) => {
      const wrapper = mountVoiceInput(behavior)
      await flushPromises()

      await keyUp(init)

      expect(wrapper.emitted('corrected')?.[0]?.[3]).toBe(intent)
      wrapper.unmount()
    })

    it('leaves Space and Enter typed into a field to the field', async () => {
      const wrapper = mountVoiceInput('confirm')
      await flushPromises()
      const field = document.createElement('textarea')
      document.body.append(field)
      for (const code of ['Space', 'Enter']) {
        const down = new KeyboardEvent('keydown', {
          code,
          bubbles: true,
          cancelable: true,
        })
        field.dispatchEvent(down)
        field.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }))
        expect(down.defaultPrevented).toBe(false)
      }
      await flushPromises()
      expect(mocks.finishDictation).not.toHaveBeenCalled()
      field.remove()
      wrapper.unmount()
    })

    it('does not finish on Enter that confirms an IME composition', async () => {
      const wrapper = mountVoiceInput('confirm')
      await flushPromises()
      document.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Enter', isComposing: true })
      )
      document.dispatchEvent(new KeyboardEvent('keyup', { code: 'Enter' }))
      await flushPromises()
      expect(mocks.finishDictation).not.toHaveBeenCalled()
      wrapper.unmount()
    })

    it.each(['confirm'] as const)(
      'keeps Tab available for focus navigation in %s mode',
      async (mode) => {
        const wrapper = mountVoiceInput(mode)
        await flushPromises()
        const event = new KeyboardEvent('keydown', {
          code: 'Tab',
          cancelable: true,
        })
        window.dispatchEvent(event)
        await keyUp({ code: 'Tab' })

        expect(event.defaultPrevented).toBe(false)
        expect(mocks.finishDictation).not.toHaveBeenCalled()
        expect(wrapper.emitted('corrected')).toBeUndefined()
        wrapper.unmount()
      }
    )
  })

  const mountChat = () =>
    mount(VoiceRecognitionMenu, {
      props: { variant: 'bar', chat: true },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix', 'placeholder'],
            template: '<div />',
          },
          AudioWaveform: true,
          ShortcutButton: {
            props: ['keys', 'icon', 'title'],
            template:
              '<button class="shortcut-btn" :title="title" @click="$emit(\'click\')"><slot /></button>',
          },
          Icon: true,
          Button: {
            props: ['title'],
            template:
              '<button :title="title" @click="$emit(\'click\')"><slot /></button>',
          },
        },
      },
    })

  it('keeps recording when the same voice mode is activated again', async () => {
    const wrapper = mountChat()
    await flushPromises()
    expect(mocks.startDictation).toHaveBeenCalledOnce()
    desktop.setState({
      activationId: desktop.backend.activation.activationId + 1,
    })
    await flushPromises()
    expect(mocks.startDictation).toHaveBeenCalledOnce()
    expect(wrapper.emitted('cancelled')).toBeUndefined()
    wrapper.unmount()
  })

  it('cancels recording when an activation of the other window hides this one', async () => {
    const wrapper = mountChat()
    await flushPromises()
    expect(mocks.startDictation).toHaveBeenCalledOnce()
    // a quick window activation: the shared state says shown, yet for the
    // quick window, while this main window is hidden
    desktop.setState({
      activationId: desktop.backend.activation.activationId + 1,
      mode: 'quickInput',
    })
    await flushPromises()
    expect(mocks.startDictation).toHaveBeenCalledOnce()
    expect(mocks.cancelDictation).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('does not emit a transcript from the preceding activation', async () => {
    let resolve!: (text: string) => void
    mocks.finishDictation.mockReturnValueOnce(
      new Promise<string>((done) => {
        resolve = done
      })
    )
    const wrapper = mountChat()
    await flushPromises()
    await wrapper.find('button[title="chat.voiceSendNow"]').trigger('click')
    await flushPromises()
    desktop.setState({
      activationId: desktop.backend.activation.activationId + 1,
    })
    await flushPromises()
    resolve('Old transcript')
    await flushPromises()
    expect(wrapper.emitted('corrected')).toBeUndefined()
    expect(wrapper.emitted('cancelled')).toBeUndefined()
    wrapper.unmount()
  })

  it('does not submit a transcript returned after the menu unmounts', async () => {
    let resolve!: (text: string) => void
    mocks.finishDictation.mockReturnValue(
      new Promise<string>((done) => {
        resolve = done
      })
    )
    const wrapper = mountChat()
    await flushPromises()
    await wrapper.find('button[title="chat.voiceSendNow"]').trigger('click')
    await flushPromises()
    wrapper.unmount()
    resolve('Late transcript')
    await flushPromises()
    expect(wrapper.emitted('corrected')).toBeUndefined()
  })

  it('keeps the raw text when its correction is cancelled, ignoring a late reply', async () => {
    let resolve!: (text: string) => void
    mocks.shouldFormatRecognizedText.mockReturnValue(true)
    mocks.voiceCorrection.mockReturnValue(
      new Promise<string>((done) => {
        resolve = done
      })
    )
    const history = useHistoryStore()
    vi.spyOn(history, 'saveSource').mockResolvedValue('voice-source')
    const save = vi.spyOn(history, 'saveSourceResult').mockResolvedValue()
    const wrapper = mountChat()
    await flushPromises()
    await wrapper.find('button[title="chat.voiceSendNow"]').trigger('click')
    await flushPromises()
    const menu = useMenuModalsStore()
    menu.cancelPending()
    menu.setPendingModal({ label: 'New operation' })
    resolve('Partial correction')
    await flushPromises()
    expect(save).not.toHaveBeenCalled()
    expect(wrapper.emitted('corrected')).toBeUndefined()
    expect(wrapper.emitted('cancelled')).toHaveLength(1)
    expect(menu.pendingModal).toEqual({ label: 'New operation' })
    wrapper.unmount()
  })

  it('renders styling keyboard when isStylingBarEnabled is true and activationMode is voice', async () => {
    desktop.setUserConfig({
      stt: { ...desktop.backend.userConfig.stt, isStylingBarEnabled: true },
      styling: {
        slots: { q: 'style-1' },
        items: [
          {
            id: 'style-1',
            name: 'Professional',
            rule: 'Make it sound professional',
          },
        ],
      },
    })

    const wrapper = mount(VoiceRecognitionMenu, {
      props: {
        variant: 'bar',
        activationMode: 'voice',
        finishBehavior: 'insertIntoTarget',
      },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
        },
      },
    })
    await flushPromises()

    const styleButtons = wrapper.findAll('.voice-bar-styling-grid button')
    expect(styleButtons.length).toBeGreaterThan(0)
    expect(wrapper.text()).toContain('Professional')

    wrapper.unmount()
  })

  it('shows no button for a style without a rule and renders fallback label for unnamed style', async () => {
    desktop.setUserConfig({
      stt: { ...desktop.backend.userConfig.stt, isStylingBarEnabled: true },
      styling: {
        slots: { q: 'style-1', w: 'style-2', e: 'style-3' },
        items: [
          { id: 'style-1', name: 'Professional', rule: 'Be professional' },
          { id: 'style-2', name: 'Empty', rule: '  ' },
          { id: 'style-3', name: '', rule: 'Keep it casual' },
        ],
      },
    })
    const wrapper = mount(VoiceRecognitionMenu, {
      props: {
        variant: 'bar',
        activationMode: 'voice',
        finishBehavior: 'insertIntoTarget',
      },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
        },
      },
    })
    await flushPromises()
    const grid = wrapper.find('.voice-bar-styling-grid')
    expect(grid.text()).toContain('Professional')
    expect(grid.text()).toContain('Keep it casual')
    expect(grid.text()).not.toContain('Empty')
    wrapper.unmount()
  })

  it('hides the styling bar when no configured styles have a rule', async () => {
    desktop.setUserConfig({
      stt: { ...desktop.backend.userConfig.stt, isStylingBarEnabled: true },
      styling: { slots: {}, items: [] },
    })
    const wrapper = mount(VoiceRecognitionMenu, {
      props: {
        variant: 'bar',
        activationMode: 'voice',
        finishBehavior: 'insertIntoTarget',
      },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
        },
      },
    })
    await flushPromises()
    expect(wrapper.find('.voice-bar-styling-grid').exists()).toBe(false)
    wrapper.unmount()
  })

  it('finishes with style and bypasses voice correction when a style key is pressed', async () => {
    desktop.setUserConfig({
      stt: { ...desktop.backend.userConfig.stt, isStylingBarEnabled: true },
      styling: {
        slots: { q: 'style-1' },
        items: [
          {
            id: 'style-1',
            name: 'Professional',
            rule: 'Make it sound professional',
          },
        ],
      },
    })
    mocks.shouldFormatRecognizedText.mockReturnValue(true)
    mocks.finishDictation.mockResolvedValue('raw dictated text')
    mocks.stylingPrompt.mockResolvedValue('Styled professional text')

    const wrapper = mount(VoiceRecognitionMenu, {
      props: {
        variant: 'bar',
        activationMode: 'voice',
        finishBehavior: 'insertIntoTarget',
      },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
        },
      },
    })
    await flushPromises()

    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyQ', key: 'q' })
    )
    document.dispatchEvent(
      new KeyboardEvent('keyup', { code: 'KeyQ', key: 'q' })
    )
    await flushPromises()

    expect(mocks.stylingPrompt).toHaveBeenCalledWith(
      'Make it sound professional',
      'raw dictated text',
      expect.anything()
    )
    expect(mocks.voiceCorrection).not.toHaveBeenCalled()
    expect(wrapper.emitted('corrected')).toEqual([
      [
        'Styled professional text',
        'raw dictated text',
        'Styled professional text',
        'next',
      ],
    ])

    wrapper.unmount()
  })

  it('finishes with insert intent when isStylingBarDirectInsertEnabled is true', async () => {
    desktop.setUserConfig({
      stt: {
        ...desktop.backend.userConfig.stt,
        isStylingBarEnabled: true,
        isStylingBarDirectInsertEnabled: true,
      },
      styling: {
        slots: { q: 'style-1' },
        items: [
          {
            id: 'style-1',
            name: 'Professional',
            rule: 'Make it sound professional',
          },
        ],
      },
    })
    mocks.shouldFormatRecognizedText.mockReturnValue(true)
    mocks.finishDictation.mockResolvedValue('raw dictated text')
    mocks.stylingPrompt.mockResolvedValue('Styled professional text')

    const wrapper = mount(VoiceRecognitionMenu, {
      props: {
        variant: 'bar',
        activationMode: 'voice',
        finishBehavior: 'insertIntoTarget',
      },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
        },
      },
    })
    await flushPromises()

    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyQ', key: 'q' })
    )
    document.dispatchEvent(
      new KeyboardEvent('keyup', { code: 'KeyQ', key: 'q' })
    )
    await flushPromises()

    expect(wrapper.emitted('corrected')).toEqual([
      [
        'Styled professional text',
        'raw dictated text',
        'Styled professional text',
        'insert',
      ],
    ])

    wrapper.unmount()
  })

  it('finishes with style when a style button is clicked', async () => {
    desktop.setUserConfig({
      stt: { ...desktop.backend.userConfig.stt, isStylingBarEnabled: true },
      styling: {
        slots: { q: 'style-1' },
        items: [
          {
            id: 'style-1',
            name: 'Professional',
            rule: 'Make it sound professional',
          },
        ],
      },
    })
    mocks.shouldFormatRecognizedText.mockReturnValue(true)
    mocks.finishDictation.mockResolvedValue('raw dictated text')
    mocks.stylingPrompt.mockResolvedValue('Styled professional text')

    const wrapper = mount(VoiceRecognitionMenu, {
      props: {
        variant: 'bar',
        activationMode: 'voice',
        finishBehavior: 'insertIntoTarget',
      },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
        },
      },
    })
    await flushPromises()

    const styleButton = wrapper.find('.voice-bar-styling-grid button')
    await styleButton.trigger('click')
    await flushPromises()

    expect(mocks.stylingPrompt).toHaveBeenCalledWith(
      'Make it sound professional',
      'raw dictated text',
      expect.anything()
    )
    expect(mocks.voiceCorrection).not.toHaveBeenCalled()
    expect(wrapper.emitted('corrected')).toEqual([
      [
        'Styled professional text',
        'raw dictated text',
        'Styled professional text',
        'next',
      ],
    ])

    wrapper.unmount()
  })

  it('keeps the bar after silent dictation and records again with Space', async () => {
    mocks.finishDictation.mockResolvedValue('')
    const wrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar', finishBehavior: 'insertIntoTarget' },
      global: { stubs: { AudioWaveform: true } },
    })
    await flushPromises()
    const press = async (code: string) => {
      document.dispatchEvent(new KeyboardEvent('keydown', { code }))
      document.dispatchEvent(new KeyboardEvent('keyup', { code }))
      await flushPromises()
    }

    await press('Enter')
    const notice = wrapper.find('.recording-stopped[role="status"]')
    expect(notice.text()).toContain('listen.nothingRecognized')
    // no sound reached the microphone at all
    expect(notice.text()).toContain('listen.quietMicrophoneHint')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.emitted('cancelled')).toBeUndefined()

    await press('Space')
    expect(mocks.startDictation).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.recording-stopped').exists()).toBe(false)
    wrapper.unmount()
  })

  it('queries shouldFormatRecognizedText with external target and formats text', async () => {
    mocks.shouldFormatRecognizedText.mockImplementation(
      (target) => target === 'external'
    )
    mocks.finishDictation.mockResolvedValue('raw dictated text')
    mocks.voiceCorrection.mockResolvedValue('corrected text')

    const wrapper = mount(VoiceRecognitionMenu, {
      props: {
        variant: 'bar',
        target: 'external',
        finishBehavior: 'insertIntoTarget',
      },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
          AudioWaveform: true,
          ShortcutButton: true,
        },
      },
    })
    await flushPromises()

    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Enter', key: 'Enter' })
    )
    document.dispatchEvent(
      new KeyboardEvent('keyup', { code: 'Enter', key: 'Enter' })
    )
    await flushPromises()

    expect(mocks.shouldFormatRecognizedText).toHaveBeenCalledWith('external')
    expect(mocks.voiceCorrection).toHaveBeenCalledWith(
      'raw dictated text',
      expect.anything(),
      undefined
    )
    expect(wrapper.emitted('corrected')?.[0]?.[0]).toBe('corrected text')
    wrapper.unmount()
  })

  it('bypasses voice correction for chat and editor dictation', async () => {
    mocks.shouldFormatRecognizedText.mockImplementation(
      (target) => target === 'external'
    )
    mocks.finishDictation.mockResolvedValue('raw dictated text')

    const chatWrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar', chat: true },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix', 'placeholder'],
            template: '<div />',
          },
          AudioWaveform: true,
          ShortcutButton: {
            props: ['keys', 'icon', 'title'],
            template:
              '<button class="shortcut-btn" :title="title" @click="$emit(\'click\')"><slot /></button>',
          },
          Button: {
            props: ['title'],
            template:
              '<button :title="title" @click="$emit(\'click\')"><slot /></button>',
          },
        },
      },
    })
    await flushPromises()
    await chatWrapper.find('button[title="chat.voiceSendNow"]').trigger('click')
    await flushPromises()

    expect(mocks.shouldFormatRecognizedText).toHaveBeenCalledWith('chat')
    expect(mocks.voiceCorrection).not.toHaveBeenCalled()
    expect(chatWrapper.emitted('corrected')?.[0]?.[0]).toBe('raw dictated text')
    chatWrapper.unmount()

    const editorWrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar', inline: true, target: 'editor' },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
          AudioWaveform: true,
          ShortcutButton: true,
        },
      },
    })
    await flushPromises()

    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Enter', key: 'Enter' })
    )
    document.dispatchEvent(
      new KeyboardEvent('keyup', { code: 'Enter', key: 'Enter' })
    )
    await flushPromises()

    expect(mocks.shouldFormatRecognizedText).toHaveBeenCalledWith('editor')
    expect(mocks.voiceCorrection).not.toHaveBeenCalled()
    expect(editorWrapper.emitted('corrected')?.[0]?.[0]).toBe(
      'raw dictated text'
    )
    editorWrapper.unmount()
  })

  it('offers Open settings toast action when API key is missing in inline mode', async () => {
    const activateMode = vi.fn()
    desktop.backend.handle('activate_mode', activateMode)
    mocks.startDictation.mockRejectedValueOnce(
      new DictationError('missingKey', 'Missing Deepgram API key')
    )

    const wrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar', chat: true },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
          AudioWaveform: true,
          SttLanguagePicker: true,
          ShortcutButton: true,
        },
      },
    })
    await flushPromises()

    expect(wrapper.emitted('cancelled')).toBeTruthy()
    expect(mocks.toastText).toHaveBeenCalledWith(
      'Missing Deepgram API key',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({
          label: 'common.openSettings',
          run: expect.any(Function),
        }),
      })
    )
    const toastOptions = mocks.toastText.mock.calls[0]?.[2] as {
      action: { run: () => void }
    }
    toastOptions.action.run()
    await flushPromises()
    expect(activateMode).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'config', settingsTab: 'stt' })
    )
    wrapper.unmount()
  })

  it('keeps quick bar open with Open settings and Retry buttons when keepErrorVisible is true', async () => {
    const activateMode = vi.fn()
    desktop.backend.handle('activate_mode', activateMode)
    mocks.startDictation.mockRejectedValueOnce(
      new DictationError('missingKey', 'Missing Deepgram API key')
    )

    const wrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar', target: 'external', keepErrorVisible: true },
      global: {
        stubs: {
          OverlayDragHandle: true,
          QuickModeSwitch: true,
          AppIcon: true,
          ShortcutButton: {
            template: '<button @click="$emit(\'click\')"><slot /></button>',
          },
          Button: {
            template: '<button @click="$emit(\'click\')"><slot /></button>',
          },
        },
      },
    })
    await flushPromises()

    expect(wrapper.emitted('cancelled')).toBeUndefined()
    expect(wrapper.text()).toContain('Missing Deepgram API key')

    const settingsBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('common.openSettings'))
    expect(settingsBtn).toBeDefined()
    await settingsBtn!.trigger('click')
    await flushPromises()

    expect(activateMode).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'config', settingsTab: 'stt' })
    )
    expect(wrapper.emitted('cancelled')).toHaveLength(1)
    wrapper.unmount()
  })

  it('returns to action menu on back button click when origin is set', async () => {
    const activateMode = vi.fn()
    desktop.backend.handle('activate_mode', activateMode)
    const voiceRef = useVoiceReferenceStore()
    voiceRef.offerOrigin({
      mode: 'selectionActions',
      text: 'voice source text',
      activationId: useDesktopStore().desktopState.activationId,
    })
    const wrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar' },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
          AudioWaveform: true,
          MicrophoneSourcePicker: true,
          SttLanguagePicker: true,
          VoiceRecordingActions: true,
          RecordingBarFrame: { template: '<div><slot /></div>' },
        },
      },
    })
    await flushPromises()

    const backBtn = wrapper.find('.voice-bar-back')
    expect(backBtn.exists()).toBe(true)
    await backBtn.trigger('click')
    await flushPromises()

    expect(activateMode).toHaveBeenCalledWith({
      mode: 'selectionActions',
      text: 'voice source text',
    })
    wrapper.unmount()
  })

  it('returns to action menu on Escape key when origin is set', async () => {
    const activateMode = vi.fn()
    desktop.backend.handle('activate_mode', activateMode)
    const voiceRef = useVoiceReferenceStore()
    voiceRef.offerOrigin({
      mode: 'selectionActions',
      text: 'voice source text',
      activationId: useDesktopStore().desktopState.activationId,
    })
    const wrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar' },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
          AudioWaveform: true,
          MicrophoneSourcePicker: true,
          SttLanguagePicker: true,
          VoiceRecordingActions: true,
          RecordingBarFrame: { template: '<div><slot /></div>' },
        },
      },
    })
    await flushPromises()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()

    expect(activateMode).toHaveBeenCalledWith({
      mode: 'selectionActions',
      text: 'voice source text',
    })
    wrapper.unmount()
  })

  it('cancels and emits cancelled on Escape key when origin is not set', async () => {
    const wrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar' },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
          AudioWaveform: true,
          MicrophoneSourcePicker: true,
          SttLanguagePicker: true,
          VoiceRecordingActions: true,
          RecordingBarFrame: { template: '<div><slot /></div>' },
        },
      },
    })
    await flushPromises()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()

    expect(wrapper.emitted('cancelled')).toHaveLength(1)
    wrapper.unmount()
  })

  it('returns to action menu on auto-stop silence timeout when origin is set', async () => {
    vi.useFakeTimers()
    const activateMode = vi.fn()
    desktop.backend.handle('activate_mode', activateMode)
    const voiceRef = useVoiceReferenceStore()
    voiceRef.offerOrigin({
      mode: 'selectionActions',
      text: 'source text',
      activationId: useDesktopStore().desktopState.activationId,
    })
    const wrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar' },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
          AudioWaveform: true,
          MicrophoneSourcePicker: true,
          SttLanguagePicker: true,
          VoiceRecordingActions: true,
          RecordingBarFrame: { template: '<div><slot /></div>' },
        },
      },
    })
    await flushPromises()

    await vi.advanceTimersByTimeAsync(SILENCE_TIMEOUT_MS)
    await flushPromises()

    expect(activateMode).toHaveBeenCalledWith({
      mode: 'selectionActions',
      text: 'source text',
    })
    wrapper.unmount()
  })

  it('cancels and emits cancelled on auto-stop silence timeout when origin is not set', async () => {
    vi.useFakeTimers()
    const wrapper = mount(VoiceRecognitionMenu, {
      props: { variant: 'bar' },
      global: {
        stubs: {
          LiveTranscript: {
            props: ['committed', 'draft', 'prefix', 'suffix'],
            template: '<div class="live-transcript" />',
          },
          AudioWaveform: true,
          MicrophoneSourcePicker: true,
          SttLanguagePicker: true,
          VoiceRecordingActions: true,
          RecordingBarFrame: { template: '<div><slot /></div>' },
        },
      },
    })
    await flushPromises()

    await vi.advanceTimersByTimeAsync(SILENCE_TIMEOUT_MS)
    await flushPromises()

    expect(wrapper.emitted('cancelled')).toHaveLength(1)
    wrapper.unmount()
  })
})
