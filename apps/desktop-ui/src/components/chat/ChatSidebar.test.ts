import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import { createChatRemoval } from '../../lib/chat/chat-removal'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import ChatSidebar from './ChatSidebar.vue'

const mocks = vi.hoisted(() => ({
  chatHistory: [] as Array<{
    id: string
    title: string
    lastMessageAt: number
    projectId?: string
  }>,
  currentChatParams: {
    id: null as string | null,
    title: '',
    projectId: undefined as string | undefined,
  },
  isGenerating: false,
  messages: [] as any[],
  startNewChat: vi.fn(),
  startProjectChat: vi.fn(),
  openChat: vi.fn(),
  searchChats: vi.fn().mockResolvedValue([]),
  clearChats: vi.fn(),
  deleteChat: vi.fn(),
  restoreChatItem: vi.fn(),
  releaseUndo: vi.fn(async () => undefined),
  history: null as unknown,
  chat: null as unknown,
}))

mocks.history = reactive({
  chatHistory: mocks.chatHistory,
  loadChatHistory: vi.fn(async () => {}),
  loadChat: vi.fn(async (id: string) => ({
    id,
    title: 'Chat',
    lastMessageAt: Date.now(),
    messages: [{ id: 'm1', role: 'user', content: 'test' }],
  })),
  searchChats: mocks.searchChats,
  clearChats: mocks.clearChats,
  deleteChat: mocks.deleteChat,
  restoreChatItem: mocks.restoreChatItem,
})

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

vi.mock('../../composables/use-toast', () => ({
  default: () => ({ toastKey: vi.fn(), toastError: vi.fn() }),
}))

vi.mock('../../composables/use-chat-scope', () => ({
  useChatScope: () => ({ chat: mocks.chat }),
}))

const { goToConfig } = vi.hoisted(() => ({ goToConfig: vi.fn() }))

vi.mock('../../navigation', () => ({ appNavigation: { goToConfig } }))

/** The chat store as the sidebar reads it, with a real undo of removals */
function createChatMock() {
  const removal = createChatRemoval({
    history: mocks.history as Parameters<
      typeof createChatRemoval
    >[0]['history'],
    chat: {
      currentChatParams: {
        get value() {
          return mocks.currentChatParams as { id?: string }
        },
      } as never,
      stopGeneration: vi.fn(),
      abandonChat: vi.fn(),
      whenSaved: vi.fn().mockResolvedValue(undefined),
      openChat: mocks.openChat,
    },
    releaseImages: mocks.releaseUndo,
    reportError: vi.fn(),
  })
  return reactive({
    isGenerating: mocks.isGenerating,
    currentChatParams: mocks.currentChatParams,
    messages: mocks.messages,
    startNewChat: mocks.startNewChat,
    startProjectChat: mocks.startProjectChat,
    openChat: mocks.openChat,
    history: mocks.history,
    removedChat: removal.removed,
    removeChat: removal.remove,
    undoRemoveChat: removal.undo,
  })
}
mocks.chat = createChatMock()

