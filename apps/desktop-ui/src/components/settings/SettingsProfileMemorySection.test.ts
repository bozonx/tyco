import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_USER_CONFIG,
  type AiProfile,
  type ProfileMemoryJournalEntry,
  type ProfileMemoryTopic,
  type UserConfig,
} from '@tyco/shared'

import SettingsProfileMemorySection from './SettingsProfileMemorySection.vue'
import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'

const mocks = vi.hoisted(() => ({
  listMemoryTopics: vi.fn().mockResolvedValue([]),
  readMemory: vi.fn(),
  deleteMemoryFile: vi.fn(),
  listMemoryJournal: vi.fn().mockResolvedValue([]),
  listMemoryChanges: vi.fn().mockResolvedValue([]),
  openMemoryJournal: vi.fn(),
  runLlm: vi.fn(),
  toastKey: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('../../stores/llm', () => ({
  useLlmStore: () => ({ client: { run: mocks.runLlm } }),
}))

vi.mock('../../stores/secrets', () => ({
  useSecretsStore: () => ({ secrets: {} }),
}))

vi.mock('../../composables/use-toast', () => ({
  default: () => ({ toastKey: mocks.toastKey, toastError: mocks.toastError }),
}))

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({
    locale: { value: 'en-US' },
    t: (key: string, params?: Record<string, string>) => {
      if (params?.tokens) return `${key}:${params.tokens}`
      if (params?.file) return `${key}:${params.file}`
      return key
    },
  }),
}))

const baseProfile: AiProfile = {
  id: 'test-profile',
  name: 'Test Profile',
  memoryMode: 'auto',
  projectPermissions: {},
  createdAt: 1000,
  updatedAt: 1000,
}

