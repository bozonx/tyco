import {
  DEFAULT_SESSION_STATE,
  DEFAULT_USER_CONFIG,
  type AiProfile,
  type ChatsChangedEvent,
  type SessionState,
} from '@tyco/shared'
import { describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'

import type { invokeDesktop } from '../desktop/invoke'
import { createChatInputModel } from './chat-input-model'
import {
  createChatStoreRuntime,
  type ChatStoreHistory,
  type ChatStoreRuntimeDependencies,
} from './chat-store-runtime'
import { chatAnswer } from './testing'

function createFakeHistory(): ChatStoreHistory {
  return {
    chatHistory: ref([]),
    loadChatHistory: vi.fn(async () => {}),
    loadChat: vi.fn(async () => null),
    saveChat: vi.fn(async () => {}),
    renameChat: vi.fn(async () => {}),
    deleteChat: vi.fn(async () => null),
    restoreChatItem: vi.fn(async () => {}),
    clearChats: vi.fn(async () => {}),
    searchChats: vi.fn(async () => []),
  }
}

function runtimeDependencies(profileId: string): ChatStoreRuntimeDependencies {
  const profile: AiProfile = {
    id: profileId,
    name: profileId,
    memoryMode: 'auto',
    projectPermissions: {},
    createdAt: 1,
    updatedAt: 1,
  }
  return {
    profileId,
    invoke: vi.fn() as unknown as typeof invokeDesktop,
    history: createFakeHistory(),
    llmActions: {
      sendChatMessage: vi.fn(async () => chatAnswer('reply')),
      generateChatTitle: vi.fn(async () => ''),
    },
    editor: { value: '', selectedText: '' },
    input: reactive(createChatInputModel()),
    getProfile: () => profile,
    refreshProfile: vi.fn(async () => profile),
    readSoul: vi.fn(async () => '# Soul'),
    updateProfileModel: vi.fn(async () => {}),
    getUserConfig: () => configWithToolModels(),
    getSessionState: () => structuredClone(DEFAULT_SESSION_STATE),
    saveSessionState: vi.fn(async () => ({ success: true })),
    saveChatModelId: vi.fn(async () => ({ success: true })),
    hasSecret: () => true,
    externalSelection: () => '',
    windowLabel: () => 'main',
    openMainChat: vi.fn(async () => {}),
    closeModals: vi.fn(),
    afterRender: vi.fn(async () => {}),
    navigateTo: vi.fn(async () => {}),
    translate: (key) => key,
    toastText: vi.fn(),
    toastKey: vi.fn(),
    warn: vi.fn(),
  }
}

/** Chats need tool calling: the default local model has it off */
function configWithToolModels() {
  const config = structuredClone(DEFAULT_USER_CONFIG)
  config.llm.models = config.llm.models.map((model) => ({
    ...model,
    canUseTools: true,
  }))
  return config
}

describe('chat-store-runtime', () => {
  it('sends independent profile patches when two chats open before either save completes', async () => {
    const saved: Partial<SessionState>[] = []
    let finish!: () => void
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    const saveSessionState: ChatStoreRuntimeDependencies['saveSessionState'] =
      async (patch) => {
        saved.push(patch)
        await pending
        return { success: true }
      }
    const runtimes = ['writer', 'reviewer'].map((id) => {
      const deps = runtimeDependencies(id)
      deps.saveSessionState = saveSessionState
      vi.mocked(deps.invoke).mockResolvedValue({
        id: `chat-${id}`,
        title: id,
        lastMessageAt: 1,
        messages: [],
      })
      return createChatStoreRuntime(deps)
    })
    try {
      const opens = runtimes.map((runtime, index) =>
        runtime.openChat(`chat-${index}`)
      )
      await vi.waitFor(() => expect(saved).toHaveLength(2))
      expect(saved).toEqual([
        { lastProfileChatIds: { writer: 'chat-writer' } },
        { lastProfileChatIds: { reviewer: 'chat-reviewer' } },
      ])
      finish()
      await Promise.all(opens)
    } finally {
      finish()
      runtimes.forEach((runtime) => runtime.dispose())
    }
  })

  it('records activity on starting and sending in a project chat and saves the link', async () => {
    const deps = runtimeDependencies('space:writer')
    const profile = deps.getProfile('space:writer')!
    profile.projectPermissions['space:notes'] = {
      read: 'allow',
      write: 'allow',
      delete: 'ask',
    }
    deps.getProject = (id) =>
      id === 'space:notes'
        ? { id, name: 'Notes', isExternal: false, createdAt: 1, updatedAt: 1 }
        : undefined
    const invoke = vi.fn(async (command: string) =>
      command === 'list_ai_file_roots' ? [] : undefined
    )
    deps.invoke = invoke as unknown as typeof invokeDesktop
    const runtime = createChatStoreRuntime(deps)
    try {
      await runtime.startProjectChat('space:notes')
      expect(runtime.currentChatParams.value.projectId).toBe('notes')
      expect(invoke).toHaveBeenCalledWith('touch_ai_project', {
        id: 'space:notes',
      })
      invoke.mockClear()
      expect(await runtime.sendMessage('Question')).toBe('reply')
      expect(invoke).toHaveBeenCalledWith('touch_ai_project', {
        id: 'space:notes',
      })
      expect(deps.history.saveChat).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 'notes' })
      )
      expect(deps.llmActions.sendChatMessage).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        expect.stringContaining('projects/notes/'),
        expect.anything()
      )
      delete profile.projectPermissions['space:notes']
      invoke.mockClear()
      await runtime.sendMessage('Follow up')
      expect(runtime.currentChatParams.value.projectId).toBe('notes')
      expect(invoke).not.toHaveBeenCalledWith(
        'touch_ai_project',
        expect.anything()
      )
      expect(deps.llmActions.sendChatMessage).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        expect.not.stringContaining('projects/notes/'),
        expect.anything()
      )
      await runtime.startNewChat()
      expect(runtime.currentChatParams.value.projectId).toBeUndefined()
      profile.projectPermissions['space:notes'] = {
        read: 'allow',
        write: 'allow',
        delete: 'ask',
      }
      await runtime.sendMessage('Ordinary chat')
      const chatId = runtime.currentChatParams.value.id
      await runtime.linkCurrentProject('space:notes', 'previous-chat')
      expect(runtime.currentChatParams.value.projectId).toBeUndefined()
      await runtime.linkCurrentProject('space:notes', chatId)
      expect(deps.history.saveChat).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: chatId, projectId: 'notes' })
      )
    } finally {
      runtime.dispose()
    }
  })

  it('wires profile image loading through the injected transport', async () => {
    const deps = runtimeDependencies('writer')
    const invoke = vi.fn(async () => [1, 2, 255])
    deps.invoke = invoke as unknown as typeof invokeDesktop
    const sendChatMessage = vi.fn<
      ChatStoreRuntimeDependencies['llmActions']['sendChatMessage']
    >(async (_message, _previous, _instructions, options) => {
      expect(await options?.loadImage?.('image-1')).toEqual(
        new Uint8Array([1, 2, 255])
      )
      return chatAnswer('reply')
    })
    deps.llmActions.sendChatMessage = sendChatMessage
    const runtime = createChatStoreRuntime(deps)
    try {
      expect(await runtime.sendMessage('Question')).toBe('reply')
      expect(sendChatMessage).toHaveBeenCalledOnce()
      expect(deps.invoke).toHaveBeenCalledWith('read_chat_image', {
        id: 'image-1',
        profileId: 'writer',
      })
    } finally {
      runtime.dispose()
    }
  })

  it('compacts a profile memory file over the threshold after the answer', async () => {
    const deps = runtimeDependencies('writer')
    const core = `# Core memory\n${'x'.repeat(4600)}\n`
    const invoke = vi.fn(async (command: string) => {
      if (command === 'list_ai_profile_memory_topics')
        return [
          {
            file: 'core.md',
            title: 'Core memory',
            bytes: core.length,
            characters: core.length,
            updatedAt: 1,
          },
        ]
      if (command === 'peek_ai_profile_memory') return core
      return undefined
    })
    deps.invoke = invoke as unknown as typeof invokeDesktop
    deps.runModel = vi.fn(async () => '# Core memory\n- short')
    const runtime = createChatStoreRuntime(deps)
    try {
      expect(await runtime.sendMessage('Question')).toBe('reply')
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenCalledWith(
          'save_compacted_ai_profile_memory',
          {
            profileId: 'writer',
            file: 'core.md',
            content: '# Core memory\n- short',
            expectedContent: core,
          }
        )
      )
    } finally {
      runtime.dispose()
    }
  })

  it('reports toast error when saving chat history fails', async () => {
    const history = createFakeHistory()
    // the question and the answer are both written, and both fail
    vi.mocked(history.saveChat).mockRejectedValue(new Error('disk full'))
    const toastKey = vi.fn()
    const input = reactive(createChatInputModel())

    const runtime = createChatStoreRuntime({
      saveRetryDelaysMs: [],
      profileId: null,
      invoke: vi.fn(async () => undefined) as unknown as typeof invokeDesktop,
      history,
      llmActions: {
        sendChatMessage: vi.fn(async () => chatAnswer('reply')),
        generateChatTitle: vi.fn(async () => ''),
      },
      editor: { value: '', selectedText: '' },
      input,
      getProfile: () => undefined,
      refreshProfile: vi.fn(async () => undefined),
      readSoul: vi.fn(async () => ''),
      updateProfileModel: vi.fn(async () => {}),
      getUserConfig: () => configWithToolModels(),
      getSessionState: () => structuredClone(DEFAULT_SESSION_STATE),
      saveSessionState: vi.fn(async () => ({ success: true })),
      saveChatModelId: vi.fn(async () => ({ success: true })),
      hasSecret: () => true,
      externalSelection: () => '',
      windowLabel: () => 'main',
      openMainChat: vi.fn(async () => {}),
      closeModals: vi.fn(),
      afterRender: vi.fn(async () => {}),
      navigateTo: vi.fn(async () => {}),
      translate: (key) => key,
      toastText: vi.fn(),
      toastKey,
      warn: vi.fn(),
    })

    input.setValue('Hello')
    await runtime.sendInput()
    await vi.waitFor(() => expect(runtime.isGenerating.value).toBe(false))

    await runtime.whenSaved()
    expect(history.saveChat).toHaveBeenCalledTimes(2)
    // a failing disk is told once, not for every write
    expect(toastKey).toHaveBeenCalledExactlyOnceWith(
      'history.operationFailed',
      'error'
    )
    runtime.dispose()
  })

  it('refuses a model without tool calling and says why', async () => {
    const deps = runtimeDependencies('writer')
    const config = structuredClone(DEFAULT_USER_CONFIG)
    config.llm.models = config.llm.models.map((model) => ({
      ...model,
      canUseTools: false,
    }))
    const toastText = vi.fn()
    const runtime = createChatStoreRuntime({
      ...deps,
      getUserConfig: () => config,
      toastText,
    })

    deps.input.setValue('Hello')
    await runtime.sendInput()

    expect(deps.llmActions.sendChatMessage).not.toHaveBeenCalled()
    expect(toastText).toHaveBeenCalledWith('llmErrors.toolsRequired', 'error')
    runtime.dispose()
  })

  it('keeps the model picked in "Ask AI" in the settings', async () => {
    const deps: ChatStoreRuntimeDependencies = {
      ...runtimeDependencies('unused'),
      profileId: null,
    }
    const runtime = createChatStoreRuntime(deps)

    await runtime.selectModel('deepseek-chat')

    expect(deps.saveChatModelId).toHaveBeenCalledWith('deepseek-chat')
    expect(deps.saveSessionState).not.toHaveBeenCalled()
    runtime.dispose()
  })

  it('reports toast error when selecting model fails for a profile', async () => {
    const history = createFakeHistory()
    const toastText = vi.fn()
    const profile: AiProfile = {
      id: 'writer',
      name: 'Writer',
      memoryMode: 'auto',
      projectPermissions: {},
      createdAt: 1,
      updatedAt: 1,
    }

    const runtime = createChatStoreRuntime({
      profileId: 'writer',
      invoke: vi.fn(async () => undefined) as unknown as typeof invokeDesktop,
      history,
      llmActions: {
        sendChatMessage: vi.fn(async () => chatAnswer('reply')),
        generateChatTitle: vi.fn(async () => ''),
      },
      editor: { value: '', selectedText: '' },
      input: reactive(createChatInputModel()),
      getProfile: () => profile,
      refreshProfile: vi.fn(async () => profile),
      readSoul: vi.fn(async () => '# Soul'),
      updateProfileModel: vi.fn(async () => {
        throw new Error('workspace locked')
      }),
      getUserConfig: () => configWithToolModels(),
      getSessionState: () => structuredClone(DEFAULT_SESSION_STATE),
      saveSessionState: vi.fn(async () => ({ success: true })),
      saveChatModelId: vi.fn(async () => ({ success: true })),
      hasSecret: () => true,
      externalSelection: () => '',
      windowLabel: () => 'main',
      openMainChat: vi.fn(async () => {}),
      closeModals: vi.fn(),
      afterRender: vi.fn(async () => {}),
      navigateTo: vi.fn(async () => {}),
      translate: (key) => key,
      toastText,
      toastKey: vi.fn(),
      warn: vi.fn(),
    })

    await runtime.selectModel('deepseek-chat')

    expect(toastText).toHaveBeenCalledWith(
      expect.stringContaining('toast.desktopCommandFailed'),
      'error'
    )
    runtime.dispose()
  })

  it('remembers the last chat of a profile across restarts', async () => {
    const profile: AiProfile = {
      id: 'writer',
      name: 'Writer',
      memoryMode: 'auto',
      projectPermissions: {},
      createdAt: 1,
      updatedAt: 1,
    }
    const invoke = vi.fn(async (command: string, args?: { id?: string }) =>
      command === 'get_chat'
        ? {
            id: args?.id,
            title: 'Stored',
            lastMessageAt: 1,
            messages: [{ role: 'user', content: 'question' }],
          }
        : undefined
    )
    const sessionState = {
      ...structuredClone(DEFAULT_SESSION_STATE),
      lastProfileChatIds: { other: 'chat-9', writer: 'chat-2' },
    }
    const saveSessionState = vi.fn(async () => ({ success: true }))

    const runtime = createChatStoreRuntime({
      profileId: 'writer',
      invoke: invoke as unknown as typeof invokeDesktop,
      history: createFakeHistory(),
      llmActions: {
        sendChatMessage: vi.fn(async () => chatAnswer('reply')),
        generateChatTitle: vi.fn(async () => ''),
      },
      editor: { value: '', selectedText: '' },
      input: reactive(createChatInputModel()),
      getProfile: () => profile,
      refreshProfile: vi.fn(async () => profile),
      readSoul: vi.fn(async () => '# Soul'),
      updateProfileModel: vi.fn(async () => {}),
      getUserConfig: () => configWithToolModels(),
      getSessionState: () => sessionState,
      saveSessionState,
      saveChatModelId: vi.fn(async () => ({ success: true })),
      hasSecret: () => true,
      externalSelection: () => '',
      windowLabel: () => 'main',
      openMainChat: vi.fn(async () => {}),
      closeModals: vi.fn(),
      afterRender: vi.fn(async () => {}),
      navigateTo: vi.fn(async () => {}),
      translate: (key) => key,
      toastText: vi.fn(),
      toastKey: vi.fn(),
      warn: vi.fn(),
    })

    await runtime.openLastOrNewChat()
    expect(runtime.currentChatParams.value.id).toBe('chat-2')
    // the chat stored already is not written again
    expect(saveSessionState).not.toHaveBeenCalled()

    await runtime.openChat('chat-3')
    expect(saveSessionState).toHaveBeenCalledWith({
      lastProfileChatIds: { writer: 'chat-3' },
    })
    runtime.dispose()
  })

  it('incorporates memory into instructions and reserves tool steps for active memory', async () => {
    const deps = runtimeDependencies('writer')
    vi.mocked(deps.invoke).mockImplementation(async (command) => {
      if (command === 'read_ai_profile_memory') return '# Core Memory\n- Fact'
      if (command === 'list_ai_profile_memory_topics') return []
      return []
    })
    const runtime = createChatStoreRuntime(deps)
    await runtime.openLastOrNewChat()

    deps.input.setValue('Hello')
    await runtime.sendInput()
    await vi.waitFor(() => expect(runtime.isGenerating.value).toBe(false))

    expect(deps.llmActions.sendChatMessage).toHaveBeenCalledWith(
      'Hello',
      [],
      expect.stringContaining('<profile_memory>'),
      expect.objectContaining({ modelId: 'ollama-qwen' })
    )
    runtime.dispose()
  })
})

