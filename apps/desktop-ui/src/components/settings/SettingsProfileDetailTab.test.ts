import { flushPromises, mount } from '@vue/test-utils'
import { type AiProfile, type AiProject } from '@tyco/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

import { createTestSettingsContext } from '../../test/settings-context'
import SettingsProfileDetailTab from './SettingsProfileDetailTab.vue'
import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}))

const toastError = vi.hoisted(() => vi.fn())
vi.mock('../../composables/use-toast', () => ({
  default: () => ({ toastError }),
}))

const profiles = vi.hoisted(() => ({ store: null as unknown }))
vi.mock('../../stores/ai-profiles', () => ({
  useAiProfilesStore: () => profiles.store,
}))
vi.mock('../../stores/secrets', () => ({
  useSecretsStore: () => ({ secrets: {} }),
}))
const profile = (): AiProfile => ({
  id: 'writer',
  name: 'Writer',
  memoryMode: 'auto',
  modelId: 'removed-model',
  projectPermissions: {},
  createdAt: 1,
  updatedAt: 1,
})

function createStore() {
  const state = reactive({
    profiles: [profile()] as AiProfile[],
    projects: [] as AiProject[],
    isLoaded: true,
    profileStorageRevisions: {} as Record<string, number>,
  })
  return Object.assign(state, {
    getProfile: (id: string) => state.profiles.find((item) => item.id === id),
    createProfile: vi.fn(async () => ({ id: 'created' })),
    duplicateProfile: vi.fn(async () => ({ id: 'copy' })),
    updateProfile: vi.fn(async () => {}),
    readSoul: vi.fn(async () => 'Be kind'),
    readSoulWithRevision: vi.fn(async () => ({
      content: 'Be kind',
      revision: 's1',
    })),
    writeSoul: vi.fn(async () => 's2'),
    profileConflicts: {} as Record<string, unknown>,
    resolveProfileConflict: vi.fn(async () => {}),
    refreshProfile: vi.fn(
      async (): Promise<AiProfile | undefined> => undefined
    ),
    openWorkspaceDir: vi.fn(async () => {}),
    countChats: vi.fn(async () => 3),
    deleteProfile: vi.fn(async () => {}),
  })
}

