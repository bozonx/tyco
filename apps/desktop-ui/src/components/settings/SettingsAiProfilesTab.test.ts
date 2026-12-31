import { flushPromises, mount } from '@vue/test-utils'
import { type AiProfile } from '@tyco/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

import { createCommand } from '../../lib/commands/command-config'
import { createTestSettingsContext } from '../../test/settings-context'
import SettingsAiProfilesTab from './SettingsAiProfilesTab.vue'
import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

const toastError = vi.hoisted(() => vi.fn())
vi.mock('../../composables/use-toast', () => ({
  default: () => ({ toastError }),
}))

const workspace = vi.hoisted(() => ({ store: null as unknown }))
vi.mock('../../stores/ai-profiles', () => ({
  useAiProfilesStore: () => workspace.store,
}))
vi.mock('../../stores/secrets', () => ({
  useSecretsStore: () => ({ secrets: {} }),
}))
const profile = (fields: Partial<AiProfile>): AiProfile => ({
  id: 'writer',
  name: 'Writer',
  memoryMode: 'auto',
  projectPermissions: {},
  createdAt: 1,
  updatedAt: 1,
  ...fields,
})

function createStore() {
  return reactive({
    profiles: [] as AiProfile[],
    projects: [] as Array<Record<string, unknown>>,
    workspaceError: '',
    workspaces: [
      {
        workspaceId: '',
        name: '',
        path: '/workspace',
        isMain: true,
        status: 'connected',
        isWritableByOthers: false,
      },
    ],
    connectedWorkspaceIds: [] as string[],
    setProjectFolder: vi.fn(async () => true),
    openProjectFolder: vi.fn(async () => {}),
    inspectProjectTransfer: vi.fn(async () => ({
      files: { fileCount: 0, totalBytes: 0, hasGit: false, outsideLinks: [] },
      takenNames: [],
      isOtherDisk: false,
      sharedFolderCount: 0,
    })),
    loadAll: vi.fn(async () => {}),
    openWorkspaceDir: vi.fn(async () => {}),
    renameWorkspace: vi.fn(async () => {}),
    detachWorkspace: vi.fn(async () => {}),
    pickFolder: vi.fn(async (): Promise<string | null> => '/elsewhere'),
    duplicateProfile: vi.fn(async () => ({ id: 'writer-copy' })),
    countChats: vi.fn(async () => 5),
    readSoul: vi.fn(async () => ''),
    listMemoryTopics: vi.fn(async () => []),
    createProfile: vi.fn(async ({ name }: { name: string }) => ({
      id: 'created-profile',
      name,
    })),
    createProject: vi.fn(async ({ name }: { name: string }) => ({
      id: 'created-project',
      name,
    })),
    deleteProfile: vi.fn(async () => {}),
    deleteProject: vi.fn(async () => {}),
  })
}

