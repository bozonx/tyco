import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_USER_CONFIG,
  DESKTOP_EVENTS,
  type DesktopEventPayloads,
  type UserConfig,
} from '@tyco/shared'

import {
  createAppWindowController,
  type AppWindowControllerDependencies,
} from './app-window-controller'
import { createSettingsShutdown } from '../settings/settings-shutdown'
import { createSettingsSession } from '../settings/settings-session'
import { createMainWindowReset } from './main-window-reset'
import { useChatStore } from '../../stores/chat'
import { useChatInputStore } from '../../stores/chat-input'
import { useDesktopStore } from '../../stores/desktop'
import { useEditorInputStore } from '../../stores/editor-input'
import { useEditorNavigation } from '../../composables/use-editor-navigation'
import { appNavigation } from '../../navigation'
import { chatAnswer } from '../chat/testing'

vi.mock('../../stores/secrets', () => ({
  useSecretsStore: () => ({ secrets: {} }),
}))
vi.mock('../../stores/llm', () => ({
  useLlmStore: () => ({
    actions: {
      sendChatMessage: async () => chatAnswer('Answer'),
      generateChatTitle: async () => '',
    },
  }),
}))
vi.mock(import('../chat/chat-image-storage'), async (importOriginal) => {
  const original = await importOriginal()
  return {
    ...original,
    createChatImageStorage: (deps) => ({
      ...original.createChatImageStorage(deps),
      syncChatImages: async () => {},
    }),
  }
})

afterEach(() => vi.restoreAllMocks())

function fixture(overrides: Partial<AppWindowControllerDependencies> = {}) {
  const handlers = new Map<string, (payload: never) => void | Promise<void>>()
  const cleanups: ReturnType<typeof vi.fn>[] = []
  const deps: AppWindowControllerDependencies = {
    isQuickWindow: false,
    listen: vi.fn(async (event, handler) => {
      handlers.set(event, handler as (payload: never) => void | Promise<void>)
      const cleanup = vi.fn()
      cleanups.push(cleanup)
      return cleanup
    }),
    reportError: vi.fn(),
    startBootstrap: vi.fn(async () => {}),
    stopBootstrap: vi.fn(),
    startMetrics: vi.fn(async () => {}),
    stopMetrics: vi.fn(),
    disposePlugins: vi.fn(async () => {}),
    refreshPlugins: vi.fn(async () => {}),
    notifySettingsConflict: vi.fn(),
    shutdown: {
      request: vi.fn(async () => {}),
      cancel: vi.fn(),
      dispose: vi.fn(),
    },
    runSelection: vi.fn(async () => {}),
    cancelSelection: vi.fn(),
    rejectCommandRun: vi.fn(),
    cancelCommand: vi.fn(),
    endVisibleWork: vi.fn(async () => {}),
    closeModals: vi.fn(),
    goToChat: vi.fn(async () => {}),
    startChat: vi.fn(async () => {}),
    openLastChat: vi.fn(async () => {}),
    openCurrentChat: vi.fn(async () => {}),
    openChat: vi.fn(async () => {}),
    afterRender: vi.fn(async () => {}),
    setChatInput: vi.fn(),
    sendChatInput: vi.fn(async () => {}),
    focusChatInput: vi.fn(),
    applyEditorTransfer: vi.fn(),
    goToEditor: vi.fn(async () => {}),
    resetMainWindow: vi.fn(async () => {}),
    ...overrides,
  }
  const controller = createAppWindowController(deps)
  const deliver = async <K extends keyof DesktopEventPayloads>(
    event: K,
    payload: DesktopEventPayloads[K]
  ) => {
    await handlers.get(event)?.(payload as never)
  }
  return { deps, controller, handlers, cleanups, deliver }
}