describe('ChatSidebar.vue', () => {
  let desktop: TestDesktop
  const setHistoryStorage = (storage: 'disk' | 'session') => {
    const { chat } = desktop.backend.userConfig
    desktop.setUserConfig({
      chat: { ...chat, history: { ...chat.history, storage } },
    })
  }

  afterEach(() => {
    vi.useRealTimers()
    desktop.dispose()
  })
  beforeEach(async () => {
    vi.clearAllMocks()
    desktop = await loadFakeDesktop()
    setHistoryStorage('disk')
    mocks.chatHistory.length = 0
    mocks.currentChatParams.id = null
    mocks.currentChatParams.title = ''
    mocks.currentChatParams.projectId = undefined
    mocks.chat = createChatMock()
  })

  it('shows the chat project in the list and switches between projects, memory and chats tabs', async () => {
    desktop.backend.handle('list_ai_projects', () => [
      {
        id: 'space:notes',
        name: 'Notes',
        isExternal: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    await useAiProfilesStore().loadAll()
    mocks.chatHistory.push({
      id: 'c1',
      title: 'Project chat',
      lastMessageAt: Date.now(),
      projectId: 'notes',
    })
    mocks.currentChatParams.id = 'c1'
    mocks.currentChatParams.projectId = 'notes'
    const profile = {
      id: 'space:writer',
      name: 'Writer',
      memoryMode: 'auto' as const,
      projectPermissions: {
        'space:notes': {
          read: 'allow' as const,
          write: 'deny' as const,
          delete: 'deny' as const,
        },
      },
      createdAt: 1,
      updatedAt: 1,
    }
    const wrapper = mount(ChatSidebar, {
      props: { profile },
      global: { plugins: [desktop.pinia] },
    })

    expect(wrapper.get('.chat-list-project').text()).toBe('Notes')
    await wrapper.get('input[value="projects"]').setValue(true)
    expect(wrapper.find('.regular-chats-scroll').exists()).toBe(false)
    expect(
      wrapper.getComponent({ name: 'ChatProfileProjects' }).props('profile')
    ).toEqual(profile)
    expect(wrapper.findComponent({ name: 'ChatProfileMemory' }).exists()).toBe(
      false
    )
    expect(
      wrapper.get('.is-current-project[aria-current="true"]').text()
    ).toContain('Notes')

    await wrapper.get('input[value="memory"]').setValue(true)
    expect(
      wrapper.findComponent({ name: 'ChatProfileProjects' }).exists()
    ).toBe(false)
    expect(
      wrapper.getComponent({ name: 'ChatProfileMemory' }).props('profile')
    ).toEqual(profile)

    await wrapper
      .get('.sidebar-sections button[aria-label="nav.settings"]')
      .trigger('click')
    expect(goToConfig).toHaveBeenCalledWith('ai-profile:space:writer')

    await wrapper.get('input[value="chats"]').setValue(true)
    expect(wrapper.find('.regular-chats-scroll').exists()).toBe(true)
    expect(
      wrapper.findComponent({ name: 'ChatProfileProjects' }).exists()
    ).toBe(false)
    expect(wrapper.findComponent({ name: 'ChatProfileMemory' }).exists()).toBe(
      false
    )
    wrapper.unmount()
  })

  it('keeps the selected sidebar tab across profile switches and leaves Ask AI without tabs', async () => {
    const firstProfile = {
      id: 'space:writer',
      name: 'Writer',
      memoryMode: 'auto' as const,
      projectPermissions: {},
      createdAt: 1,
      updatedAt: 1,
    }
    const secondProfile = {
      id: 'space:editor',
      name: 'Editor',
      memoryMode: 'auto' as const,
      projectPermissions: {},
      createdAt: 1,
      updatedAt: 1,
    }

    const first = mount(ChatSidebar, {
      props: { profile: firstProfile },
      global: { plugins: [desktop.pinia] },
    })
    await first.get('input[value="memory"]').setValue(true)
    expect(first.findComponent({ name: 'ChatProfileMemory' }).exists()).toBe(
      true
    )
    first.unmount()

    const askAi = mount(ChatSidebar, { global: { plugins: [desktop.pinia] } })
    expect(askAi.find('.sidebar-sections').exists()).toBe(false)
    expect(askAi.find('.regular-chats-scroll').exists()).toBe(true)
    expect(askAi.findComponent({ name: 'ChatProfileMemory' }).exists()).toBe(
      false
    )
    await askAi.get('button[title="chat.searchChats"]').trigger('click')
    expect(askAi.find('.sidebar-search').exists()).toBe(true)
    askAi.unmount()

    const second = mount(ChatSidebar, {
      props: { profile: secondProfile },
      global: { plugins: [desktop.pinia] },
    })
    expect(second.findComponent({ name: 'ChatProfileMemory' }).exists()).toBe(
      true
    )
    expect(second.find('.regular-chats-scroll').exists()).toBe(false)
    second.unmount()
  })

  it('does not display warning banner or disabled hint when history is enabled', () => {
    const wrapper = mount(ChatSidebar, {
      global: {
        stubs: {
          Button: { template: '<button><slot /></button>' },
          Icon: true,
          SearchInput: true,
          DropdownMenu: true,
          ConfirmModal: true,
        },
      },
    })

    expect(wrapper.find('.sidebar-notice').exists()).toBe(false)
    expect(wrapper.find('.history-disabled-hint').exists()).toBe(false)
  })

  it('renders subtle hint under chats when history is disabled, without warning banner', () => {
    setHistoryStorage('session')

    const wrapper = mount(ChatSidebar, {
      global: {
        stubs: {
          Button: { template: '<button><slot /></button>' },
          Icon: true,
          SearchInput: true,
          DropdownMenu: true,
          ConfirmModal: true,
        },
      },
    })

    // No warning banner
    expect(wrapper.find('.sidebar-notice').exists()).toBe(false)

    // Subtle hint exists in footer under chat list
    const hint = wrapper.find('.sidebar-footer .history-disabled-hint')
    expect(hint.exists()).toBe(true)
    expect(hint.text()).toBe('history.sessionOnly')
  })

  it('hides search input by default and toggles on magnifying glass click', async () => {
    const wrapper = mount(ChatSidebar, {
      global: {
        stubs: {
          Button: {
            props: ['title', 'active'],
            emits: ['click'],
            template:
              '<button :title="title" :data-active="active" @click="$emit(\'click\')"><slot /></button>',
          },
          Icon: true,
          SearchInput: {
            props: ['modelValue', 'size'],
            template: '<input class="sidebar-search" :value="modelValue" />',
            methods: { focus: vi.fn() },
          },
          DropdownMenu: true,
          ConfirmModal: true,
        },
      },
    })

    // Hidden initially
    expect(wrapper.find('.sidebar-search').exists()).toBe(false)

    // Click search button
    const searchBtn = wrapper.find('button[title="chat.searchChats"]')
    expect(searchBtn.exists()).toBe(true)
    await searchBtn.trigger('click')
    await flushPromises()

    // Now search input is displayed
    expect(wrapper.find('.sidebar-search').exists()).toBe(true)

    // Click again to close
    await searchBtn.trigger('click')
    await flushPromises()
    expect(wrapper.find('.sidebar-search').exists()).toBe(false)
  })

  async function deleteImageChat() {
    const item = {
      id: 'image-chat',
      title: 'Image chat',
      lastMessageAt: Date.now(),
      messages: [{ id: 'm1', role: 'user', content: 'img' }],
    }
    mocks.chatHistory.push(item)
    mocks.deleteChat.mockResolvedValueOnce(item)
    ;(mocks.history as { loadChat: any }).loadChat.mockResolvedValueOnce(item)
    const wrapper = mount(ChatSidebar, {
      global: {
        stubs: {
          Button: { template: '<button><slot /></button>' },
          Icon: true,
          SearchInput: true,
          DropdownMenu: {
            name: 'DropdownMenu',
            props: ['items'],
            template: '<span />',
          },
          ConfirmModal: {
            name: 'ConfirmModal',
            props: ['open'],
            emits: ['confirm'],
            template: '<span />',
          },
        },
      },
    })
    const menu = wrapper.findComponent({ name: 'DropdownMenu' })
    const actions = menu.props('items') as Array<{
      label: string
      action: () => void
    }>
    actions.find((action) => action.label === 'chat.deleteChat')!.action()
    await flushPromises()
    wrapper
      .findAllComponents({ name: 'ConfirmModal' })
      .at(-1)!
      .vm.$emit('confirm')
    await flushPromises()
    return wrapper
  }

  it('releases deleted image ownership when the undo window expires', async () => {
    vi.useFakeTimers()
    const wrapper = await deleteImageChat()
    expect(mocks.releaseUndo).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(8000)
    expect(mocks.releaseUndo).toHaveBeenCalledWith('image-chat')
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('keeps deleted images pinned until undo persistence finishes', async () => {
    let finish!: () => void
    mocks.restoreChatItem.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        })
    )
    const wrapper = await deleteImageChat()
    await wrapper.get('.sidebar-notice button').trigger('click')
    expect(mocks.releaseUndo).not.toHaveBeenCalled()
    finish()
    await flushPromises()
    expect(mocks.releaseUndo).toHaveBeenCalledWith('image-chat')
    wrapper.unmount()
  })
  it('keeps the undo of a removed chat after the sidebar closes', async () => {
    const wrapper = await deleteImageChat()
    wrapper.unmount()
    expect(mocks.releaseUndo).not.toHaveBeenCalled()

    const reopened = mount(ChatSidebar, {
      global: {
        stubs: {
          Button: { template: '<button><slot /></button>' },
          Icon: true,
          SearchInput: true,
          DropdownMenu: true,
          ConfirmModal: true,
        },
      },
    })
    await reopened.get('.sidebar-notice button').trigger('click')
    await flushPromises()
    expect(mocks.restoreChatItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'image-chat' })
    )
    reopened.unmount()
  })

  it('keeps undo available after a failed restore and retries without releasing images early', async () => {
    mocks.restoreChatItem.mockRejectedValueOnce(new Error('Unavailable'))
    const wrapper = await deleteImageChat()
    await wrapper.get('.sidebar-notice button').trigger('click')
    await flushPromises()
    expect(wrapper.find('.sidebar-notice').exists()).toBe(true)
    expect(mocks.releaseUndo).not.toHaveBeenCalled()
    await wrapper.get('.sidebar-notice button').trigger('click')
    await flushPromises()
    expect(mocks.restoreChatItem).toHaveBeenCalledTimes(2)
    expect(mocks.releaseUndo).toHaveBeenCalledExactlyOnceWith('image-chat')
    expect(wrapper.find('.sidebar-notice').exists()).toBe(false)
    wrapper.unmount()
  })

  it('deletes an empty chat immediately without confirmation', async () => {
    const item = {
      id: 'empty-chat',
      title: 'Empty chat',
      lastMessageAt: Date.now(),
      messages: [],
    }
    mocks.chatHistory.push(item)
    mocks.deleteChat.mockResolvedValueOnce(item)
    ;(mocks.history as { loadChat: any }).loadChat.mockResolvedValueOnce(item)

    const wrapper = mount(ChatSidebar, {
      global: {
        stubs: {
          Button: { template: '<button><slot /></button>' },
          Icon: true,
          SearchInput: true,
          DropdownMenu: {
            name: 'DropdownMenu',
            props: ['items'],
            template: '<span />',
          },
          ConfirmModal: {
            name: 'ConfirmModal',
            props: ['open'],
            template: '<span />',
          },
        },
      },
    })
    const menu = wrapper.findComponent({ name: 'DropdownMenu' })
    const actions = menu.props('items') as Array<{
      label: string
      action: () => void
    }>
    actions.find((action) => action.label === 'chat.deleteChat')!.action()
    await flushPromises()

    const confirmModal = wrapper.findComponent({ name: 'ConfirmModal' })
    expect(confirmModal.props('open')).toBe(false)
    expect(mocks.deleteChat).toHaveBeenCalledWith('empty-chat')
    wrapper.unmount()
  })

  it('opens project settings and starts a project chat from filtered history', async () => {
    const openWorkspaceDir = vi.fn()
    desktop.backend.handle('open_ai_workspace_location', (args) => {
      openWorkspaceDir(args)
    })
    desktop.backend.handle('list_ai_projects', () => [
      {
        id: 'space:notes',
        name: 'Notes',
        isExternal: true,
        isFolderUnavailable: true,
        targetPath: '/missing/notes',
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'space:docs',
        name: 'Docs',
        isExternal: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    await useAiProfilesStore().loadAll()
    mocks.chatHistory.push(
      {
        id: 'c1',
        title: 'Notes chat',
        lastMessageAt: Date.now(),
        projectId: 'notes',
      },
      {
        id: 'c2',
        title: 'Docs chat',
        lastMessageAt: Date.now() - 1000,
        projectId: 'docs',
      },
      { id: 'c3', title: 'General chat', lastMessageAt: Date.now() - 2000 }
    )
    const profile = {
      id: 'space:writer',
      name: 'Writer',
      memoryMode: 'auto' as const,
      projectPermissions: {
        'space:notes': {
          read: 'allow' as const,
          write: 'deny' as const,
          delete: 'deny' as const,
        },
        'space:docs': {
          read: 'allow' as const,
          write: 'deny' as const,
          delete: 'deny' as const,
        },
      },
      createdAt: 1,
      updatedAt: 1,
    }
    const wrapper = mount(ChatSidebar, {
      props: { profile },
      global: { plugins: [desktop.pinia] },
    })

    await wrapper.get('input[value="projects"]').setValue(true)
    await wrapper
      .get('.profile-files-row button[aria-label="settings.openProfileFolder"]')
      .trigger('click')
    await flushPromises()
    expect(openWorkspaceDir).toHaveBeenCalledWith({
      profileId: 'space:writer',
      workspaceId: undefined,
    })

    const notesRow = wrapper
      .getComponent({ name: 'ChatProfileProjects' })
      .findAll('.profile-projects-list li')
      .find((row) => row.text().includes('Notes'))!
    expect(
      notesRow
        .get('button[aria-label="settings.projectFolderOpen"]')
        .attributes()
    ).toHaveProperty('disabled')
    await notesRow.get('button[title="chat.projectSettings"]').trigger('click')
    expect(goToConfig).toHaveBeenLastCalledWith('ai-project:space:notes')
    const notesMenuItems = notesRow
      .getComponent({ name: 'DropdownMenu' })
      .props('items') as Array<{ label: string; action: () => void }>
    expect(notesMenuItems.map((item) => item.label)).toEqual([
      'chat.openProjectChats',
      'nav.settings',
    ])

    notesMenuItems.find((item) => item.label === 'nav.settings')!.action()
    expect(goToConfig).toHaveBeenCalledWith('ai-project:space:notes')

    notesMenuItems
      .find((item) => item.label === 'chat.openProjectChats')!
      .action()
    await flushPromises()

    expect(wrapper.find('.regular-chats-scroll').exists()).toBe(true)
    expect(wrapper.get('.sidebar-project-filter-name').text()).toBe('Notes')
    expect(wrapper.findAll('.chat-list-item').map((el) => el.text())).toEqual([
      'Notes chatNotes',
    ])
    goToConfig.mockClear()
    const chatMenuItems = wrapper
      .getComponent({ name: 'DropdownMenu' })
      .props('items') as Array<{ label: string; action: () => void }>
    chatMenuItems
      .find((item) => item.label === 'chat.projectSettings')!
      .action()
    expect(goToConfig).toHaveBeenCalledWith('ai-project:space:notes')

    const newChat = wrapper.get('.sidebar-header button')
    expect(newChat.text()).toBe('chat.newProjectChat')
    await newChat.trigger('click')
    expect(mocks.startProjectChat).toHaveBeenCalledWith('space:notes')
    expect(mocks.startNewChat).not.toHaveBeenCalled()
    expect(wrapper.get('.sidebar-project-filter-name').text()).toBe('Notes')

    await wrapper
      .get(
        '.sidebar-project-filter button[aria-label="chat.clearProjectFilter"]'
      )
      .trigger('click')
    expect(wrapper.find('.sidebar-project-filter').exists()).toBe(false)
    expect(wrapper.findAll('.chat-list-item')).toHaveLength(3)
    expect(newChat.text()).toBe('chat.newChat')
    await newChat.trigger('click')
    expect(mocks.startNewChat).toHaveBeenCalledOnce()

    wrapper.unmount()
  })
})

it('refreshes message search when chat history changes without changing the query', async () => {
  vi.useFakeTimers()
  mocks.chatHistory.length = 0
  const history = reactive(mocks.chatHistory)
  history.push({
    id: 'chat',
    title: 'Unrelated title',
    lastMessageAt: Date.now(),
  })
  mocks.searchChats.mockResolvedValue([])
  const wrapper = mount(ChatSidebar, {
    global: {
      stubs: {
        Button: { template: '<button><slot /></button>' },
        Icon: true,
        SearchInput: {
          name: 'SearchInput',
          props: ['modelValue', 'size'],
          emits: ['update:modelValue'],
          template: '<input />',
        },
        DropdownMenu: true,
        ConfirmModal: true,
      },
    },
  })
  await wrapper.get('button[title="chat.searchChats"]').trigger('click')
  wrapper
    .findComponent({ name: 'SearchInput' })
    .vm.$emit('update:modelValue', 'needle')
  await flushPromises()
  await vi.advanceTimersByTimeAsync(200)
  expect(wrapper.find('.chat-list-item').exists()).toBe(false)
  mocks.searchChats.mockResolvedValue(['chat'])
  history[0].lastMessageAt = Date.now() + 1000
  await flushPromises()
  await vi.advanceTimersByTimeAsync(200)
  expect(mocks.searchChats).toHaveBeenLastCalledWith('needle')
  expect(wrapper.get('.chat-list-item').text()).toContain('Unrelated title')
  wrapper.unmount()
  vi.useRealTimers()
})
