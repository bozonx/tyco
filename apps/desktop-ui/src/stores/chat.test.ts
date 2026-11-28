import { systemContextText } from '../lib/system-context/system-context'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { APP_CONFIG, DEFAULT_LLM_CONFIG, type AiProfile } from '@tyco/shared'

import type { DesktopCall } from '../lib/ipc/ipc-model'
import { appNavigation } from '../navigation'
import { useAiProfilesStore } from './ai-profiles'
import {
  disposeProfileChatStore,
  useChatStore,
  useProfileChatStore,
} from './chat'
import { useChatInputStore, useProfileChatInputStore } from './chat-input'
import { useEditorInputStore } from './editor-input'
import { useHistoryStore } from './history'
import { useIpcStore } from './ipc'
import { useDesktopStore } from './desktop'
import { chatAnswer } from '../lib/chat/testing'

const ai = vi.hoisted(() => ({
  sendChatMessage: vi.fn(async () => chatAnswer('answer')),
  generateChatTitle: vi.fn(async () => ''),
}))

vi.mock('./llm', () => ({ useLlmStore: () => ({ actions: ai }) }))
vi.mock('./secrets', () => ({ useSecretsStore: () => ({ secrets: {} }) }))
vi.mock(import('../lib/chat/chat-image-storage'), async (importOriginal) => {
  const original = await importOriginal()
  return {
    ...original,
    createChatImageStorage: (deps) => ({
      ...original.createChatImageStorage(deps),
      syncChatImages: vi.fn(async () => {}),
    }),
  }
})

let pinia: ReturnType<typeof createPinia>
beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  vi.clearAllMocks()
  vi.spyOn(appNavigation, 'push').mockResolvedValue()
  vi.spyOn(useHistoryStore(), 'saveChat').mockResolvedValue()
  const desktopStore = useDesktopStore()
  vi.spyOn(desktopStore, 'patchSessionState').mockResolvedValue({
    success: true,
    result: desktopStore.desktopState.sessionState,
  })
  desktopStore.applyViewState({
    ...desktopStore.desktopState,
    userConfig: {
      ...desktopStore.desktopState.userConfig,
      // chats need tool calling: the default local model has it off
      llm: {
        ...structuredClone(DEFAULT_LLM_CONFIG),
        models: DEFAULT_LLM_CONFIG.models.map((model) => ({
          ...model,
          canUseTools: true,
        })),
      },
    },
    isWindowShown: true,
  })
})
afterEach(() => disposePinia(pinia))

/** The block without the system: these tests run without a desktop */
const SYSTEM_BLOCK = systemContextText(
  new Date(),
  Intl.DateTimeFormat().resolvedOptions().timeZone,
  undefined
)

describe('chat store dependency wiring', () => {
  it('connects the real chat model and controller to input, editor, and AI services', async () => {
    const store = useChatStore()
    const input = useChatInputStore()
    const editor = useEditorInputStore()
    editor.setValue('Draft with a part')
    editor.setSelection('a part', 13, 19)
    await store.startChat({ attachments: [{ text: 'pending' }] })
    expect(input.focusRequestCount).toBe(1)
    input.setValue(' Question ')
    expect(await store.sendInput()).toBe(true)
    await vi.waitFor(() => expect(store.isGenerating).toBe(false))
    expect(input.value).toBe('')
    expect(store.messages[0]).toMatchObject({
      content: 'Question',
      attachments: [{ text: 'pending' }],
    })
    expect(store.messages[1]?.content).toBe('answer')
    expect(ai.sendChatMessage).toHaveBeenCalledOnce()
    expect(useHistoryStore().saveChat).toHaveBeenCalled()
  })

  it('forwards window visibility changes to the controller without leaking into another Pinia', async () => {
    const editor = useEditorInputStore()
    editor.setValue('Draft')
    editor.setSelection('Draft', 0, 5)
    const store = useChatStore()
    expect(store.voiceChatContext?.source).toBe('editorSelection')
    useDesktopStore().applyViewState({
      ...useDesktopStore().desktopState,
      isWindowShown: false,
    })
    await nextTick()
    expect(store.voiceChatContext).toBeNull()
    const otherPinia = createPinia()
    try {
      expect(useChatStore(otherPinia).voiceChatContext).toBeNull()
      expect(store.voiceChatContext).toBeNull()
    } finally {
      disposePinia(otherPinia)
    }
  })
})

it('budgets the actual chat instructions, rules and configured output consistently', async () => {
  const desktopStore = useDesktopStore()
  desktopStore.desktopState.userConfig.llm!.models[0].contextWindowTokens = 4096
  desktopStore.desktopState.userConfig.llm!.models[0].maxOutputTokens = 3000
  desktopStore.desktopState.userConfig.llm!.tasks.chat.rule = 'x'.repeat(4000)
  const store = useChatStore()
  const input = useChatInputStore()
  input.setValue('Question')
  expect(store.contextBudget?.budgetCharacters).toBe(0)
  expect(store.contextBudget?.level).toBe('over')
  expect(await store.sendInput()).toBe(false)
  expect(ai.sendChatMessage).not.toHaveBeenCalled()
  expect(input.value).toBe('Question')
})

