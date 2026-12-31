import { flushPromises, mount } from '@vue/test-utils'
import {
  type AiProfile,
  type AiProject,
  type ProfileMemoryTopic,
} from '@tyco/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import { FakeDesktopError } from '../../test/fake-desktop-backend'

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

function createFixture() {
  return {
    profiles: [] as AiProfile[],
    projects: [] as Array<Pick<AiProject, 'id' | 'name'> & Partial<AiProject>>,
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
    openProjectFolder: vi.fn(async (_id: string) => {}),
    inspectProjectTransfer: vi.fn(async (_id?: string) => ({
      files: { fileCount: 0, totalBytes: 0, hasGit: false, outsideLinks: [] },
      takenNames: [],
      isOtherDisk: false,
      sharedFolderCount: 0,
    })),
    openWorkspaceDir: vi.fn(async (_id?: string | null) => {}),
    renameWorkspace: vi.fn(async (_id: string, _name: string) => {}),
    detachWorkspace: vi.fn(async (_id: string) => {}),
    pickFolder: vi.fn(async (): Promise<string | null> => '/elsewhere'),
    countChats: vi.fn(async (_id?: string | null) => 5),
    readSoul: vi.fn(async (_id?: string) => ''),
    listMemoryTopics: vi.fn(
      async (_id?: string): Promise<ProfileMemoryTopic[]> => []
    ),
    createProfile: vi.fn(async () => 'profile-revision'),
    createProject: vi.fn(async () => 'project-revision'),
    deleteProfile: vi.fn(async (_id: string) => {}),
    deleteProject: vi.fn(async (_id: string) => {}),
  }
}