describe('SettingsAiProfilesTab.vue', () => {
  let desktop: TestDesktop

  beforeEach(async () => {
    desktop = await loadFakeDesktop()
  })

  afterEach(() => desktop.dispose())

  let store: ReturnType<typeof createStore>
  let context: ReturnType<typeof createTestSettingsContext>
  beforeEach(() => {
    store = createStore()
    workspace.store = store
    context = createTestSettingsContext()
  })
  afterEach(() => toastError.mockReset())

  const mountTab = (stubWorkspaceSection = true) =>
    mount(SettingsAiProfilesTab, {
      global: {
        provide: context.provide,
        stubs: {
          SettingsWorkspaceSection: stubWorkspaceSection,
          SettingsWorkspaceHistorySection: true,
          SettingsWorkspaceAttach: true,
          SettingsCreateEntityModal: {
            name: 'SettingsCreateEntityModal',
            props: [
              'open',
              'title',
              'label',
              'confirmText',
              'isSubmitting',
              'canSubmit',
            ],
            emits: ['close', 'submit'],
            template:
              '<div class="create-entity-modal" :data-title="title" :data-open="open"><slot /></div>',
          },
          ConfirmModal: {
            name: 'ConfirmModal',
            props: ['open', 'message', 'title'],
            template:
              '<div class="confirm-modal" :data-title="title" :data-open="open" :data-message="message"><button class="confirm-yes" @click="$emit(\'confirm\')" /></div>',
          },
        },
      },
    })
  const button = (wrapper: ReturnType<typeof mountTab>, label: string) =>
    wrapper.findAll('button').find((item) => item.text().includes(label))!

  it('loads the workspace and tells when it is empty', () => {
    const wrapper = mountTab()
    expect(store.loadAll).toHaveBeenCalledOnce()
    const tabs = wrapper.get('[data-testid="workspace-switcher"]')
    const options = tabs.findAll('input[type="radio"]')
    expect(options).toHaveLength(1)
    expect(options[0]!.attributes('aria-label')).toBe(
      'settings.aiWorkspaces.main'
    )
    expect((options[0]!.element as HTMLInputElement).checked).toBe(true)
    expect(wrapper.text()).toContain('settings.noProfilesYet')
    expect(wrapper.text()).toContain('settings.noProjectsYet')
  })

  it('shows rename and remove under the attached workspace path', async () => {
    store.workspaces.push({
      workspaceId: 'work',
      name: 'Work',
      path: '/work',
      isMain: false,
      status: 'connected',
      isWritableByOthers: false,
    })
    const wrapper = mountTab(false)
    const buttonsIn = (id: string) =>
      wrapper.get(`[data-testid="workspace-${id}"]`).findAll('button')
    expect(buttonsIn('main').map((button) => button.text())).not.toContain(
      'settings.aiWorkspaces.detach'
    )

    await wrapper.get('input[aria-label="Work"]').setValue()
    const buttons = buttonsIn('work')
    const rename = buttons.find(
      (button) => button.text() === 'settings.aiWorkspaces.rename'
    )!
    const remove = buttons.find(
      (button) => button.text() === 'settings.aiWorkspaces.detach'
    )!
    await rename.trigger('click')
    const modal = wrapper
      .findAllComponents({ name: 'SettingsCreateEntityModal' })
      .find(
        (dialog) => dialog.props('title') === 'settings.aiWorkspaces.rename'
      )!
    expect(modal.props('open')).toBe(true)
    modal.vm.$emit('submit', 'Renamed')
    expect(store.renameWorkspace).toHaveBeenCalledWith('work', 'Renamed')

    await remove.trigger('click')
    const confirmation = wrapper.get(
      '[data-title="settings.aiWorkspaces.detach"]'
    )
    expect(confirmation.attributes('data-open')).toBe('true')
    await confirmation.get('button').trigger('click')
    expect(store.detachWorkspace).toHaveBeenCalledWith('work')
    await wrapper
      .get('input[aria-label="settings.aiWorkspaces.main"]')
      .setValue()
  })

  it('describes each profile with its custom folder or none, and opens it', async () => {
    store.profiles.push(
      profile({ id: 'profile-standard', name: 'Standard' }),
      profile({ id: 'custom-folder', name: 'Custom' })
    )
    const wrapper = mountTab()
    const items = wrapper.findAllComponents({ name: 'SettingsEntityItem' })
    expect(items[0]!.props('description')).toBe('')
    expect(items[1]!.props('description')).toBe('custom-folder')
    await items[0]!.vm.$emit('open')
    expect(context.navigate).toHaveBeenCalledWith('ai-profile:profile-standard')
  })

  it('describes each project by its description', () => {
    store.projects.push(
      { id: 'proj-1', name: 'Project 1', description: 'Main repo' },
      { id: 'proj-2', name: 'Project 2' }
    )
    const wrapper = mountTab()
    const items = wrapper.findAllComponents({ name: 'SettingsEntityItem' })
    expect(items[0]!.props('description')).toBe('Main repo')
    expect(items[1]!.props('description')).toBe('')
    expect(items[1]!.props('metadata')).toBe('settings.projectActivityOnDevice')
  })

  it('creates and opens a new profile through the modal', async () => {
    const wrapper = mountTab()
    const modals = wrapper.findAllComponents({
      name: 'SettingsCreateEntityModal',
    })
    const profileModal = modals[0]!
    expect(profileModal.props('open')).toBe(false)

    await button(wrapper, 'settings.newProfile').trigger('click')
    expect(profileModal.props('open')).toBe(true)

    await profileModal.vm.$emit('submit', 'New Writer')
    await flushPromises()

    expect(store.createProfile).toHaveBeenCalledWith({
      name: 'New Writer',
      workspaceId: '',
      soul: expect.any(String),
      settings: {},
    })
    expect(context.navigate).toHaveBeenCalledWith('ai-profile:created-profile')
    expect(profileModal.props('open')).toBe(false)
  })

  it('creates and opens a new project through the modal', async () => {
    const wrapper = mountTab()
    const modals = wrapper.findAllComponents({
      name: 'SettingsCreateEntityModal',
    })
    const projectModal = modals[1]!
    expect(projectModal.props('open')).toBe(false)

    await button(wrapper, 'settings.newProject').trigger('click')
    expect(projectModal.props('open')).toBe(true)

    await projectModal.vm.$emit('submit', 'New Workspace')
    await flushPromises()

    expect(store.createProject).toHaveBeenCalledWith({
      name: 'New Workspace',
      workspaceId: '',
      isExternal: false,
    })
    expect(context.navigate).toHaveBeenCalledWith('ai-project:created-project')
    expect(projectModal.props('open')).toBe(false)
  })

  it('creates an external project with its folder', async () => {
    const wrapper = mountTab()
    const projectModal = wrapper.findAllComponents({
      name: 'SettingsCreateEntityModal',
    })[1]!
    await button(wrapper, 'settings.newProject').trigger('click')
    await projectModal
      .findComponent({ name: 'SegmentedControl' })
      .vm.$emit('update:modelValue', 'external')
    expect(projectModal.props('canSubmit')).toBe(false)
    await projectModal
      .get('[data-testid="project-folder-pick"]')
      .trigger('click')
    await flushPromises()
    expect(projectModal.props('canSubmit')).toBe(true)

    await projectModal.vm.$emit('submit', 'Site')
    await flushPromises()
    expect(store.createProject).toHaveBeenCalledWith({
      name: 'Site',
      workspaceId: '',
      isExternal: true,
      targetPath: '/elsewhere',
    })
  })

  it('reports creation errors without closing modal', async () => {
    store.createProfile.mockRejectedValueOnce(
      new Error('Profile creation failed')
    )
    const wrapper = mountTab()
    const modals = wrapper.findAllComponents({
      name: 'SettingsCreateEntityModal',
    })
    const profileModal = modals[0]!

    await button(wrapper, 'settings.newProfile').trigger('click')
    await profileModal.vm.$emit('submit', 'Bad Profile')
    await flushPromises()

    expect(toastError.mock.calls).toEqual([
      [new Error('Profile creation failed')],
    ])
    expect(profileModal.props('open')).toBe(true)
  })

  it('tells about external projects without a folder on this device', async () => {
    store.projects.push(
      {
        id: 'site',
        name: 'Site',
        isExternal: true,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'book',
        name: 'Book',
        isExternal: true,
        createdAt: 2,
        updatedAt: 2,
      },
      {
        id: 'docs',
        name: 'Docs',
        isExternal: true,
        targetPath: '/docs',
        createdAt: 3,
        updatedAt: 3,
      }
    )
    const wrapper = mountTab()
    expect(wrapper.text()).toContain('settings.projectsWithoutFolder')
    const items = wrapper.findAllComponents({ name: 'SettingsEntityItem' })
    const site = items.find((item) => item.props('title') === 'Site')!
    expect(site.props('description')).toBe(
      'settings.projectFolderNotSetOnDevice'
    )
    expect(
      site.find('button[aria-label="settings.projectFolderOpen"]').exists()
    ).toBe(false)
    const menu = site.findComponent({ name: 'DropdownMenu' })
    const actions = menu.props('items') as Array<{
      label: string
      action: () => Promise<void>
    }>
    await actions
      .find((item) => item.label === 'settings.projectSetFolder')!
      .action()
    expect(store.setProjectFolder).toHaveBeenCalledWith('site')
    const docs = items.find((item) => item.props('title') === 'Docs')!
    expect(
      (
        docs.findComponent({ name: 'DropdownMenu' }).props('items') as Array<{
          label: string
        }>
      ).map((item) => item.label)
    ).not.toContain('settings.projectSetFolder')
  })

  it('opens the profile folder from the list without navigating', async () => {
    store.profiles.push(profile({ id: 'writer', name: 'Writer' }))
    const wrapper = mountTab()
    await wrapper
      .get('button[aria-label="settings.openProfileFolder"]')
      .trigger('click')
    expect(store.openWorkspaceDir).toHaveBeenCalledWith('writer')
    expect(context.navigate).not.toHaveBeenCalled()
  })

  async function chooseProfileAction(label: string) {
    store.profiles.push(profile({ id: 'writer', name: 'Writer' }))
    const wrapper = mountTab()
    const menu = wrapper
      .getComponent({ name: 'SettingsEntityItem' })
      .getComponent({ name: 'DropdownMenu' })
    await menu.get('button').trigger('click')
    const items = [
      ...wrapper
        .findAll('[role="menuitem"]')
        .map(({ element }) => element as HTMLElement),
      ...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ]
    const action = items.find((item) => item.textContent?.trim() === label)
    expect(action).toBeDefined()
    if (label === 'common.delete')
      expect(action!.classList.contains('is-danger')).toBe(false)
    action!.click()
    await flushPromises()
    return wrapper
  }

  it('opens the duplicate after confirming the profile menu action', async () => {
    const wrapper = await chooseProfileAction('settings.duplicateProfile')
    const confirm = wrapper.get('[data-title="settings.duplicateProfile"]')
    expect(confirm.attributes('data-open')).toBe('true')
    await confirm.get('.confirm-yes').trigger('click')
    await flushPromises()
    expect(store.duplicateProfile).toHaveBeenCalledWith(
      'writer',
      expect.any(String)
    )
    expect(context.navigate).toHaveBeenCalledWith('ai-profile:writer-copy')
  })

  it('asks before deleting a profile with chats through its menu', async () => {
    const wrapper = await chooseProfileAction('common.delete')
    expect(store.countChats).toHaveBeenCalledWith('writer')
    expect(store.deleteProfile).not.toHaveBeenCalled()
    const confirm = wrapper.get('[data-title="settings.deleteProfile"]')
    expect(confirm.attributes('data-open')).toBe('true')
    await confirm.get('.confirm-yes').trigger('click')
    await flushPromises()
    expect(store.deleteProfile).toHaveBeenCalledExactlyOnceWith('writer')
  })

  const projectMenu = (wrapper: ReturnType<typeof mountTab>, title: string) =>
    wrapper
      .findAllComponents({ name: 'SettingsEntityItem' })
      .find((item) => item.props('title') === title)!
      .findComponent({ name: 'DropdownMenu' })
      .props('items') as Array<{ label: string; action: () => Promise<void> }>

  it('sorts projects by activity, highlights zero profiles, and saves alphabetical order', async () => {
    store.projects.push(
      { id: 'alpha', name: 'Alpha', lastUsedAt: 1000, isExternal: false },
      { id: 'beta', name: 'Beta', lastUsedAt: 2000, isExternal: false }
    )
    store.profiles.push(
      profile({
        projectPermissions: {
          alpha: { read: 'allow', write: 'ask', delete: 'ask' },
        },
      })
    )
    const wrapper = mountTab()
    const rows = () =>
      wrapper
        .findAllComponents({ name: 'SettingsEntityItem' })
        .filter((item) => ['Alpha', 'Beta'].includes(item.props('title')))
    expect(rows().map((item) => item.props('title'))).toEqual(['Beta', 'Alpha'])
    expect(rows()[0]!.findComponent({ name: 'Badge' }).props('tone')).toBe(
      'warning'
    )
    expect(rows()[1]!.findComponent({ name: 'Badge' }).props('tone')).toBe(
      'neutral'
    )
    await wrapper
      .get('input[aria-label="settings.projectSortName"]')
      .setValue(true)
    expect(context.draft.value.aiVaults.projectSortOrder).toBe('name')
    expect(rows().map((item) => item.props('title'))).toEqual(['Alpha', 'Beta'])
  })

  it('marks external projects and opens the folder of a project', async () => {
    store.projects.push(
      { id: 'notes', name: 'Notes', isExternal: false },
      { id: 'site', name: 'Site', isExternal: true, targetPath: '/site' }
    )
    const wrapper = mountTab()
    const badges = wrapper.findAllComponents({ name: 'Badge' })
    expect(badges.map((badge) => badge.text())).toEqual([
      'settings.projectProfileCount',
      'settings.projectProfileCount',
      'settings.projectBadgeExternal',
    ])
    expect(projectMenu(wrapper, 'Site').map((item) => item.label)).toEqual([
      'settings.disconnectProjectAction',
    ])
    const folderButtons = wrapper.findAll(
      'button[aria-label="settings.projectFolderOpen"]'
    )
    expect(folderButtons).toHaveLength(2)
    await folderButtons[0]!.trigger('click')
    await folderButtons[1]!.trigger('click')
    expect(store.openProjectFolder.mock.calls).toEqual([['notes'], ['site']])
    expect(context.navigate).not.toHaveBeenCalled()
  })

  it.each([
    ['an internal project with files', { isExternal: false }, 3],
    [
      'an external project with a folder',
      { isExternal: true, targetPath: '/w' },
      0,
    ],
    ['a described project', { isExternal: false, description: 'Docs' }, 0],
  ])('asks before deleting %s', async (_, fields, fileCount) => {
    store.inspectProjectTransfer.mockResolvedValueOnce({
      files: { fileCount, totalBytes: 1, hasGit: false, outsideLinks: [] },
      takenNames: [],
      isOtherDisk: false,
      sharedFolderCount: 0,
    })
    store.projects.push({ id: 'proj-1', name: 'Project 1', ...fields })
    const wrapper = mountTab()
    const items = projectMenu(wrapper, 'Project 1')
    const remove = items.at(-1)!
    expect(remove.label).toBe(
      fields.isExternal ? 'settings.disconnectProjectAction' : 'common.delete'
    )
    expect((remove as { danger?: boolean }).danger).toBeFalsy()

    await remove.action()
    await flushPromises()
    const confirm = wrapper.get(
      fields.isExternal
        ? '[data-title="settings.disconnectProject"]'
        : '[data-title="settings.deleteProject"]'
    )
    expect(confirm.attributes('data-open')).toBe('true')
    expect(store.deleteProject).not.toHaveBeenCalled()
    await confirm.get('.confirm-yes').trigger('click')
    await flushPromises()
    expect(store.deleteProject).toHaveBeenCalledWith('proj-1')
  })

  it('deletes an empty project immediately without confirmation', async () => {
    store.projects.push({
      id: 'proj-empty',
      name: 'Empty Project',
      isExternal: false,
    })
    const wrapper = mountTab()
    const items = projectMenu(wrapper, 'Empty Project')

    await items.find((item) => item.label === 'common.delete')!.action()
    await flushPromises()
    expect(store.inspectProjectTransfer).toHaveBeenCalledWith('proj-empty')
    const confirm = wrapper.get('[data-title="settings.deleteProject"]')
    expect(confirm.attributes('data-open')).toBe('false')
    expect(store.deleteProject).toHaveBeenCalledWith('proj-empty')
  })

  it('does not delete a different project when an earlier preview arrives late', async () => {
    store.projects.push(
      { id: 'first', name: 'First project', isExternal: false },
      { id: 'second', name: 'Second project', isExternal: false }
    )
    const empty = await store.inspectProjectTransfer()
    let resolveFirst!: (value: typeof empty) => void
    store.inspectProjectTransfer
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockResolvedValueOnce({
        ...empty,
        files: { ...empty.files, fileCount: 1 },
      })
    const wrapper = mountTab()
    const deleteFrom = (title: string) =>
      projectMenu(wrapper, title)
        .find((item) => item.label === 'common.delete')!
        .action()

    const first = deleteFrom('First project')
    await deleteFrom('Second project')
    resolveFirst(empty)
    await first

    expect(store.deleteProject).not.toHaveBeenCalled()
    const confirm = wrapper.get('[data-title="settings.deleteProject"]')
    expect(confirm.attributes('data-open')).toBe('true')
    await confirm.get('.confirm-yes').trigger('click')
    expect(store.deleteProject).toHaveBeenCalledExactlyOnceWith('second')
  })

  it('keeps a project when its preview fails and the user cancels deletion', async () => {
    store.projects.push({ id: 'docs', name: 'Docs', isExternal: false })
    store.inspectProjectTransfer.mockRejectedValueOnce(
      new Error('Cannot inspect')
    )
    const wrapper = mountTab()
    await projectMenu(wrapper, 'Docs')
      .find(({ label }) => label === 'common.delete')!
      .action()

    const dialog = wrapper
      .findAllComponents({ name: 'ConfirmModal' })
      .find((modal) => modal.props('title') === 'settings.deleteProject')!
    expect(dialog.props('open')).toBe(true)
    dialog.vm.$emit('cancel')
    await flushPromises()

    expect(dialog.props('open')).toBe(false)
    expect(store.deleteProject).not.toHaveBeenCalled()
    expect(store.projects.map(({ id }) => id)).toEqual(['docs'])
  })

  it('confirms deletion of an empty profile when its command would become unavailable', async () => {
    store.profiles.push(profile({}))
    store.countChats.mockResolvedValue(0)
    const command = createCommand('core.profileTask', 'review')
    command.operationConfig.profileId = 'writer'
    context.draft.value.commands = [command]

    const wrapper = mountTab()
    const menu = wrapper
      .getComponent({ name: 'SettingsEntityItem' })
      .getComponent({ name: 'DropdownMenu' })
    const items = menu.props('items') as { label: string; action: () => void }[]
    await items.find((item) => item.label === 'common.delete')!.action()
    await flushPromises()

    const confirm = wrapper.get('[data-title="settings.deleteProfile"]')
    expect(confirm.attributes('data-open')).toBe('true')
    expect(confirm.attributes('data-message')).toContain(
      'commands.profileCommandsUnavailable'
    )
    expect(store.deleteProfile).not.toHaveBeenCalled()
    await confirm.get('.confirm-yes').trigger('click')
    expect(store.deleteProfile).toHaveBeenCalledWith('writer')
    expect(context.draft.value.commands).toEqual([command])
  })

  it.each(['instructions', 'read error'])(
    'asks before deleting a profile with no chats when it has %s',
    async (scenario) => {
      store.profiles.push(profile({}))
      store.countChats.mockResolvedValue(0)
      store.readSoul.mockResolvedValue('Keep this instruction')
      if (scenario === 'read error') {
        store.readSoul.mockRejectedValueOnce(new Error('Read failed'))
      }
      const wrapper = mountTab()
      const menu = wrapper
        .getComponent({ name: 'SettingsEntityItem' })
        .getComponent({ name: 'DropdownMenu' })
      const items = menu.props('items') as {
        label: string
        action: () => void
      }[]
      await items.find(({ label }) => label === 'common.delete')!.action()
      await flushPromises()

      expect(store.deleteProfile).not.toHaveBeenCalled()
      const confirm = wrapper.get('[data-title="settings.deleteProfile"]')
      expect(confirm.attributes('data-open')).toBe('true')
      await confirm.get('.confirm-yes').trigger('click')
      expect(store.deleteProfile).toHaveBeenCalledExactlyOnceWith('writer')
    }
  )

  it('deletes an empty profile immediately without confirmation', async () => {
    store.profiles.push(profile({}))
    store.countChats = vi.fn(async () => 0)
    store.readSoul = vi.fn(async () => '')
    store.listMemoryTopics = vi.fn(async () => [])

    const wrapper = mountTab()
    const profileItem = wrapper.findAllComponents({
      name: 'SettingsEntityItem',
    })[0]!
    const menu = profileItem.findComponent({ name: 'DropdownMenu' })
    const menuItems = menu.props('items') as Array<{
      label: string
      action: () => void
    }>
    await menuItems[1]!.action()
    await flushPromises()

    const confirm = wrapper.get('[data-title="settings.deleteProfile"]')
    expect(confirm.attributes('data-open')).toBe('false')
    expect(store.deleteProfile).toHaveBeenCalledWith('writer')
  })
})