describe('SettingsProfileDetailTab.vue', () => {
  let desktop: TestDesktop

  beforeEach(async () => {
    desktop = await loadFakeDesktop()
  })

  afterEach(() => desktop.dispose())

  let store: ReturnType<typeof createStore>
  let context: ReturnType<typeof createTestSettingsContext>
  beforeEach(() => {
    store = createStore()
    profiles.store = store
    context = createTestSettingsContext()
  })
  afterEach(() => toastError.mockReset())

  const mountTab = (profileId = 'writer') =>
    mount(SettingsProfileDetailTab, {
      props: { profileId },
      global: {
        provide: context.provide,
        stubs: {
          SettingsProfileToolsSection: true,
          SettingsProfileMemorySection: true,
          ConfirmModal: {
            props: ['open', 'message'],
            template:
              '<div v-if="open" class="confirm">{{ message }}<button class="confirm-yes" @click="$emit(\'confirm\')" /></div>',
          },
        },
      },
    })

  const button = (wrapper: ReturnType<typeof mountTab>, label: string) =>
    wrapper
      .findAll('button')
      .find(
        (item) =>
          item.text().includes(label) ||
          item.attributes('aria-label')?.includes(label) ||
          item.attributes('title')?.includes(label)
      )!

  it('shows the profile folder relative to its workspace', () => {
    store.profiles[0]!.id = 'workspace:writer'
    const wrapper = mountTab('workspace:writer')

    expect(wrapper.get('.path-display-text').attributes('title')).toBe(
      'profiles/writer'
    )
  })

  it('creates a command in the library with the attached profile already selected', async () => {
    store.profiles[0]!.id = 'workspace:writer'
    const wrapper = mountTab('workspace:writer')

    await button(wrapper, 'commands.create').trigger('click')

    const command = context.draft.value.commands?.[0]
    expect(command).toMatchObject({
      operationId: 'core.profileTask',
      outputAction: 'insertIntoWindow',
      operationConfig: {
        profileId: 'writer',
        vaultId: 'workspace',
        extraTools: [],
      },
    })
    expect(context.editCommand).toHaveBeenCalledWith(command?.id)
  })

  it('creates a profile and opens it', async () => {
    const wrapper = mountTab('new')
    await wrapper.get('input').setValue('Editor')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    // the folder is made by the app, not typed
    expect(wrapper.findAll('input')).toHaveLength(1)
    expect(store.createProfile).toHaveBeenCalledWith({
      name: 'Editor',
      soul: 'settings.profileDefaultSoul',
      settings: {},
    })
    expect(context.navigate).toHaveBeenCalledWith('ai-profile:created')
  })

  it('gives every project the default access and changes it', async () => {
    store.projects.push(
      {
        id: 'docs',
        name: 'Docs',
        isExternal: false,
        createdAt: 1,
        updatedAt: 1,
      },
      { id: 'site', name: 'Site', isExternal: true, createdAt: 1, updatedAt: 1 }
    )
    store.profiles[0]!.projectPermissions = {
      docs: { read: 'allow', write: 'deny', delete: 'deny' },
    }
    const wrapper = mountTab()
    await flushPromises()
    // the projects decide on the files: there is no switch for them
    expect(
      wrapper
        .findAllComponents({ name: 'FieldSwitch' })
        .some((item) => item.props('label') === 'settings.projectFilesSwitch')
    ).toBe(false)
    expect(wrapper.text()).not.toContain('chatTools.files.group')
    const list = wrapper.findComponent({ name: 'SettingsAccessList' })
    expect(list.props('entries')).toEqual([
      expect.objectContaining({ id: 'docs', level: 'read' }),
      expect.objectContaining({ id: 'site', level: 'readWrite' }),
    ])
    expect(list.props('candidates')).toEqual([])
    await list.vm.$emit('change', 'site', undefined)
    expect(store.updateProfile).not.toHaveBeenCalled()
    expect(wrapper.find('.confirm').text()).toContain(
      'settings.disconnectProfileProjectConfirm'
    )
    await wrapper.find('.confirm-yes').trigger('click')
    await flushPromises()
    expect(store.updateProfile).toHaveBeenLastCalledWith(
      'writer',
      {
        projectPermissions: {
          docs: { read: 'allow', write: 'deny', delete: 'deny' },
          site: { read: 'deny', write: 'deny', delete: 'deny' },
        },
      },
      undefined
    )
    await list.vm.$emit('open', 'docs')
    expect(context.navigate).toHaveBeenCalledWith('ai-project:docs')
  })

  it('shows the folder of an existing profile', async () => {
    const wrapper = mountTab()
    await flushPromises()
    expect(wrapper.text()).toContain('profiles/writer')
  })

  it('reports a failed creation', async () => {
    store.createProfile.mockRejectedValueOnce(new Error('Disk full'))
    const wrapper = mountTab('new')
    await wrapper.get('input').setValue('Editor')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(toastError).toHaveBeenCalledWith(new Error('Disk full'))
    expect(context.navigate).not.toHaveBeenCalled()
  })

  it('leaves the tool step limit to the LLM settings', async () => {
    const wrapper = mountTab()
    await flushPromises()
    expect(wrapper.find('input[type="number"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('settings.showAdvanced')
  })

  it('opens the profile folder and reports failures', async () => {
    store.openWorkspaceDir.mockRejectedValueOnce(new Error('No folder'))
    const wrapper = mountTab()
    await flushPromises()
    await button(wrapper, 'settings.openProfileFolder').trigger('click')
    await flushPromises()
    expect(store.openWorkspaceDir).toHaveBeenCalledWith('writer')
    expect(toastError).toHaveBeenCalledWith(new Error('No folder'))
  })

  it('rereads the profile when the window comes back', async () => {
    mountTab()
    await flushPromises()
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(store.refreshProfile).toHaveBeenCalledWith('writer')
  })

  it('refreshes a clean SOUL field on a storage event without a profile revision change', async () => {
    const wrapper = mountTab()
    await flushPromises()
    store.refreshProfile.mockImplementation(async () => store.profiles[0])
    store.readSoulWithRevision.mockResolvedValue({
      content: 'Remote instructions',
      revision: 's2',
    })
    store.profileStorageRevisions.writer = 1
    await flushPromises()
    expect(
      wrapper.findComponent({ name: 'FieldPromptTextArea' }).props('modelValue')
    ).toBe('Remote instructions')
    expect(store.writeSoul).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('tells when the profile does not exist', () => {
    const wrapper = mountTab('missing')
    expect(wrapper.text()).toContain('settings.profileNotFound')
  })
})