it('suppresses state, navigation and focus from a load completed after disposal', async () => {
  const deps = runtimeDependencies('writer')
  let finish!: (value: unknown) => void
  deps.invoke = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  ) as unknown as typeof invokeDesktop
  const runtime = createChatStoreRuntime(deps)
  const opening = runtime.openChat('old')
  runtime.dispose()
  runtime.dispose()
  finish({ id: 'old', title: 'Old', lastMessageAt: 0, messages: [] })
  expect(await opening).toBe(false)
  expect(runtime.currentChatParams.value).toEqual({})
  expect(deps.saveSessionState).not.toHaveBeenCalled()
  expect(deps.navigateTo).not.toHaveBeenCalled()
  expect(deps.afterRender).not.toHaveBeenCalled()
  expect(deps.input.value).toBe('')
})

it('does not reopen a profile after disposal during preparation', async () => {
  const deps = runtimeDependencies('writer')
  let finish!: () => void
  deps.history.loadChatHistory = () =>
    new Promise((resolve) => {
      finish = resolve
    })
  const runtime = createChatStoreRuntime(deps)
  const opening = runtime.openLastOrNewChat()
  runtime.dispose()
  finish()
  await opening
  expect(deps.navigateTo).not.toHaveBeenCalled()
  expect(deps.afterRender).not.toHaveBeenCalled()
  expect(runtime.currentChatParams.value).toEqual({})
})

it('reloads the list and leaves an open chat removed elsewhere', async () => {
  let notify: (event: ChatsChangedEvent) => void = () => {}
  const deps = runtimeDependencies('writer')
  const runtime = createChatStoreRuntime({
    ...deps,
    listenChatsChanged: async (handler) => {
      notify = handler
      return () => {}
    },
  })
  await vi.waitFor(() => expect(notify).not.toBe(undefined))
  runtime.currentChatParams.value = { id: 'open' }

  notify({ profileId: null, removedChatIds: ['open'], isCleared: false })
  expect(deps.history.loadChatHistory).not.toHaveBeenCalled()
  expect(runtime.currentChatParams.value.id).toBe('open')

  notify({ profileId: 'writer', removedChatIds: ['other'], isCleared: false })
  expect(deps.history.loadChatHistory).toHaveBeenCalledOnce()
  expect(runtime.currentChatParams.value.id).toBe('open')

  notify({ profileId: 'writer', removedChatIds: ['open'], isCleared: false })
  expect(runtime.currentChatParams.value.id).not.toBe('open')
  runtime.dispose()
})
