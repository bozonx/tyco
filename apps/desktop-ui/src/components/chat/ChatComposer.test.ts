import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

import {
  installFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import ChatComposer from './ChatComposer.vue'

const mocks = vi.hoisted(() => ({
  insertText: vi.fn(),
  requestFocus: vi.fn(),
  addImage: vi.fn(),
  chatState: {
    importingImages: false,
    imageModelRequired: false,
    omitHistoryImages: false,
    pendingImages: [] as any[],
    messages: [] as any[],
    trimmedTurnCount: 0,
    currentChatParams: { attachments: [] } as any,
    isGenerating: false,
    activeModelId: 'm1',
    selectedModel: null as {
      id: string
      name: string
      canUseTools?: boolean
    } | null,
    modelOptions: [] as Array<{
      id: string
      name: string
      providerLabel: string
      canUseImages: boolean
      canUseTools: boolean
    }>,
    selectModel: vi.fn(),
    stopGeneration: vi.fn(),
    addImage: vi.fn(),
  },
  inputState: { value: '', insertText: vi.fn(), requestFocus: vi.fn() },
}))

vi.mock('../../stores/chat', () => ({
  useChatStore: () => reactive(mocks.chatState),
}))

vi.mock('../../stores/chat-input', () => ({
  useChatInputStore: () => reactive(mocks.inputState),
}))

vi.mock('../../composables/use-chat-voice-input', () => ({
  useChatVoiceInput: () => ({ openChatVoiceInput: vi.fn() }),
}))

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

describe('ChatComposer.vue', () => {
  let desktop: TestDesktop

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.inputState.insertText = mocks.insertText
    mocks.inputState.requestFocus = mocks.requestFocus
    mocks.chatState.addImage = mocks.addImage
    mocks.chatState.pendingImages = []
    mocks.chatState.isGenerating = false
    mocks.chatState.importingImages = false
    mocks.chatState.selectedModel = null
    mocks.chatState.modelOptions = []
    desktop = installFakeDesktop({}, 'chat')
  })

  afterEach(() => {
    desktop.dispose()
  })

  it('renders prompt presets button and toggles ChatPromptsKeypad', async () => {
    const wrapper = mount(ChatComposer, {
      props: { canSend: true, draggingFiles: false },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          ChatContextList: true,
          ChatInput: true,
          DropdownMenu: true,
          ChatPromptsKeypad: {
            name: 'ChatPromptsKeypad',
            props: ['isOpen', 'anchor'],
            emits: ['close', 'select'],
            template:
              '<div class="keypad-stub" v-if="isOpen"><button class="select-btn" @click="$emit(\'select\', \'My preset prompt\')">Select</button></div>',
          },
        },
      },
    })

    const buttons = wrapper.findAllComponents({ name: 'IconButton' })
    const promptButton = buttons.find(
      (btn) => btn.props('icon') === 'mdi:lightning-bolt-outline'
    )
    expect(promptButton).toBeDefined()
    expect(promptButton!.props('label')).toBe('chat.promptPresets')

    // Keypad initially closed
    expect(wrapper.find('.keypad-stub').exists()).toBe(false)

    // Click prompt presets button to open
    await promptButton!.trigger('click')
    expect(wrapper.find('.keypad-stub').exists()).toBe(true)

    // Select a preset prompt
    await wrapper.find('.select-btn').trigger('click')

    // Expect inserted into chat input store, and keypad closed
    expect(mocks.insertText).toHaveBeenCalledWith('My preset prompt')
    expect(wrapper.find('.keypad-stub').exists()).toBe(false)
  })

  it('renders screenshot button and captures screenshot into chat context', async () => {
    const fakeImage = {
      id: 'screenshot-1',
      mediaType: 'image/webp' as const,
      width: 100,
      height: 100,
      size: 500,
    }
    desktop.backend.handle('capture_chat_screenshot', () => fakeImage)

    const wrapper = mount(ChatComposer, {
      props: { canSend: true, draggingFiles: false },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          ChatContextList: true,
          ChatInput: true,
          DropdownMenu: true,
          ChatPromptsKeypad: true,
        },
      },
    })

    const buttons = wrapper.findAllComponents({ name: 'IconButton' })
    const screenshotButton = buttons.find(
      (btn) => btn.props('icon') === 'mdi:camera-outline'
    )
    expect(screenshotButton).toBeDefined()
    expect(screenshotButton!.props('label')).toContain('chat.takeScreenshot')
    expect(screenshotButton!.props('disabled')).toBe(false)

    await screenshotButton!.trigger('click')
    await flushPromises()

    expect(desktop.backend.callsOf('capture_chat_screenshot')).toHaveLength(1)
    expect(mocks.addImage).toHaveBeenCalledWith(fakeImage)
    expect(mocks.requestFocus).toHaveBeenCalled()
  })

  it('requests focus even when screenshot capture is cancelled', async () => {
    desktop.backend.handle('capture_chat_screenshot', () => null)

    const wrapper = mount(ChatComposer, {
      props: { canSend: true, draggingFiles: false },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          ChatContextList: true,
          ChatInput: true,
          DropdownMenu: true,
          ChatPromptsKeypad: true,
        },
      },
    })

    const buttons = wrapper.findAllComponents({ name: 'IconButton' })
    const screenshotButton = buttons.find(
      (btn) => btn.props('icon') === 'mdi:camera-outline'
    )
    await screenshotButton!.trigger('click')
    await flushPromises()

    expect(desktop.backend.callsOf('capture_chat_screenshot')).toHaveLength(1)
    expect(mocks.addImage).not.toHaveBeenCalled()
    expect(mocks.requestFocus).toHaveBeenCalled()
  })

  it('triggers screenshot capture on Ctrl+Shift+S keydown', async () => {
    const fakeImage = {
      id: 'screenshot-key',
      mediaType: 'image/webp' as const,
      width: 100,
      height: 100,
      size: 500,
    }
    desktop.backend.handle('capture_chat_screenshot', () => fakeImage)

    const wrapper = mount(ChatComposer, {
      props: { canSend: true, draggingFiles: false },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          ChatContextList: true,
          ChatInput: true,
          DropdownMenu: true,
          ChatPromptsKeypad: true,
        },
      },
    })

    await wrapper.trigger('keydown', {
      code: 'KeyS',
      ctrlKey: true,
      shiftKey: true,
    })
    await flushPromises()

    expect(desktop.backend.callsOf('capture_chat_screenshot')).toHaveLength(1)
    expect(mocks.addImage).toHaveBeenCalledWith(fakeImage)
    expect(mocks.requestFocus).toHaveBeenCalled()
  })

  it('disables screenshot button and updates label when image limit is reached', async () => {
    mocks.chatState.pendingImages = [
      { id: '1' },
      { id: '2' },
      { id: '3' },
      { id: '4' },
    ]

    const wrapper = mount(ChatComposer, {
      props: { canSend: true, draggingFiles: false },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          ChatContextList: true,
          ChatInput: true,
          DropdownMenu: true,
          ChatPromptsKeypad: true,
        },
      },
    })

    const buttons = wrapper.findAllComponents({ name: 'IconButton' })
    const screenshotButton = buttons.find(
      (btn) => btn.props('icon') === 'mdi:camera-outline'
    )
    expect(screenshotButton!.props('disabled')).toBe(true)
    expect(screenshotButton!.props('label')).toBe('chat.imageLimit')

    await wrapper.trigger('keydown', {
      code: 'KeyS',
      ctrlKey: true,
      shiftKey: true,
    })
    await flushPromises()

    expect(desktop.backend.callsOf('capture_chat_screenshot')).toHaveLength(0)
  })

  it('builds model picker items with selection state, info details and no configure entry', () => {
    mocks.chatState.selectedModel = {
      id: 'm1',
      name: 'DeepSeek Chat',
      canUseTools: true,
    }
    mocks.chatState.modelOptions = [
      {
        id: 'm1',
        name: 'DeepSeek Chat',
        providerLabel: 'Billing',
        canUseImages: false,
        canUseTools: true,
      },
      {
        id: 'm2',
        name: 'Gemini 2.5 Flash',
        providerLabel: 'Billing',
        canUseImages: true,
        canUseTools: true,
      },
      {
        id: 'm3',
        name: 'Qwen 2.5 7B',
        providerLabel: 'Ollama',
        canUseImages: false,
        canUseTools: false,
      },
    ]

    const wrapper = mount(ChatComposer, {
      props: { canSend: true, draggingFiles: false },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          ChatContextList: true,
          ChatInput: true,
          ChatPromptsKeypad: true,
          DropdownMenu: {
            name: 'DropdownMenu',
            props: ['items', 'label'],
            template: '<div class="dropdown-stub" />',
          },
        },
      },
    })

    const items = wrapper
      .getComponent({ name: 'DropdownMenu' })
      .props('items') as Array<{
      label: string
      icon?: string
      info?: string
      selected?: boolean
    }>

    expect(items).toHaveLength(3)
    expect(items[0]).toMatchObject({
      label: 'DeepSeek Chat',
      info: 'Billing',
      selected: true,
    })
    expect(items[0].icon).toBeUndefined()
    expect(items[1]).toMatchObject({
      label: 'Gemini 2.5 Flash',
      info: 'Billing\nsettings.vision',
      selected: false,
    })
    expect(items[2]).toMatchObject({
      label: 'Qwen 2.5 7B',
      info: 'Ollama\nchat.noToolCalling',
      selected: false,
    })
  })

  it('hides unselected deprecated models and labels the selected deprecated model', () => {
    mocks.chatState.selectedModel = {
      id: 'm-dep-selected',
      name: 'Old Model',
      canUseTools: true,
      isDeprecated: true,
    } as typeof mocks.chatState.selectedModel
    mocks.chatState.modelOptions = [
      {
        id: 'm-active',
        name: 'New Model',
        providerLabel: 'Billing',
        canUseImages: false,
        canUseTools: true,
      },
      {
        id: 'm-dep-selected',
        name: 'Old Model',
        providerLabel: 'Billing',
        canUseImages: false,
        canUseTools: true,
        isDeprecated: true,
      } as (typeof mocks.chatState.modelOptions)[number],
      {
        id: 'm-dep-unused',
        name: 'Unused Old Model',
        providerLabel: 'Billing',
        canUseImages: false,
        canUseTools: true,
        isDeprecated: true,
      } as (typeof mocks.chatState.modelOptions)[number],
    ]

    const wrapper = mount(ChatComposer, {
      props: { canSend: true, draggingFiles: false },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          ChatContextList: true,
          ChatInput: true,
          ChatPromptsKeypad: true,
          DropdownMenu: {
            name: 'DropdownMenu',
            props: ['items', 'label'],
            template: '<div class="dropdown-stub" />',
          },
        },
      },
    })

    const dropdown = wrapper.getComponent({ name: 'DropdownMenu' })
    expect(dropdown.props('label')).toBe('Old Model · settings.modelDeprecated')
    const items = dropdown.props('items') as Array<{
      label: string
      info?: string
      selected?: boolean
    }>
    expect(items.map((item) => item.label)).toEqual(['New Model', 'Old Model'])
    expect(items[1].info).toContain('settings.modelDeprecated')
  })
})
