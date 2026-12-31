import { flushPromises, mount } from '@vue/test-utils'
import { type AiProfile, type AiProject, DESKTOP_EVENTS } from '@tyco/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import { FakeDesktopError } from '../../test/fake-desktop-backend'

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

describe('SettingsProfileDetailTab.vue', () => {
  let desktop: TestDesktop
  let stored: AiProfile
  let projects: AiProject[]
  let context: ReturnType<typeof createTestSettingsContext>

  beforeEach(async () => {
    desktop = await loadFakeDesktop()
    stored = profile()
    projects = []
    desktop.backend.handle('list_ai_profiles', () => [stored])
    desktop.backend.handle('list_ai_projects', () => projects)
    desktop.backend.handle('get_ai_profile', () => stored)
    desktop.backend.handle('read_ai_profile_soul', () => ({
      content: 'Be kind',
      revision: 's1',
    }))
    desktop.backend.handle('create_ai_profile', () => 'r1')
    desktop.backend.handle('save_ai_profile', ({ profile }) => {
      stored = profile
      return 'r2'
    })
    await useAiProfilesStore().loadAll()
    desktop.backend.calls.length = 0
    context = createTestSettingsContext()
  })

  afterEach(() => {
    desktop.dispose()
    toastError.mockReset()
  })

  const mountTab = (profileId = 'writer') =>
    mount(SettingsProfileDetailTab, {
      props: { profileId },
      global: {
        provide: context.provide,
        plugins: [desktop.pinia],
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

  it('shows the profile folder relative to its workspace', async () => {
    stored.id = 'workspace:writer'
    await useAiProfilesStore().loadAll()
    const wrapper = mountTab('workspace:writer')

    expect(wrapper.get('.path-display-text').attributes('title')).toBe(
      'profiles/writer'
    )
  })

  it('links to the command library from the chat commands section', async () => {
    const wrapper = mountTab()

    expect(wrapper.text()).toContain('chatTools.commands.profileGroup')
    expect(wrapper.text()).not.toContain('commands.create')
    await button(wrapper, 'chatTools.commands.openSettings').trigger('click')
    expect(context.navigate).toHaveBeenCalledWith('commands')
  })

  it('creates a profile and opens it', async () => {
    const wrapper = mountTab('new')
    await wrapper.get('input').setValue('Editor')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    // the folder is made by the app, not typed
    expect(wrapper.findAll('input')).toHaveLength(1)
    const [created] = desktop.backend.callsOf('create_ai_profile')
    expect(created).toMatchObject({
      profile: { name: 'Editor', projectPermissions: {} },
      soul: 'settings.profileDefaultSoul',
    })
    expect(context.navigate).toHaveBeenCalledWith(
      `ai-profile:${created!.profile.id}`
    )
  })

  it('shows explicit connections and removes the permission on disconnect', async () => {
    projects.push(
      {
        id: 'docs',
        name: 'Docs',
        isExternal: false,
        createdAt: 1,
        updatedAt: 1,
      },
      { id: 'site', name: 'Site', isExternal: true, createdAt: 1, updatedAt: 1 }
    )
    stored.projectPermissions = {
      docs: { read: 'allow', write: 'deny', delete: 'deny' },
    }
    await useAiProfilesStore().loadAll()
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
    ])
    expect(list.props('candidates')).toEqual([
      expect.objectContaining({ id: 'site' }),
    ])
    await list.vm.$emit('change', 'docs', undefined)
    expect(desktop.backend.callsOf('save_ai_profile')).toEqual([])
    expect(wrapper.find('.confirm').text()).toContain(
      'settings.disconnectProfileProjectConfirm'
    )
    await wrapper.find('.confirm-yes').trigger('click')
    await flushPromises()
    expect(stored.projectPermissions).toEqual({})
    expect(desktop.backend.callsOf('save_ai_profile')).toHaveLength(1)
    await list.vm.$emit('open', 'docs')
    expect(context.navigate).toHaveBeenCalledWith('ai-project:docs')
  })

  it('shows the folder of an existing profile', async () => {
    const wrapper = mountTab()
    await flushPromises()
    expect(wrapper.text()).toContain('profiles/writer')
  })

  it('reports a failed creation', async () => {
    desktop.backend.handle('create_ai_profile', () => {
      throw new FakeDesktopError({ code: 'ioError', message: 'Disk full' })
    })
    const wrapper = mountTab('new')
    await wrapper.get('input').setValue('Editor')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(toastError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Disk full' })
    )
    expect(context.navigate).not.toHaveBeenCalled()
  })

  it('leaves the tool step limit to the LLM settings', async () => {
    const wrapper = mountTab()
    await flushPromises()
    expect(wrapper.find('input[type="number"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('settings.showAdvanced')
  })

  it('opens the profile folder and reports failures', async () => {
    desktop.backend.handle('open_ai_workspace_location', () => {
      throw new FakeDesktopError({ code: 'ioError', message: 'No folder' })
    })
    const wrapper = mountTab()
    await flushPromises()
    await button(wrapper, 'settings.openProfileFolder').trigger('click')
    await flushPromises()
    expect(desktop.backend.callsOf('open_ai_workspace_location')).toEqual([
      { profileId: 'writer' },
    ])
    expect(toastError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'No folder' })
    )
  })

  it('rereads the profile when the window comes back', async () => {
    mountTab()
    await flushPromises()
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(desktop.backend.callsOf('get_ai_profile')).toContainEqual({
      id: 'writer',
    })
  })

  it('refreshes a clean SOUL field on a storage event without a profile revision change', async () => {
    const wrapper = mountTab()
    await flushPromises()
    desktop.backend.handle('read_ai_profile_soul', () => ({
      content: 'Remote instructions',
      revision: 's2',
    }))
    await desktop.emit(DESKTOP_EVENTS.STORAGE_CHANGED, {
      paths: [],
      workspaceChanges: [{ workspaceId: '', path: 'profiles/writer/SOUL.md' }],
    })
    await flushPromises()
    expect(
      wrapper.findComponent({ name: 'FieldPromptTextArea' }).props('modelValue')
    ).toBe('Remote instructions')
    expect(desktop.backend.callsOf('write_ai_profile_soul')).toEqual([])
    wrapper.unmount()
  })

  it('tells when the profile does not exist', () => {
    const wrapper = mountTab('missing')
    expect(wrapper.text()).toContain('settings.profileNotFound')
  })
})
