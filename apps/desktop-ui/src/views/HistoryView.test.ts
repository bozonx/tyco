import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import HistoryView from './HistoryView.vue'
import { useHistoryStore } from '../stores/history'
import { loadFakeDesktop, type TestDesktop } from '../test/install-fake-desktop'

const mockToEditor = vi.fn()
vi.mock('../navigation', () => ({
  appNavigation: { goToEditor: () => mockToEditor() },
}))
vi.mock('../composables/use-editor-navigation', () => ({
  useEditorNavigation: () => ({ toEditor: mockToEditor }),
}))

const mockCopyText = vi.fn()
vi.mock('../composables/use-copy-text', () => ({
  useCopyText: () => mockCopyText,
}))

vi.mock('../composables/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key,
    te: () => false,
    locale: { value: 'en-US' },
  }),
}))

describe('HistoryView.vue', () => {
  let desktop: TestDesktop

  beforeEach(async () => {
    vi.clearAllMocks()
    desktop = await loadFakeDesktop()
    desktop.setUserConfig({ isInDevelopment: true })
  })

  afterEach(() => desktop.dispose())

  it('restores the removed entry when the user presses Undo', async () => {
    const item = {
      id: 'draft',
      text: 'Draft text',
      kind: 'draft' as const,
      createdAt: 1,
    }
    desktop.backend.history = [item]
    const wrapper = mount(HistoryView, {
      global: {
        plugins: [desktop.pinia],
        stubs: {
          HistoryList: {
            props: ['items'],
            emits: ['action'],
            template: `<div><button v-for="item in items" :key="item.id"
              @click="$emit('action', 'remove', item)">{{ item.value }}</button>
              <slot name="notice" /></div>`,
          },
        },
      },
    })
    await flushPromises()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(desktop.backend.history).toEqual([])
    await wrapper.get('.history-notice button').trigger('click')
    await flushPromises()
    expect(desktop.backend.history).toEqual([item])
  })

  it('keeps history accessible when development mode is disabled', () => {
    desktop.setUserConfig({ isInDevelopment: undefined })
    vi.spyOn(useHistoryStore(), 'loadEditorHistory').mockResolvedValue()
    mount(HistoryView, { global: { stubs: { HistoryList: true } } })
    expect(mockToEditor).not.toHaveBeenCalled()
  })

  it('loads editor history on mount and displays items', async () => {
    const historyStore = useHistoryStore()
    vi.spyOn(historyStore, 'loadEditorHistory').mockImplementation(async () => {
      historyStore.editorHistory = [
        {
          id: 'item-1',
          kind: 'source',
          operation: 'correction',
          text: 'Source text',
          result: 'Result text',
          createdAt: Date.now(),
        } as any,
      ]
    })

    const wrapper = mount(HistoryView, {
      global: {
        stubs: {
          Icon: true,
          Button: true,
          SearchInput: {
            methods: { focus: () => {} },
            template: '<div class="search-input-stub" />',
          },
          HistoryList: {
            props: ['items'],
            template:
              '<div class="history-list-stub"><div v-for="item in items" :key="item.id" class="item">{{ item.value }}</div></div>',
          },
        },
      },
    })

    await flushPromises()

    expect(historyStore.loadEditorHistory).toHaveBeenCalledOnce()
    expect(wrapper.findAll('.item')).toHaveLength(1)
    expect(wrapper.text()).toContain('Result text')
  })

  it('shows error banner when loading history fails and retries on click', async () => {
    const historyStore = useHistoryStore()
    const loadSpy = vi
      .spyOn(historyStore, 'loadEditorHistory')
      .mockRejectedValueOnce(new Error('Load failed'))
      .mockResolvedValueOnce(undefined)

    const wrapper = mount(HistoryView, {
      global: {
        stubs: {
          Icon: true,
          SearchInput: true,
          HistoryList: {
            template: '<div class="list-stub"><slot name="notice" /></div>',
          },
          Button: { template: '<button class="btn-stub"><slot /></button>' },
        },
      },
    })

    await flushPromises()

    expect(wrapper.find('.history-notice.is-error').exists()).toBe(true)
    expect(wrapper.text()).toContain('history.loadFailed')

    const retryBtn = wrapper.find('.history-notice.is-error button')
    await retryBtn.trigger('click')
    await flushPromises()

    expect(loadSpy).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.history-notice.is-error').exists()).toBe(false)
  })

  it('handles item action toEditor and navigates', async () => {
    const historyStore = useHistoryStore()
    historyStore.editorHistory = [
      {
        id: 'item-1',
        kind: 'draft',
        text: 'Source text',
        createdAt: Date.now(),
      } as any,
    ]
    vi.spyOn(historyStore, 'loadEditorHistory').mockResolvedValue()

    let capturedHandler!: (actionId: string, item: any) => void

    mount(HistoryView, {
      global: {
        stubs: {
          Icon: true,
          Button: true,
          SearchInput: true,
          HistoryList: {
            props: ['items'],
            setup(_props, { emit }) {
              capturedHandler = (actionId, item) =>
                emit('action', actionId, item)
              return () => null
            },
          },
        },
      },
    })

    await flushPromises()

    capturedHandler('toEditor', { id: 'item-1', value: 'Saved favorite' })
    expect(mockToEditor).toHaveBeenCalledWith('Saved favorite')
  })

  it('handles copy action on history item', async () => {
    const historyStore = useHistoryStore()
    historyStore.editorHistory = []
    vi.spyOn(historyStore, 'loadEditorHistory').mockResolvedValue()

    let capturedHandler!: (actionId: string, item: any) => void

    mount(HistoryView, {
      global: {
        stubs: {
          Icon: true,
          Button: true,
          SearchInput: true,
          HistoryList: {
            setup(_props, { emit }) {
              capturedHandler = (actionId, item) =>
                emit('action', actionId, item)
              return () => null
            },
          },
        },
      },
    })

    await flushPromises()

    capturedHandler('copy', { id: 'item-1', value: 'Text to copy' })
    expect(mockCopyText).toHaveBeenCalledWith('Text to copy')
  })

  it('tells that new entries are kept until the app quits', async () => {
    const historyStore = useHistoryStore()
    vi.spyOn(historyStore, 'loadEditorHistory').mockResolvedValue()

    const { editor } = desktop.backend.userConfig
    desktop.setUserConfig({
      editor: { ...editor, history: { ...editor.history, storage: 'session' } },
    })

    const wrapper = mount(HistoryView, {
      global: {
        stubs: {
          Icon: true,
          Button: true,
          SearchInput: true,
          HistoryList: {
            template: '<div class="list-stub"><slot name="notice" /></div>',
          },
        },
      },
    })

    await flushPromises()
    expect(wrapper.text()).toContain('history.sessionOnly')
  })

  it('names the plugin of an entry and opens the chat of a quick request', async () => {
    desktop.backend.handle('open_main_chat', () => undefined)
    const historyStore = useHistoryStore()
    vi.spyOn(historyStore, 'loadEditorHistory').mockImplementation(async () => {
      historyStore.editorHistory = [
        {
          id: 'note',
          kind: 'output',
          text: 'Saved note',
          createdAt: 1,
          origin: 'plugin',
          pluginId: 'example.gone',
        },
        {
          id: 'answer',
          kind: 'output',
          text: 'Answered',
          createdAt: 1,
          origin: 'quickAiRequest',
          chatId: 'chat-7',
          profileId: 'work',
        },
      ]
    })
    let items: any[] = []
    let actions: any[] = []
    let emitAction!: (actionId: string, item: any) => void
    mount(HistoryView, {
      global: {
        stubs: {
          SearchInput: true,
          HistoryList: {
            props: ['items', 'actions'],
            setup(props: any, { emit }) {
              emitAction = (actionId, item) => emit('action', actionId, item)
              return () => {
                items = props.items
                actions = props.actions
                return null
              }
            },
          },
        },
      },
    })
    await flushPromises()

    // a removed plugin is named by its id
    expect(items[0].meta.label).toBe('history.kindPlugin · example.gone')
    const openChat = actions.find((action) => action.id === 'openChat')
    expect(openChat.isVisible(items[0])).toBe(false)
    expect(openChat.isVisible(items[1])).toBe(true)

    emitAction('openChat', items[1])
    await flushPromises()
    expect(desktop.backend.callsOf('open_main_chat')).toEqual([
      expect.objectContaining({ chatId: 'chat-7', profileId: 'work' }),
    ])
  })

  it('keeps the commands filter for saved runs after development mode is disabled', async () => {
    desktop.backend.history = [
      { id: 'answer', kind: 'output', text: 'Answer', createdAt: 1 },
      {
        id: 'run',
        kind: 'output',
        origin: 'commandRun',
        text: 'Command result',
        createdAt: 2,
      },
    ]
    const wrapper = mount(HistoryView, {
      global: {
        stubs: {
          HistoryList: {
            props: ['items'],
            emits: ['action'],
            template: `<div><slot name="search" />
              <button v-for="item in items" :key="item.id"
                @click="$emit('action', 'remove', item)">{{ item.value }}</button>
              </div>`,
          },
        },
      },
    })
    await flushPromises()

    const categories = () =>
      wrapper
        .findAll('input[type="radio"]')
        .map((radio) => radio.attributes('value'))
    expect(categories()).toEqual(['all', 'commands'])
    await wrapper.get('input[value="commands"]').setValue(true)
    expect(wrapper.text()).toContain('Command result')
    expect(wrapper.text()).not.toContain('Answer')

    desktop.setUserConfig({ isInDevelopment: false })
    await flushPromises()
    expect(categories()).toEqual(['all', 'commands'])
    expect(wrapper.text()).toContain('Command result')
    expect(wrapper.text()).not.toContain('Answer')

    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(categories()).toEqual([])
    expect(wrapper.text()).toContain('Answer')
  })

  it('opens filtered by the origin of the activation', async () => {
    const historyStore = useHistoryStore()
    vi.spyOn(historyStore, 'loadEditorHistory').mockImplementation(async () => {
      historyStore.editorHistory = [
        {
          id: 'a',
          kind: 'draft',
          text: 'Typed',
          createdAt: 1,
          origin: 'quickInput',
        },
        {
          id: 'b',
          kind: 'draft',
          text: 'Dictated',
          createdAt: 1,
          origin: 'voice',
        },
        {
          id: 'c',
          kind: 'output',
          text: 'Answered',
          createdAt: 1,
          origin: 'quickAiRequest',
        },
      ]
    })
    desktop.setState({
      mode: 'history',
      activationId: 5,
      historyOrigin: 'quickInput',
    })
    const wrapper = mount(HistoryView, {
      global: {
        stubs: {
          SearchInput: true,
          HistoryList: {
            props: ['items', 'isFiltered'],
            template:
              '<div><div v-for="item in items" :key="item.id" class="item">{{ item.value }}</div><span class="filtered">{{ isFiltered }}</span></div>',
          },
        },
      },
    })
    await flushPromises()
    // typed and dictated text share the input filter
    expect(wrapper.findAll('.item').map((item) => item.text())).toEqual([
      'Typed',
      'Dictated',
    ])
    expect(wrapper.find('.filtered').text()).toBe('true')

    desktop.setState({ activationId: 6, historyOrigin: null })
    await flushPromises()
    expect(wrapper.findAll('.item')).toHaveLength(3)
    expect(wrapper.find('.filtered').text()).toBe('false')
  })
})