describe('application window events', () => {
  it('opens and sends a trimmed question with its attachment after rendering', async () => {
    const f = fixture()
    await f.controller.start()
    await f.deliver(DESKTOP_EVENTS.OPEN_MAIN_CHAT, {
      attachment: { text: ' Context ', source: 'selection' },
      question: ' Question ',
      autoSend: true,
    })
    expect(f.deps.startChat).toHaveBeenCalledWith({
      attachments: [{ text: 'Context', source: 'selection' }],
    })
    expect(f.deps.setChatInput).toHaveBeenCalledWith('Question')
    expect(f.deps.afterRender).toHaveBeenCalledOnce()
    expect(f.deps.sendChatInput).toHaveBeenCalledOnce()
    expect(f.deps.focusChatInput).not.toHaveBeenCalled()
    f.controller.stop()
  })

  it('opens and routes chat to profile when profileId is present', async () => {
    const profileChatInstance = {
      startChat: vi.fn(async () => {}),
      openLastChat: vi.fn(async () => {}),
      openChat: vi.fn(async () => {}),
      setChatInput: vi.fn(),
      sendChatInput: vi.fn(async () => {}),
      focusChatInput: vi.fn(),
    }
    const goToProfileChat = vi.fn(async () => {})
    const profileChat = vi.fn(() => profileChatInstance)
    const f = fixture({ goToProfileChat, profileChat })
    await f.controller.start()
    await f.deliver(DESKTOP_EVENTS.OPEN_MAIN_CHAT, {
      profileId: 'assistant',
      attachment: { text: 'Profile text', source: 'selection' },
      question: 'Question for assistant',
      autoSend: true,
    })
    expect(goToProfileChat).toHaveBeenCalledWith('assistant')
    expect(f.deps.goToChat).not.toHaveBeenCalled()
    expect(profileChatInstance.startChat).toHaveBeenCalledWith({
      attachments: [{ text: 'Profile text', source: 'selection' }],
    })
    expect(profileChatInstance.setChatInput).toHaveBeenCalledWith(
      'Question for assistant'
    )
    expect(profileChatInstance.sendChatInput).toHaveBeenCalledOnce()
    f.controller.stop()
  })

  it('adds text and screenshots to the open profile chat', async () => {
    const profileChat = {
      startChat: vi.fn(async () => {}),
      openLastChat: vi.fn(async () => {}),
      openCurrentChat: vi.fn(async () => {}),
      openChat: vi.fn(async () => {}),
      setChatInput: vi.fn(),
      sendChatInput: vi.fn(async () => {}),
      focusChatInput: vi.fn(),
      addImage: vi.fn(),
    }
    const f = fixture({
      currentChatProfileId: () => 'assistant',
      goToProfileChat: vi.fn(async () => {}),
      profileChat: vi.fn(() => profileChat),
    })
    const attachment = { text: 'Context', source: 'selection' as const }
    const screenshot = {
      id: 'capture',
      mediaType: 'image/webp' as const,
      width: 100,
      height: 100,
      size: 100,
    }
    await f.controller.start()
    await f.deliver(DESKTOP_EVENTS.OPEN_MAIN_CHAT, {
      attachment,
      newChat: false,
      autoSend: false,
    })
    await f.deliver(DESKTOP_EVENTS.OPEN_MAIN_CHAT, {
      screenshot,
      newChat: false,
      autoSend: false,
    })
    expect(f.deps.goToProfileChat).toHaveBeenCalledWith('assistant')
    expect(f.deps.goToChat).not.toHaveBeenCalled()
    expect(profileChat.openCurrentChat).toHaveBeenNthCalledWith(1, attachment)
    expect(profileChat.openCurrentChat).toHaveBeenNthCalledWith(2, undefined)
    expect(profileChat.addImage).toHaveBeenCalledWith(screenshot)
    expect(profileChat.sendChatInput).not.toHaveBeenCalled()
    f.controller.stop()
  })

  it('starts a transferred chat and leaves its question unsent', async () => {
    const f = fixture()
    await f.controller.start()
    const messages = [{ role: 'user' as const, content: 'What is this?' }]
    await f.deliver(DESKTOP_EVENTS.OPEN_TRANSFERRED_CHAT, {
      chat: { id: 'c1', title: 'Shot', lastMessageAt: 1, messages },
      question: ' And this? ',
      profileId: null,
    })
    expect(f.deps.goToChat).toHaveBeenCalledOnce()
    // the conversation keeps its id: its stored copy is the same chat
    expect(f.deps.startChat).toHaveBeenCalledWith({
      id: 'c1',
      title: 'Shot',
      messages,
    })
    expect(f.deps.setChatInput).toHaveBeenCalledWith('And this?')
    expect(f.deps.sendChatInput).not.toHaveBeenCalled()
    expect(f.deps.focusChatInput).toHaveBeenCalledOnce()
    f.controller.stop()
  })

  it('starts a transferred chat in its profile chat', async () => {
    const profileChatInstance = {
      startChat: vi.fn(async () => {}),
      openLastChat: vi.fn(async () => {}),
      openChat: vi.fn(async () => {}),
      setChatInput: vi.fn(),
      sendChatInput: vi.fn(async () => {}),
      focusChatInput: vi.fn(),
    }
    const goToProfileChat = vi.fn(async () => {})
    const f = fixture({
      goToProfileChat,
      profileChat: vi.fn(() => profileChatInstance),
    })
    await f.controller.start()
    const messages = [{ role: 'user' as const, content: 'What is this?' }]
    await f.deliver(DESKTOP_EVENTS.OPEN_TRANSFERRED_CHAT, {
      chat: { id: 'c1', title: 'Shot', lastMessageAt: 1, messages },
      question: null,
      profileId: 'assistant',
    })
    expect(goToProfileChat).toHaveBeenCalledWith('assistant')
    expect(f.deps.startChat).not.toHaveBeenCalled()
    expect(profileChatInstance.startChat).toHaveBeenCalledWith({
      id: 'c1',
      title: 'Shot',
      messages,
    })
    expect(profileChatInstance.focusChatInput).toHaveBeenCalledOnce()
    f.controller.stop()
  })

  it('opens an existing chat by chatId when present', async () => {
    const f = fixture()
    await f.controller.start()
    await f.deliver(DESKTOP_EVENTS.OPEN_MAIN_CHAT, {
      chatId: 'existing-chat-99',
      autoSend: false,
    })
    expect(f.deps.openChat).toHaveBeenCalledWith('existing-chat-99')
    expect(f.deps.startChat).not.toHaveBeenCalled()
    expect(f.deps.openLastChat).not.toHaveBeenCalled()
    f.controller.stop()
  })

  it('opens the last chat for an empty payload and focuses an unsent question', async () => {
    const f = fixture()
    await f.controller.start()
    await f.deliver(DESKTOP_EVENTS.OPEN_MAIN_CHAT, {
      question: '  ',
      autoSend: false,
    })
    expect(f.deps.openLastChat).toHaveBeenCalledOnce()
    expect(f.deps.setChatInput).not.toHaveBeenCalled()
    await f.deliver(DESKTOP_EVENTS.OPEN_MAIN_CHAT, {
      question: 'Draft',
      autoSend: false,
    })
    expect(f.deps.startChat).toHaveBeenCalledWith({})
    expect(f.deps.focusChatInput).toHaveBeenCalledOnce()
    expect(f.deps.sendChatInput).not.toHaveBeenCalled()

    await f.deliver(DESKTOP_EVENTS.OPEN_MAIN_CHAT, {
      attachment: { text: 'Snippet' },
      newChat: true,
      autoSend: false,
    })
    expect(f.deps.startChat).toHaveBeenCalledWith({
      attachments: [{ text: 'Snippet' }],
    })

    await f.deliver(DESKTOP_EVENTS.OPEN_MAIN_CHAT, {
      attachment: { text: 'Current snippet' },
      newChat: false,
      autoSend: false,
    })
    expect(f.deps.openCurrentChat).toHaveBeenCalledWith({
      text: 'Current snippet',
    })
    f.controller.stop()
  })

  it('assigns background operations exclusively to the quick window', async () => {
    const main = fixture()
    const quick = fixture({ isQuickWindow: true })
    await Promise.all([main.controller.start(), quick.controller.start()])
    expect(main.handlers.has(DESKTOP_EVENTS.COMMAND_RUN_REJECTED)).toBe(false)
    expect(main.handlers.has(DESKTOP_EVENTS.SELECTION_RUN)).toBe(false)
    expect(quick.handlers.has(DESKTOP_EVENTS.OPEN_MAIN_CHAT)).toBe(false)
    expect(quick.handlers.has(DESKTOP_EVENTS.OPEN_MAIN_EDITOR)).toBe(false)
    await quick.deliver(DESKTOP_EVENTS.EXTERNAL_JOB_CANCEL, 'job')
    expect(quick.deps.cancelCommand).toHaveBeenCalledWith('job')
    const rejected = { commandName: 'Fan', runningCommandName: 'Lamp' }
    await quick.deliver(DESKTOP_EVENTS.COMMAND_RUN_REJECTED, rejected)
    expect(quick.deps.rejectCommandRun).toHaveBeenCalledWith(rejected)
    // both windows end what they show before an external request
    await main.deliver(DESKTOP_EVENTS.END_VISIBLE_WORK, 4)
    await quick.deliver(DESKTOP_EVENTS.END_VISIBLE_WORK, 5)
    expect(main.deps.endVisibleWork).toHaveBeenCalledWith(4)
    expect(quick.deps.endVisibleWork).toHaveBeenCalledWith(5)
    await quick.deliver(DESKTOP_EVENTS.SELECTION_CANCEL, { runId: 3 })
    expect(quick.deps.cancelSelection).toHaveBeenCalledWith(3)
    expect(main.deps.startMetrics).not.toHaveBeenCalled()
    expect(quick.deps.startMetrics).toHaveBeenCalledOnce()
    main.controller.stop()
    quick.controller.stop()
  })

  it('discards an earlier open request when another request arrives', async () => {
    let finish!: () => void
    const goToChat = vi.fn(async () => {})
    goToChat.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        })
    )
    const f = fixture({ goToChat })
    await f.controller.start()
    const earlier = f.deliver(DESKTOP_EVENTS.OPEN_MAIN_CHAT, {
      question: 'Earlier',
      autoSend: true,
    })
    await f.deliver(DESKTOP_EVENTS.OPEN_MAIN_CHAT, {
      question: 'Current',
      autoSend: false,
    })
    finish()
    await earlier
    expect(f.deps.setChatInput).toHaveBeenCalledOnce()
    expect(f.deps.setChatInput).toHaveBeenCalledWith('Current')
    expect(f.deps.sendChatInput).not.toHaveBeenCalled()
    f.controller.stop()
  })

  it('invalidates pending chat opens when the main window closes', async () => {
    let finish!: () => void
    const f = fixture({
      afterRender: () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    })
    await f.controller.start()
    const open = f.deliver(DESKTOP_EVENTS.OPEN_MAIN_CHAT, {
      question: 'Question',
      autoSend: true,
    })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    await f.deliver(DESKTOP_EVENTS.MAIN_WINDOW_CLOSED, null)
    finish()
    await open
    expect(f.deps.resetMainWindow).toHaveBeenCalledOnce()
    expect(f.deps.sendChatInput).not.toHaveBeenCalled()
    f.controller.stop()
  })

  it('releases subscriptions and prevents work after stopping', async () => {
    let finish!: () => void
    const f = fixture({
      isQuickWindow: true,
      startBootstrap: () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    })
    const start = f.controller.start()
    expect(f.controller.start()).toBe(start)
    f.controller.stop()
    finish()
    await start
    expect(f.cleanups.every((cleanup) => cleanup.mock.calls.length === 1)).toBe(
      true
    )
    await f.deliver(DESKTOP_EVENTS.QUIT_REQUESTED, 1)
    expect(f.deps.shutdown.request).not.toHaveBeenCalled()
    f.controller.stop()
    expect(f.deps.disposePlugins).toHaveBeenCalledOnce()
  })
})