describe('profile chats', () => {
  const writer: AiProfile = {
    id: 'writer',
    name: 'Writer',
    memoryMode: 'auto',
    temperature: 0.3,
    maxOutputTokens: 500,
    projectPermissions: {},
    createdAt: 1,
    updatedAt: 1,
  }

  /** The workspace holds one profile; its files may change between requests */
  function mockWorkspace(files: { soul: string; profile: AiProfile }) {
    const ipc = useIpcStore()
    return vi.spyOn(ipc, 'call').mockImplementation((async (name: string) => {
      switch (name) {
        case 'list_ai_profiles':
          return { success: true, result: [files.profile] }
        case 'list_ai_projects':
        case 'list_ai_workspaces':
          return { success: true, result: [] }
        case 'get_ai_profile':
          return { success: true, result: files.profile }
        case 'read_ai_profile_soul':
          return {
            success: true,
            result: { content: files.soul, revision: '' },
          }
        case 'list_chats':
          return { success: true, result: [] }
        default:
          return { success: true, result: undefined }
      }
    }) as DesktopCall)
  }

  async function sendIn(
    store: ReturnType<typeof useChatStore>,
    input: { setValue: (text: string) => void },
    text: string
  ) {
    input.setValue(text)
    expect(await store.sendInput()).toBe(true)
    await vi.waitFor(() => expect(store.isGenerating).toBe(false))
  }

  it('keeps the conversation of a profile apart from "Ask AI"', async () => {
    const call = mockWorkspace({ soul: '# Writer', profile: writer })
    await useAiProfilesStore().loadAll()
    const profileChat = useProfileChatStore('writer')

    await sendIn(profileChat, useProfileChatInputStore('writer'), 'Hello')

    expect(profileChat.messages.map((m) => m.content)).toEqual([
      'Hello',
      'answer',
    ])
    expect(useChatStore().messages).toEqual([])
    expect(useChatInputStore().value).toBe('')
    expect(useHistoryStore().saveChat).not.toHaveBeenCalled()
    expect(call).toHaveBeenCalledWith('save_chat', {
      chat: expect.objectContaining({ id: profileChat.currentChatParams.id }),
      profileId: 'writer',
    })
  })

  it('asks with the SOUL.md and settings read just before the request', async () => {
    const files = { soul: '# Old', profile: writer }
    mockWorkspace(files)
    await useAiProfilesStore().loadAll()
    const desktopStore = useDesktopStore()
    desktopStore.desktopState.userConfig.llm!.tasks.chat.rule = 'Ask AI rules'
    const profileChat = useProfileChatStore('writer')
    files.soul = '# Edited by hand'
    files.profile = { ...writer, temperature: 1.1 }

    await sendIn(profileChat, useProfileChatInputStore('writer'), 'Hello')

    expect(ai.sendChatMessage).toHaveBeenCalledWith(
      'Hello',
      [],
      `${APP_CONFIG.aiInstructions.chat.trim()}\n\n${SYSTEM_BLOCK}\n\n# Edited by hand`,
      expect.objectContaining({ temperature: 1.1, maxOutputTokens: 500 })
    )
    const [, , , options] = ai.sendChatMessage.mock.calls[0] as unknown[]
    expect(options).not.toHaveProperty('rules')
  })

  it('gives "Ask AI" its own instructions and the user chat rules', async () => {
    const desktopStore = useDesktopStore()
    desktopStore.desktopState.userConfig.llm!.tasks.chat.rule = 'Ask AI rules'
    const store = useChatStore()

    await sendIn(store, useChatInputStore(), 'Question')

    expect(ai.sendChatMessage).toHaveBeenCalledWith(
      'Question',
      [],
      `${APP_CONFIG.aiInstructions.chat.trim()}\n\n${SYSTEM_BLOCK}`,
      expect.objectContaining({ rules: 'Ask AI rules' })
    )
  })

  it('keeps answering in a profile while "Ask AI" is opened', async () => {
    mockWorkspace({ soul: '', profile: writer })
    await useAiProfilesStore().loadAll()
    let finish!: (text: string) => void
    ai.sendChatMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => (finish = (text) => resolve(chatAnswer(text))))
    )
    const profileChat = useProfileChatStore('writer')
    const input = useProfileChatInputStore('writer')
    input.setValue('Long question')
    await profileChat.sendInput()
    await vi.waitFor(() => expect(ai.sendChatMessage).toHaveBeenCalled())

    await useChatStore().openLastOrNewChat()

    expect(profileChat.isGenerating).toBe(true)
    finish('long answer')
    await vi.waitFor(() => expect(profileChat.isGenerating).toBe(false))
    expect(profileChat.messages.at(-1)?.content).toBe('long answer')
    expect(useChatStore().messages).toEqual([])
  })

  it('keeps the model picked in a profile in the profile', async () => {
    const call = mockWorkspace({ soul: '', profile: writer })
    await useAiProfilesStore().loadAll()
    const desktopStore = useDesktopStore()
    const profileChat = useProfileChatStore('writer')
    const modelId = profileChat.modelOptions[0]!.id

    await profileChat.selectModel(modelId)

    expect(call).toHaveBeenCalledWith('save_ai_profile', {
      profile: expect.objectContaining({ id: 'writer', modelId }),
      expectedRevision: undefined,
    })
    expect(desktopStore.patchSessionState).not.toHaveBeenCalled()
  })

  it('opens a profile chat on the profile route', async () => {
    mockWorkspace({ soul: '', profile: writer })
    await useAiProfilesStore().loadAll()
    vi.spyOn(appNavigation, 'isCurrent').mockReturnValue(false)
    const goToProfileChat = vi
      .spyOn(appNavigation, 'goToProfileChat')
      .mockResolvedValue()

    await useProfileChatStore('writer').startNewChat()

    expect(goToProfileChat).toHaveBeenCalledWith('writer')
    expect(appNavigation.push).not.toHaveBeenCalled()
  })

  it('forgets the chat and input draft of a removed profile', async () => {
    mockWorkspace({ soul: '', profile: writer })
    await useAiProfilesStore().loadAll()
    const before = useProfileChatStore('writer')
    before.currentChatParams.title = 'Draft'
    useProfileChatInputStore('writer').setValue('Unsent message')

    disposeProfileChatStore('writer')

    expect(useProfileChatStore('writer').currentChatParams.title).toBe(
      undefined
    )
    expect(useProfileChatInputStore('writer').value).toBe('')
  })

  it('preserves the draft and running answer when deleting a profile fails', async () => {
    const call = mockWorkspace({ soul: '', profile: writer })
    await useAiProfilesStore().loadAll()
    const store = useProfileChatStore('writer')
    const input = useProfileChatInputStore('writer')
    let finish!: (text: string) => void
    ai.sendChatMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => (finish = (text) => resolve(chatAnswer(text))))
    )
    input.setValue('Question')
    await store.sendInput()
    await vi.waitFor(() => expect(ai.sendChatMessage).toHaveBeenCalled())
    input.setValue('Unsent follow-up')
    call.mockResolvedValueOnce({ success: false, error: 'Permission denied' })

    await expect(useAiProfilesStore().deleteProfile('writer')).rejects.toThrow(
      'Permission denied'
    )

    expect(useProfileChatStore('writer')).toBe(store)
    expect(input.value).toBe('Unsent follow-up')
    expect(store.isGenerating).toBe(true)
    finish('Completed answer')
    await vi.waitFor(() => expect(store.isGenerating).toBe(false))
    expect(store.messages.at(-1)?.content).toBe('Completed answer')
  })

  it('discards a running answer without writing into a deleted profile', async () => {
    const call = mockWorkspace({ soul: '', profile: writer })
    await useAiProfilesStore().loadAll()
    let finish!: (text: string) => void
    ai.sendChatMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => (finish = (text) => resolve(chatAnswer(text))))
    )
    const store = useProfileChatStore('writer')
    useProfileChatInputStore('writer').setValue('Question')
    await store.sendInput()
    await vi.waitFor(() => expect(ai.sendChatMessage).toHaveBeenCalled())
    store.messages.at(-1)!.content = 'Partial answer'
    await store.whenSaved()
    const writesBeforeDelete = call.mock.calls.filter(
      ([name]) => name === 'save_chat'
    ).length

    await useAiProfilesStore().deleteProfile('writer')
    finish('Late answer')
    await nextTick()
    await store.whenSaved()

    expect(store.isGenerating).toBe(false)
    expect(store.messages).toEqual([])
    expect(
      call.mock.calls.filter(([name]) => name === 'save_chat')
    ).toHaveLength(writesBeforeDelete)
  })

  it('forgets the chat of a profile once the profile is removed', async () => {
    mockWorkspace({ soul: '', profile: writer })
    await useAiProfilesStore().loadAll()
    const before = useProfileChatStore('writer')
    before.currentChatParams.title = 'Draft'
    useProfileChatInputStore('writer').setValue('Unsent message')

    await useAiProfilesStore().deleteProfile('writer')

    expect(useProfileChatStore('writer')).not.toBe(before)
    expect(useProfileChatInputStore('writer').value).toBe('')
  })
})