describe('SettingsProfileMemorySection', () => {
  let desktop: TestDesktop

  beforeEach(async () => {
    const userConfig = structuredClone(DEFAULT_USER_CONFIG) as UserConfig
    userConfig.llm.providers = [
      {
        id: 'ollama',
        type: 'ollama',
        name: 'Local',
        baseUrl: 'http://localhost:11434/v1',
      },
    ] as UserConfig['llm']['providers']
    userConfig.llm.models = [
      { id: 'fallback-model', providerId: 'ollama', providerModelId: 'm1' },
    ] as UserConfig['llm']['models']
    desktop = await loadFakeDesktop({ userConfig })
    const backend = desktop.backend
    backend.handle('list_ai_profile_memory_topics', ({ profileId }) =>
      mocks.listMemoryTopics(profileId)
    )
    backend.handle('peek_ai_profile_memory', ({ profileId, file }) =>
      mocks.readMemory(profileId, file)
    )
    backend.handle('delete_ai_profile_memory_file', ({ profileId, file }) =>
      mocks.deleteMemoryFile(profileId, file)
    )
    backend.handle('list_ai_profile_memory_journal', ({ profileId }) =>
      mocks.listMemoryJournal(profileId)
    )
    backend.handle('list_ai_profile_memory_changes', ({ profileId, limit }) =>
      mocks.listMemoryChanges(profileId, limit)
    )
    backend.handle('open_ai_profile_memory_journal', ({ profileId, file }) =>
      mocks.openMemoryJournal(profileId, file)
    )
  })

  afterEach(() => desktop.dispose())

  it('renders disabled notice when memoryMode is off', () => {
    const wrapper = mount(SettingsProfileMemorySection, {
      props: { profile: { ...baseProfile, memoryMode: 'off' } },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          SettingsSection: { template: '<div><slot /></div>' },
          FieldRow: { template: '<div><slot /></div>' },
          FieldSelect: true,
          InlineNotice: {
            props: ['message'],
            template: '<div class="notice">{{ message }}</div>',
          },
          Button: true,
        },
      },
    })

    expect(wrapper.find('.notice').text()).toBe(
      'settings.profileMemoryDisabledNotice'
    )
  })

  it('loads and lists memory topics', async () => {
    const topics: ProfileMemoryTopic[] = [
      {
        file: 'core.md',
        title: 'Core facts',
        bytes: 120,
        characters: 120,
        updatedAt: 1000,
      },
      {
        file: 'preferences.md',
        title: 'User style',
        bytes: 400,
        characters: 400,
        updatedAt: 1000,
      },
    ]
    mocks.listMemoryTopics.mockResolvedValue(topics)

    const wrapper = mount(SettingsProfileMemorySection, {
      props: { profile: baseProfile },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          SettingsSection: { template: '<div><slot /></div>' },
          FieldRow: { template: '<div><slot /></div>' },
          FieldSelect: true,
          SettingsEntityItem: {
            props: ['title', 'description'],
            template: `
              <div class="entity-item">
                <span class="title">{{ title }}</span>
                <span class="desc">{{ description }}</span>
                <slot name="actions" />
              </div>
            `,
          },
          Badge: true,
          IconButton: true,
          Button: true,
          BaseDialog: true,
          ConfirmModal: true,
          Diff: true,
        },
      },
    })

    await vi.waitFor(() => {
      expect(wrapper.findAll('.entity-item')).toHaveLength(2)
    })

    expect(wrapper.text()).toContain('core.md (Core facts)')
    expect(wrapper.text()).toContain('preferences.md — User style')
  })

  /**
   * Buttons with their text, the files of the changes, a menu of its items; a
   * click falls through to the button, as it does to the real one
   */
  const journalStubs = {
    SettingsSection: { template: '<div><slot /></div>' },
    FieldRow: { template: '<div><slot /></div>' },
    FieldSelect: true,
    InfoPopover: true,
    StateMessage: true,
    AppIcon: true,
    SettingsEntityItem: {
      props: ['title', 'description'],
      template:
        '<div class="entity-item">{{ title }}<slot name="actions" /></div>',
    },
    IconButton: true,
    Button: { template: '<button class="text-btn"><slot /></button>' },
    Badge: { template: '<button class="file-chip"><slot /></button>' },
    DropdownMenu: {
      props: ['items'],
      template: `
        <div class="journal-menu">
          <button v-for="item in items" :key="item.label" class="journal-item" @click="item.action()">
            {{ item.label }}
          </button>
        </div>
      `,
    },
    BaseDialog: true,
    ConfirmModal: true,
  }

  const change = (
    patch: Partial<ProfileMemoryJournalEntry>
  ): ProfileMemoryJournalEntry => ({
    journalFile: '2026-11_desk.log',
    timestampMs: Date.parse('2026-11-28T10:00:00Z'),
    kind: 'add',
    file: 'core.md',
    added: [],
    removed: [],
    ...patch,
  })

  it('opens the only journal file in the text editor', async () => {
    mocks.listMemoryTopics.mockResolvedValueOnce([])
    mocks.listMemoryJournal.mockResolvedValueOnce([
      { file: '2026-11_desk.log', bytes: 2048, updatedAt: 1_700_000_000 },
    ])
    const wrapper = mount(SettingsProfileMemorySection, {
      props: { profile: baseProfile },
      global: { plugins: [desktop.pinia], stubs: journalStubs },
    })

    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('memoryJournal.openJournal')
    })
    const open = wrapper
      .findAll('.text-btn')
      .find((button) => button.text() === 'memoryJournal.openJournal')!
    await open.trigger('click')
    expect(mocks.openMemoryJournal).toHaveBeenCalledWith(
      'test-profile',
      '2026-11_desk.log'
    )
  })

  it('names each journal file by its month and device in a menu', async () => {
    mocks.listMemoryTopics.mockResolvedValueOnce([])
    mocks.listMemoryJournal.mockResolvedValueOnce([
      { file: '2026-11_desk.log', bytes: 10, updatedAt: 2 },
      { file: '2026-10_laptop.log', bytes: 10, updatedAt: 1 },
    ])
    const wrapper = mount(SettingsProfileMemorySection, {
      props: { profile: baseProfile },
      global: { plugins: [desktop.pinia], stubs: journalStubs },
    })

    await vi.waitFor(() => {
      expect(wrapper.findAll('.journal-item')).toHaveLength(2)
    })
    expect(wrapper.find('.journal-item').text()).toBe('November 2026 · desk')
    await wrapper.findAll('.journal-item')[1].trigger('click')
    expect(mocks.openMemoryJournal).toHaveBeenCalledWith(
      'test-profile',
      '2026-10_laptop.log'
    )
  })

  it('shows the latest changes and filters them by a file', async () => {
    mocks.listMemoryTopics.mockResolvedValueOnce([])
    mocks.listMemoryChanges.mockResolvedValueOnce([
      change({ added: ['- Prefers tea'] }),
      change({ file: 'tools.md', added: ['- Uses pnpm'], timestampMs: 1 }),
    ])
    const wrapper = mount(SettingsProfileMemorySection, {
      props: { profile: baseProfile },
      global: { plugins: [desktop.pinia], stubs: journalStubs },
    })

    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('Uses pnpm')
    })
    expect(mocks.listMemoryChanges).toHaveBeenCalledWith('test-profile', 50)
    expect(wrapper.text()).toContain('Prefers tea')

    await wrapper.find('.file-chip').trigger('click')
    expect(wrapper.text()).toContain('Prefers tea')
    expect(wrapper.text()).not.toContain('Uses pnpm')

    const showAll = wrapper
      .findAll('.text-btn')
      .find((button) => button.text() === 'memoryJournal.showAllFiles')!
    await showAll.trigger('click')
    expect(wrapper.text()).toContain('Uses pnpm')
  })

  it('opens the file another page asked for', async () => {
    mocks.readMemory.mockResolvedValue('Core text')
    mocks.listMemoryTopics.mockResolvedValueOnce([])
    const wrapper = mount(SettingsProfileMemorySection, {
      props: {
        profile: baseProfile,
        focus: { section: 'memory', file: 'core.md' },
      },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          ...journalStubs,
          FullTextEditorDialog: {
            props: ['open', 'title', 'modelValue'],
            template:
              '<div v-if="open" class="full-editor">{{ title }}: {{ modelValue }}</div>',
          },
        },
      },
    })

    await vi.waitFor(() => {
      expect(wrapper.find('.full-editor').text()).toBe('core.md: Core text')
    })
    expect(mocks.readMemory).toHaveBeenCalledWith('test-profile', 'core.md')
  })

  it('opens FullTextEditorDialog when edit button is clicked', async () => {
    mocks.readMemory.mockResolvedValue('Current core facts content')
    const topics: ProfileMemoryTopic[] = [
      {
        file: 'core.md',
        title: 'Core facts',
        bytes: 100,
        characters: 100,
        updatedAt: 1000,
      },
    ]
    mocks.listMemoryTopics.mockResolvedValueOnce(topics)

    const wrapper = mount(SettingsProfileMemorySection, {
      props: { profile: baseProfile },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          SettingsSection: { template: '<div><slot /></div>' },
          FieldRow: { template: '<div><slot /></div>' },
          FieldSelect: true,
          SettingsEntityItem: {
            template: `
              <div class="entity-item">
                <slot name="actions" />
              </div>
            `,
          },
          IconButton: {
            props: ['icon'],
            template: '<button class="icon-btn" :data-icon="icon" />',
          },
          FullTextEditorDialog: {
            props: ['open', 'title', 'modelValue', 'model-value'],
            template:
              '<div v-if="open" class="full-editor">{{ title }}: {{ modelValue ?? $attrs["model-value"] }}</div>',
          },
          BaseDialog: true,
          ConfirmModal: true,
          Diff: true,
        },
      },
    })

    await vi.waitFor(() => {
      expect(wrapper.findAll('.icon-btn')).toHaveLength(3)
    })

    const editBtn = wrapper.find('[data-icon="mdi:square-edit-outline"]')
    await editBtn.trigger('click')

    await vi.waitFor(() => {
      expect(wrapper.find('.full-editor').exists()).toBe(true)
      expect(wrapper.find('.full-editor').text()).toContain(
        'core.md: Current core facts content'
      )
    })
  })

  it('emits update:memoryMode when mode changes', () => {
    const wrapper = mount(SettingsProfileMemorySection, {
      props: { profile: baseProfile },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          SettingsSection: { template: '<div><slot /></div>' },
          FieldRow: { template: '<div><slot /></div>' },
          FieldSelect: {
            props: ['modelValue', 'options'],
            template: `
              <select :value="modelValue" @change="$emit('update:modelValue', $event.target.value)">
                <option value="auto">auto</option>
                <option value="read-only">read-only</option>
              </select>
            `,
          },
          Button: true,
          BaseDialog: true,
          ConfirmModal: true,
        },
      },
    })

    const select = wrapper.find('select')
    select.setValue('read-only')

    expect(wrapper.emitted('update:memoryMode')?.[0]).toEqual(['read-only'])
  })

  it('deletes one memory file after a confirmation', async () => {
    mocks.listMemoryTopics.mockResolvedValue([
      {
        file: 'core.md',
        title: 'Core',
        bytes: 10,
        characters: 10,
        updatedAt: 1000,
      },
      {
        file: 'health.md',
        title: 'Health',
        bytes: 10,
        characters: 10,
        updatedAt: 1000,
      },
    ])

    const wrapper = mount(SettingsProfileMemorySection, {
      props: { profile: baseProfile },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          SettingsSection: { template: '<div><slot /></div>' },
          FieldRow: { template: '<div><slot /></div>' },
          FieldSelect: true,
          SettingsEntityItem: {
            template: '<div class="entity-item"><slot name="actions" /></div>',
          },
          Badge: true,
          IconButton: {
            props: ['icon', 'disabled'],
            template:
              '<button class="icon-btn" :data-icon="icon" :disabled="disabled" @click="$emit(\'click\')"></button>',
          },
          ConfirmModal: {
            props: ['open', 'message'],
            template:
              '<div v-if="open" class="confirm-modal">{{ message }}<button class="confirm" @click="$emit(\'confirm\')">OK</button></div>',
          },
          BaseDialog: true,
          Diff: true,
        },
      },
    })

    await vi.waitFor(() => {
      expect(wrapper.findAll('.entity-item')).toHaveLength(2)
    })
    // there is no button that clears the whole memory at once
    expect(wrapper.text()).not.toContain('settings.profileMemoryClear')
    const deleteButtons = wrapper.findAll('[data-icon="mdi:trash-can-outline"]')
    await deleteButtons[1]!.trigger('click')
    expect(mocks.deleteMemoryFile).not.toHaveBeenCalled()
    expect(wrapper.find('.confirm-modal').text()).toContain(
      'settings.profileMemoryDeleteConfirm:health.md'
    )

    await wrapper.find('.confirm').trigger('click')
    expect(mocks.deleteMemoryFile).toHaveBeenCalledWith(
      'test-profile',
      'health.md'
    )
  })

  it('compacts memory using fallback model when profile.modelId is undefined', async () => {
    mocks.listMemoryTopics.mockResolvedValue([
      {
        file: 'core.md',
        title: 'Core',
        bytes: 100,
        characters: 100,
        updatedAt: 1000,
      },
    ])
    mocks.readMemory.mockResolvedValue('# Core\n- Fact 1\n- Fact 1\n')
    mocks.runLlm.mockResolvedValue('# Core\n- Fact 1\n')
    desktop.backend.handle('save_compacted_ai_profile_memory', () => undefined)

    const wrapper = mount(SettingsProfileMemorySection, {
      props: { profile: { ...baseProfile, modelId: undefined } },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          SettingsSection: { template: '<div><slot /></div>' },
          FieldRow: { template: '<div><slot /></div>' },
          FieldSelect: true,
          SettingsEntityItem: {
            template: '<div><slot name="actions" /></div>',
          },
          Badge: true,
          IconButton: {
            props: ['disabled'],
            template:
              '<button class="icon-btn" :disabled="disabled" @click="$emit(\'click\')"></button>',
          },
          BaseDialog: {
            props: ['open'],
            template: '<div v-if="open"><slot /></div>',
          },
          ConfirmModal: {
            props: ['open'],
            template:
              '<div v-if="open" class="confirm-modal"><button class="confirm" @click="$emit(\'confirm\')">OK</button></div>',
          },
          Diff: true,
        },
      },
    })

    await vi.waitFor(() => {
      expect(wrapper.findAll('.icon-btn').length).toBeGreaterThan(0)
    })

    const compactBtn = wrapper.findAll('.icon-btn')[0]
    await compactBtn.trigger('click')
    // the model runs only once the user confirms
    expect(mocks.runLlm).not.toHaveBeenCalled()
    await wrapper.find('.confirm').trigger('click')

    await vi.waitFor(() =>
      expect(mocks.runLlm).toHaveBeenCalledWith(
        'chat',
        expect.anything(),
        expect.objectContaining({ modelId: 'fallback-model' })
      )
    )
    const apply = () =>
      wrapper
        .findAll('button')
        .find((button) =>
          button.text().includes('settings.profileMemoryApplyCompact')
        )
    await vi.waitFor(() => expect(apply()).toBeDefined())
    expect(desktop.backend.callsOf('save_compacted_ai_profile_memory')).toEqual(
      []
    )
    await apply()!.trigger('click')
    await vi.waitFor(() => {
      expect(
        desktop.backend.callsOf('save_compacted_ai_profile_memory')
      ).toEqual([
        {
          profileId: baseProfile.id,
          file: 'core.md',
          content: expect.stringContaining('- Fact 1'),
          expectedContent: '# Core\n- Fact 1\n- Fact 1\n',
        },
      ])
    })
  })
})