describe('application workflow integration', () => {
  it('passes a desktop question through the real chat store and input model', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    vi.spyOn(appNavigation, 'push').mockResolvedValue()
    // chats need tool calling: the default local model has it off
    const desktopStore = useDesktopStore()
    const { userConfig } = desktopStore.desktopState
    desktopStore.applyViewState({
      ...desktopStore.desktopState,
      userConfig: {
        ...userConfig,
        llm: {
          ...userConfig.llm,
          models: userConfig.llm.models.map((model) => ({
            ...model,
            canUseTools: true,
          })),
        },
      },
    })
    const chat = useChatStore()
    const input = useChatInputStore()
    const f = fixture({
      startChat: chat.startChat,
      openLastChat: chat.openLastOrNewChat,
      setChatInput: input.setValue,
      sendChatInput: chat.sendInput,
      focusChatInput: input.requestFocus,
      afterRender: nextTick,
    })
    try {
      await f.controller.start()
      await f.deliver(DESKTOP_EVENTS.OPEN_MAIN_CHAT, {
        attachment: { text: 'Context', source: 'selection' },
        question: 'Question',
        autoSend: true,
      })
      await vi.waitFor(() => expect(chat.isGenerating).toBe(false))
      expect(input.value).toBe('')
      expect(chat.messages[0]).toMatchObject({
        content: 'Question',
        attachments: [{ text: 'Context', source: 'selection' }],
      })
      expect(chat.messages[1]?.content).toBe('Answer')
    } finally {
      f.controller.stop()
      disposePinia(pinia)
    }
  })

  it('appends successive captures to the current chat without sending its draft', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    vi.spyOn(appNavigation, 'push').mockResolvedValue()
    const chat = useChatStore()
    const input = useChatInputStore()
    const sendChatInput = vi.fn(async () => {})
    const f = fixture({
      startChat: chat.startChat,
      openCurrentChat: chat.openCurrentChat,
      addImage: chat.addImage,
      setChatInput: input.setValue,
      sendChatInput,
      focusChatInput: input.requestFocus,
      afterRender: nextTick,
    })
    const first = {
      id: 'first',
      mediaType: 'image/webp' as const,
      width: 100,
      height: 100,
      size: 100,
    }
    const second = { ...first, id: 'second' }

    try {
      await chat.startChat({ id: 'current-chat' })
      input.setValue('Draft question')
      await f.controller.start()
      for (const screenshot of [first, second]) {
        await f.deliver(DESKTOP_EVENTS.OPEN_MAIN_CHAT, {
          screenshot,
          newChat: false,
          autoSend: false,
        })
      }
      expect(chat.currentChatParams.id).toBe('current-chat')
      expect(chat.pendingImages).toEqual([first, second])
      expect(input.value).toBe('Draft question')
      expect(sendChatInput).not.toHaveBeenCalled()
    } finally {
      f.controller.stop()
      disposePinia(pinia)
    }
  })

  it('applies transferred text to the real editor selection and resets only navigation on close', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const goToEditor = vi.spyOn(appNavigation, 'goToEditor').mockResolvedValue()
    const editor = useEditorInputStore()
    editor.setValue('before old after')
    editor.setSelection('old', 7, 10)
    const navigation = useEditorNavigation()
    const closeModals = vi.fn()
    const openStartPage = vi.fn(async () => {})
    const reset = createMainWindowReset({
      closeAllModals: closeModals,
      openStartPage,
    })
    const f = fixture({
      applyEditorTransfer: navigation.applyEditorTransfer,
      goToEditor: appNavigation.goToEditor,
      resetMainWindow: reset.reset,
    })
    try {
      await f.controller.start()
      await f.deliver(DESKTOP_EVENTS.OPEN_MAIN_EDITOR, {
        text: 'new',
        sourceText: 'old',
      })
      expect(editor.value).toBe('before new after')
      expect(goToEditor).toHaveBeenCalledOnce()
      await f.deliver(DESKTOP_EVENTS.MAIN_WINDOW_CLOSED, null)
      expect(closeModals).toHaveBeenCalledOnce()
      expect(openStartPage).toHaveBeenCalledOnce()
      expect(editor.value).toBe('before new after')
    } finally {
      f.controller.stop()
      disposePinia(pinia)
    }
  })

  it.each([true, false])(
    'acknowledges shutdown only after the real draft save (success: %s)',
    async (success) => {
      let finish!: (
        result: Awaited<
          ReturnType<Parameters<typeof createSettingsSession>[0]['save']>
        >
      ) => void
      let canSave = true
      const initialConfig = structuredClone(DEFAULT_USER_CONFIG)
      const session = createSettingsSession({
        initialConfig,
        prepare: (config) => config as UserConfig,
        save: () =>
          new Promise((resolve) => {
            finish = resolve
          }),
        canSave: () => canSave,
        notifyError: vi.fn(),
        debounceMs: 500,
      })
      session.draft.value.appearance.theme = 'dark'
      const acknowledge = vi.fn(async () => {})
      const shutdown = createSettingsShutdown({
        flush: async () => {
          await session.persist()
          return session.isSaved()
        },
        acknowledge,
        notifyError: vi.fn(),
      })
      const f = fixture({ shutdown })
      try {
        await f.controller.start()
        const quit = f.deliver(DESKTOP_EVENTS.QUIT_REQUESTED, 7)
        expect(shutdown.isClosing.value).toBe(true)
        expect(acknowledge).not.toHaveBeenCalled()
        await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
        finish(
          success
            ? {
                success: true,
                result: {
                  ...initialConfig,
                  appearance: { ...initialConfig.appearance, theme: 'dark' },
                },
              }
            : { success: false, error: 'Storage unavailable' }
        )
        await quit
        expect(acknowledge).toHaveBeenCalledWith(7, success)
        await f.deliver(DESKTOP_EVENTS.QUIT_CANCELLED, null)
        expect(shutdown.isClosing.value).toBe(false)
      } finally {
        f.controller.stop()
        canSave = false
        await session.dispose()
      }
    }
  )
})