describe('SettingsAiProfilesTab.vue', () => {
  let desktop: TestDesktop
  let fixture: ReturnType<typeof createFixture>
  let context: ReturnType<typeof createTestSettingsContext>
  beforeEach(async () => {
    desktop = await loadFakeDesktop()
    fixture = createFixture()
    context = createTestSettingsContext()
    const backend = desktop.backend
    backend.handle('list_ai_workspaces', () =>
      fixture.workspaces.map((workspace) => ({
        ...workspace,
        status: 'connected',
        chatHistory: {},
      }))
    )
    backend.handle('list_ai_profiles', () => fixture.profiles)
    backend.handle('list_ai_projects', () =>
      fixture.projects.map((project) => ({
        isExternal: false,
        createdAt: 1,
        updatedAt: 1,
        ...project,
      }))
    )
    backend.handle('open_ai_project_location', ({ id }) =>
      fixture.openProjectFolder(id)
    )
    backend.handle('open_ai_workspace_location', ({ profileId }) =>
      fixture.openWorkspaceDir(profileId)
    )
    backend.handle('inspect_ai_project_transfer', ({ id }) =>
      fixture.inspectProjectTransfer(id)
    )
    backend.handle('rename_ai_workspace', ({ workspaceId, name }) =>
      fixture.renameWorkspace(workspaceId, name)
    )
    backend.handle('detach_ai_workspace', ({ workspaceId }) =>
      fixture.detachWorkspace(workspaceId)
    )
    backend.handle('pick_directory', () => fixture.pickFolder())
    backend.handle('read_ai_profile_soul', async ({ id }) => ({
      content: await fixture.readSoul(id),
      revision: 's1',
    }))
    backend.handle('list_ai_profile_memory_topics', ({ profileId }) =>
      fixture.listMemoryTopics(profileId)
    )
    backend.handle('list_chats', async ({ profileId }) =>
      Array.from(
        { length: await fixture.countChats(profileId) },
        (_, index) => ({ id: String(index), title: 'Notes', lastMessageAt: 1 })
      )
    )
    backend.handle('create_ai_profile', () => fixture.createProfile())
    backend.handle('create_ai_project', () => fixture.createProject())
    backend.handle('save_ai_project', () => 'new-revision')
    backend.handle('delete_ai_profile', ({ id }) => fixture.deleteProfile(id))
    backend.handle('delete_ai_project', ({ id }) => fixture.deleteProject(id))
  })
  afterEach(() => desktop.dispose())
  afterEach(() => toastError.mockReset())

  const mountTab = async (stubWorkspaceSection = true) => {
    await useAiProfilesStore().loadAll()
    const wrapper = mount(SettingsAiProfilesTab, {
      global: {
        provide: context.provide,
        plugins: [desktop.pinia],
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
    await flushPromises()
    return wrapper
  }
  const button = (
    wrapper: Awaited<ReturnType<typeof mountTab>>,
    label: string
  ) => wrapper.findAll('button').find((item) => item.text().includes(label))!

  it('loads the workspace and tells when it is empty', async () => {
    const wrapper = await mountTab()
    expect(desktop.backend.callsOf('list_ai_profiles').length).toBeGreaterThan(
      0
    )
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
    fixture.workspaces.push({
      workspaceId: 'work',
      name: 'Work',
      path: '/work',
      isMain: false,
      status: 'connected',
      isWritableByOthers: false,
    })
    const wrapper = await mountTab(false)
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
    expect(fixture.renameWorkspace).toHaveBeenCalledWith('work', 'Renamed')

    await remove.trigger('click')
    const confirmation = wrapper.get(
      '[data-title="settings.aiWorkspaces.detach"]'
    )
    expect(confirmation.attributes('data-open')).toBe('true')
    await confirmation.get('button').trigger('click')
    expect(fixture.detachWorkspace).toHaveBeenCalledWith('work')
    await wrapper
      .get('input[aria-label="settings.aiWorkspaces.main"]')
      .setValue()
  })

  it('describes each profile with its custom folder or none, and opens it', async () => {
    fixture.profiles.push(
      profile({ id: 'profile-standard', name: 'Standard' }),
      profile({ id: 'custom-folder', name: 'Custom' })
    )
    const wrapper = await mountTab()
    const items = wrapper.findAllComponents({ name: 'SettingsEntityItem' })
    const standard = items.find((item) => item.props('title') === 'Standard')!
    const custom = items.find((item) => item.props('title') === 'Custom')!
    expect(standard.props('description')).toBe('')
    expect(custom.props('description')).toBe('custom-folder')
    await standard.vm.$emit('open')
    expect(context.navigate).toHaveBeenCalledWith('ai-profile:profile-standard')
  })

  it('describes each project by its description', async () => {
    fixture.projects.push(
      { id: 'proj-1', name: 'Project 1', description: 'Main repo' },
      { id: 'proj-2', name: 'Project 2' }
    )
    const wrapper = await mountTab()
    const items = wrapper.findAllComponents({ name: 'SettingsEntityItem' })
    expect(items[0]!.props('description')).toBe('Main repo')
    expect(items[1]!.props('description')).toBe('')
    expect(items[1]!.props('metadata')).toBe('settings.projectActivityOnDevice')
  })

  it('creates and opens a new profile through the modal', async () => {
    const wrapper = await mountTab()
    const modals = wrapper.findAllComponents({
      name: 'SettingsCreateEntityModal',
    })
    const profileModal = modals[0]!
    expect(profileModal.props('open')).toBe(false)

    await button(wrapper, 'settings.newProfile').trigger('click')
    expect(profileModal.props('open')).toBe(true)

    await profileModal.vm.$emit('submit', 'New Writer')
    await flushPromises()

    const [created] = desktop.backend.callsOf('create_ai_profile')
    expect(created).toMatchObject({
      profile: { name: 'New Writer' },
      soul: expect.any(String),
    })
    expect(context.navigate).toHaveBeenCalledWith(
      `ai-profile:${created!.profile.id}`
    )
    expect(profileModal.props('open')).toBe(false)
  })

  it('creates and opens a new project through the modal', async () => {
    const wrapper = await mountTab()
    const modals = wrapper.findAllComponents({
      name: 'SettingsCreateEntityModal',
    })
    const projectModal = modals[1]!
    expect(projectModal.props('open')).toBe(false)

    await button(wrapper, 'settings.newProject').trigger('click')
    expect(projectModal.props('open')).toBe(true)

    await projectModal.vm.$emit('submit', 'New Workspace')
    await flushPromises()

    const [created] = desktop.backend.callsOf('create_ai_project')
    expect(created?.project).toMatchObject({
      name: 'New Workspace',
      isExternal: false,
    })
    expect(context.navigate).toHaveBeenCalledWith(
      `ai-project:${created!.project.id}`
    )
    expect(projectModal.props('open')).toBe(false)
  })

  it('creates an external project with its folder', async () => {
    const wrapper = await mountTab()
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
    expect(
      desktop.backend.callsOf('create_ai_project')[0]?.project
    ).toMatchObject({
      name: 'Site',
      isExternal: true,
      targetPath: '/elsewhere',
    })
  })

  it('reports creation errors without closing modal', async () => {
    fixture.createProfile.mockRejectedValueOnce(
      new FakeDesktopError({
        code: 'ioError',
        message: 'Profile creation failed',
      })
    )
    const wrapper = await mountTab()
    const modals = wrapper.findAllComponents({
      name: 'SettingsCreateEntityModal',
    })
    const profileModal = modals[0]!

    await button(wrapper, 'settings.newProfile').trigger('click')
    await profileModal.vm.$emit('submit', 'Bad Profile')
    await flushPromises()

    expect(toastError.mock.calls).toEqual([
      [expect.objectContaining({ message: 'Profile creation failed' })],
    ])
    expect(profileModal.props('open')).toBe(true)
  })

  it('tells about external projects without a folder on this device', async () => {
    fixture.projects.push(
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
    const wrapper = await mountTab()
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
    expect(
      desktop.backend.callsOf('save_ai_project')[0]?.project
    ).toMatchObject({ id: 'site', targetPath: '/elsewhere' })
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
    fixture.profiles.push(profile({ id: 'writer', name: 'Writer' }))
    const wrapper = await mountTab()
    await wrapper
      .get('button[aria-label="settings.openProfileFolder"]')
      .trigger('click')
    expect(fixture.openWorkspaceDir).toHaveBeenCalledWith('writer')
    expect(context.navigate).not.toHaveBeenCalled()
  })

  async function chooseProfileAction(label: string) {
    fixture.profiles.push(profile({ id: 'writer', name: 'Writer' }))
    const wrapper = await mountTab()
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
    const [copy] = desktop.backend.callsOf('create_ai_profile')
    expect(copy?.profile.id).not.toBe('writer')
    expect(context.navigate).toHaveBeenCalledWith(
      `ai-profile:${copy!.profile.id}`
    )
  })

  it('asks before deleting a profile with chats through its menu', async () => {
    const wrapper = await chooseProfileAction('common.delete')
    expect(fixture.countChats).toHaveBeenCalledWith('writer')
    expect(fixture.deleteProfile).not.toHaveBeenCalled()
    const confirm = wrapper.get('[data-title="settings.deleteProfile"]')
    expect(confirm.attributes('data-open')).toBe('true')
    await confirm.get('.confirm-yes').trigger('click')
    await flushPromises()
    expect(fixture.deleteProfile).toHaveBeenCalledExactlyOnceWith('writer')
  })

  const projectMenu = (
    wrapper: Awaited<ReturnType<typeof mountTab>>,
    title: string
  ) =>
    wrapper
      .findAllComponents({ name: 'SettingsEntityItem' })
      .find((item) => item.props('title') === title)!
      .findComponent({ name: 'DropdownMenu' })
      .props('items') as Array<{ label: string; action: () => Promise<void> }>

  it('sorts projects by activity, highlights zero profiles, and saves alphabetical order', async () => {
    fixture.projects.push(
      { id: 'alpha', name: 'Alpha', lastUsedAt: 1000, isExternal: false },
      { id: 'beta', name: 'Beta', lastUsedAt: 2000, isExternal: false }
    )
    fixture.profiles.push(
      profile({
        projectPermissions: {
          alpha: { read: 'allow', write: 'ask', delete: 'ask' },
        },
      })
    )
    const wrapper = await mountTab()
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
    fixture.projects.push(
      { id: 'notes', name: 'Notes', isExternal: false },
      { id: 'site', name: 'Site', isExternal: true, targetPath: '/site' }
    )
    const wrapper = await mountTab()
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
    expect(fixture.openProjectFolder.mock.calls).toEqual([['notes'], ['site']])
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
    fixture.inspectProjectTransfer.mockResolvedValueOnce({
      files: { fileCount, totalBytes: 1, hasGit: false, outsideLinks: [] },
      takenNames: [],
      isOtherDisk: false,
      sharedFolderCount: 0,
    })
    fixture.projects.push({ id: 'proj-1', name: 'Project 1', ...fields })
    const wrapper = await mountTab()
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
    expect(fixture.deleteProject).not.toHaveBeenCalled()
    await confirm.get('.confirm-yes').trigger('click')
    await flushPromises()
    expect(fixture.deleteProject).toHaveBeenCalledWith('proj-1')
  })

  it('deletes an empty project immediately without confirmation', async () => {
    fixture.projects.push({
      id: 'proj-empty',
      name: 'Empty Project',
      isExternal: false,
    })
    const wrapper = await mountTab()
    const items = projectMenu(wrapper, 'Empty Project')

    await items.find((item) => item.label === 'common.delete')!.action()
    await flushPromises()
    expect(fixture.inspectProjectTransfer).toHaveBeenCalledWith('proj-empty')
    const confirm = wrapper.get('[data-title="settings.deleteProject"]')
    expect(confirm.attributes('data-open')).toBe('false')
    expect(fixture.deleteProject).toHaveBeenCalledWith('proj-empty')
  })

  it('does not delete a different project when an earlier preview arrives late', async () => {
    fixture.projects.push(
      { id: 'first', name: 'First project', isExternal: false },
      { id: 'second', name: 'Second project', isExternal: false }
    )
    const empty = await fixture.inspectProjectTransfer()
    let resolveFirst!: (value: typeof empty) => void
    fixture.inspectProjectTransfer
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
    const wrapper = await mountTab()
    const deleteFrom = (title: string) =>
      projectMenu(wrapper, title)
        .find((item) => item.label === 'common.delete')!
        .action()

    const first = deleteFrom('First project')
    await deleteFrom('Second project')
    resolveFirst(empty)
    await first

    expect(fixture.deleteProject).not.toHaveBeenCalled()
    const confirm = wrapper.get('[data-title="settings.deleteProject"]')
    expect(confirm.attributes('data-open')).toBe('true')
    await confirm.get('.confirm-yes').trigger('click')
    expect(fixture.deleteProject).toHaveBeenCalledExactlyOnceWith('second')
  })

  it('keeps a project when its preview fails and the user cancels deletion', async () => {
    fixture.projects.push({ id: 'docs', name: 'Docs', isExternal: false })
    fixture.inspectProjectTransfer.mockRejectedValueOnce(
      new Error('Cannot inspect')
    )
    const wrapper = await mountTab()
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
    expect(fixture.deleteProject).not.toHaveBeenCalled()
    expect(fixture.projects.map(({ id }) => id)).toEqual(['docs'])
  })

  it.each(['profile', 'project'] as const)(
    'keeps the %s visible after a refused deletion',
    async (kind) => {
      const message = 'Could not delete the item'
      const failure = new FakeDesktopError({ code: 'ioError', message })
      if (kind === 'profile') {
        fixture.profiles.push(profile({ id: 'notes', name: 'Notes' }))
        fixture.deleteProfile.mockRejectedValueOnce(failure)
      } else {
        fixture.projects.push({
          id: 'notes',
          name: 'Notes',
          description: 'With files',
        })
        fixture.deleteProject.mockRejectedValueOnce(failure)
      }
      const wrapper = await mountTab()
      await projectMenu(wrapper, 'Notes')
        .find(({ label }) => label === 'common.delete')!
        .action()
      const title =
        kind === 'profile' ? 'settings.deleteProfile' : 'settings.deleteProject'
      const confirm = wrapper.get(`[data-title="${title}"]`)
      expect(confirm.attributes('data-open')).toBe('true')
      await confirm.get('.confirm-yes').trigger('click')
      await flushPromises()

      expect(toastError).toHaveBeenCalledWith(
        expect.objectContaining({ message })
      )
      expect(
        wrapper
          .findAllComponents({ name: 'SettingsEntityItem' })
          .some((row) => row.props('title') === 'Notes')
      ).toBe(true)
    }
  )

  it('confirms deletion of an empty profile when its command would become unavailable', async () => {
    fixture.profiles.push(profile({}))
    fixture.countChats.mockResolvedValue(0)
    const command = createCommand('core.profileTask', 'review')
    command.operationConfig.profileId = 'writer'
    context.draft.value.commands = [command]

    const wrapper = await mountTab()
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
    expect(fixture.deleteProfile).not.toHaveBeenCalled()
    await confirm.get('.confirm-yes').trigger('click')
    expect(fixture.deleteProfile).toHaveBeenCalledWith('writer')
    expect(context.draft.value.commands).toEqual([command])
  })

  it.each(['instructions', 'memory', 'read error', 'chat count error'])(
    'asks before deleting a profile with no chats when it has %s',
    async (scenario) => {
      fixture.profiles.push(profile({}))
      fixture.countChats.mockResolvedValue(0)
      if (scenario === 'instructions')
        fixture.readSoul.mockResolvedValue('Keep this instruction')
      if (scenario === 'memory')
        fixture.listMemoryTopics.mockResolvedValue([
          {
            file: 'core.md',
            title: 'Memory',
            bytes: 4,
            characters: 4,
            updatedAt: 1,
          },
        ])
      if (scenario === 'chat count error')
        fixture.countChats.mockRejectedValueOnce(new Error('Count failed'))
      if (scenario === 'read error') {
        fixture.readSoul.mockRejectedValueOnce(new Error('Read failed'))
      }
      const wrapper = await mountTab()
      const menu = wrapper
        .getComponent({ name: 'SettingsEntityItem' })
        .getComponent({ name: 'DropdownMenu' })
      const items = menu.props('items') as {
        label: string
        action: () => void
      }[]
      await items.find(({ label }) => label === 'common.delete')!.action()
      await flushPromises()

      expect(fixture.deleteProfile).not.toHaveBeenCalled()
      const confirm = wrapper.get('[data-title="settings.deleteProfile"]')
      expect(confirm.attributes('data-open')).toBe('true')
      await confirm.get('.confirm-yes').trigger('click')
      expect(fixture.deleteProfile).toHaveBeenCalledExactlyOnceWith('writer')
    }
  )

  it('does not delete another profile when an earlier chat count arrives late', async () => {
    fixture.profiles.push(
      profile({ id: 'first', name: 'First' }),
      profile({ id: 'second', name: 'Second' })
    )
    let resolveFirst!: (count: number) => void
    fixture.countChats.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve
        })
    )
    const wrapper = await mountTab()
    const remove = (title: string) =>
      projectMenu(wrapper, title)
        .find(({ label }) => label === 'common.delete')!
        .action()

    const first = remove('First')
    await vi.waitFor(() => expect(resolveFirst).toBeDefined())
    await remove('Second')
    resolveFirst(0)
    await first
    expect(desktop.backend.callsOf('delete_ai_profile')).toEqual([])

    await wrapper
      .get('[data-title="settings.deleteProfile"] .confirm-yes')
      .trigger('click')
    expect(desktop.backend.callsOf('delete_ai_profile')).toEqual([
      { id: 'second' },
    ])
  })

  it('deletes an empty profile immediately without confirmation', async () => {
    fixture.profiles.push(profile({}))
    fixture.countChats = vi.fn(async () => 0)
    fixture.readSoul = vi.fn(async () => '')
    fixture.listMemoryTopics = vi.fn(async () => [])

    const wrapper = await mountTab()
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
    expect(fixture.deleteProfile).toHaveBeenCalledWith('writer')
  })
})
