import { flushPromises, mount } from '@vue/test-utils'
import type { AiProfile, AiProject } from '@tyco/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import { FakeDesktopError } from '../../test/fake-desktop-backend'

import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import { useSettingsSessionStore } from '../../stores/settings-session'
import { createTestSettingsContext } from '../../test/settings-context'
import SettingsProjectDetailTab from './SettingsProjectDetailTab.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

const toastError = vi.hoisted(() => vi.fn())
vi.mock('../../composables/use-toast', () => ({
  default: () => ({ toastError, toastText: vi.fn() }),
}))

const project = (): AiProject => ({
  id: 'notes',
  name: 'Notes',
  isExternal: false,
  createdAt: 1,
  updatedAt: 1,
})
const profile = (permissions: AiProfile['projectPermissions']): AiProfile => ({
  id: 'writer',
  name: 'Writer',
  memoryMode: 'auto',
  projectPermissions: permissions,
  createdAt: 1,
  updatedAt: 1,
})

describe('SettingsProjectDetailTab.vue', () => {
  let stored: AiProject
  let profiles: AiProfile[]
  let context: ReturnType<typeof createTestSettingsContext>
  let desktop: TestDesktop
  const reload = () => useAiProfilesStore().loadAll()
  const savedProjects = () => desktop.backend.callsOf('save_ai_project')
  const profileSaves = () => desktop.backend.callsOf('save_ai_profile')
  const createdProject = () =>
    desktop.backend.callsOf('create_ai_project')[0]!.project

  beforeEach(async () => {
    desktop = await loadFakeDesktop()
    stored = project()
    profiles = []
    desktop.backend.handle('list_ai_projects', () => [stored])
    desktop.backend.handle('list_ai_profiles', () => profiles)
    desktop.backend.handle('pick_directory', () => '/work')
    desktop.backend.handle('open_ai_project_location', () => undefined)
    desktop.backend.handle('create_ai_project', () => 'created-revision')
    desktop.backend.handle('save_ai_project', ({ project }) => {
      stored = { ...project, revision: 'saved' }
      return 'saved'
    })
    desktop.backend.handle('save_ai_profile', () => 'profile-revision')
    await reload()
    context = createTestSettingsContext()
  })
  afterEach(() => desktop.dispose())
  afterEach(() => toastError.mockReset())

  const mountTab = (projectId = 'notes') =>
    mount(SettingsProjectDetailTab, {
      attachTo: document.body,
      props: { projectId },
      global: {
        provide: context.provide,
        plugins: [desktop.pinia],
        stubs: {
          SettingsProjectConvertDialog: true,
          ConfirmModal: {
            props: ['open'],
            template:
              '<button v-if="open" class="confirm-yes" @click="$emit(\'confirm\')" />',
          },
        },
      },
    })

  const button = (wrapper: ReturnType<typeof mountTab>, label: string) =>
    wrapper.findAll('button').find((item) => item.text().includes(label))!

  it('shows the project folder relative to its workspace', async () => {
    stored.id = 'workspace:notes'
    await reload()
    const wrapper = mountTab('workspace:notes')

    expect(wrapper.get('.path-display-text').attributes('title')).toBe(
      'projects/notes'
    )
  })

  it('creates an external project with a picked folder', async () => {
    const wrapper = mountTab('new')
    await wrapper.get('input').setValue('Docs')
    await wrapper
      .findComponent({ name: 'SegmentedControl' })
      .vm.$emit('update:modelValue', 'external')
    await wrapper.get('[data-testid="project-folder-pick"]').trigger('click')
    await flushPromises()
    await button(wrapper, 'settings.saveProject').trigger('click')
    await flushPromises()
    expect(createdProject()).toEqual(
      expect.objectContaining({
        name: 'Docs',
        isExternal: true,
        targetPath: '/work',
      })
    )
    expect(savedProjects()).toEqual([])
    expect(context.navigate).toHaveBeenCalledWith(
      `ai-project:${createdProject().id}`
    )
  })

  it('submits the form and blocks repeated creation while access is granted', async () => {
    profiles.push(profile({}))
    let finish!: () => void
    desktop.backend.handle(
      'save_ai_profile',
      () =>
        new Promise<string>((resolve) => {
          finish = () => resolve('profile-revision')
        })
    )
    await reload()
    const wrapper = mountTab('new')
    await wrapper.get('input').setValue('Docs')
    await wrapper
      .findComponent({ name: 'FieldCheckbox' })
      .vm.$emit('update:modelValue', true)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(
      button(wrapper, 'settings.saveProject').attributes('disabled')
    ).toBeDefined()
    await wrapper.get('form').trigger('submit')
    expect(desktop.backend.callsOf('create_ai_project')).toHaveLength(1)
    expect(context.navigate).not.toHaveBeenCalled()
    finish()
    await flushPromises()
    expect(context.navigate).toHaveBeenCalledWith(
      `ai-project:${createdProject().id}`
    )
  })

  it('explains why an invalid project cannot be saved', async () => {
    // the folder of a stored project is set on each device: one without it
    // here is told so, not refused
    stored.isExternal = true
    await reload()
    const wrapper = mountTab()
    await wrapper.get('input').setValue('')
    expect(wrapper.text()).toContain('settings.projectNameRequired')
    expect(wrapper.text()).not.toContain('settings.projectPathRequired')
    expect(wrapper.text()).toContain('settings.projectFolderNotSetOnDevice')
    wrapper.unmount()
    await flushPromises()
    expect(savedProjects()).toEqual([])
  })

  it('shows the project folder and its actions', async () => {
    const internal = mountTab()
    const field = internal.get('[data-testid="project-folder"]')
    expect(field.text()).toContain('projects/notes')
    expect(field.text()).toContain('settings.projectConvertToExternal')
    expect(field.find('[data-testid="project-folder-pick"]').exists()).toBe(
      false
    )
    expect(internal.findComponent({ name: 'SegmentedControl' }).exists()).toBe(
      false
    )
    await internal.findComponent({ name: 'PathDisplay' }).vm.$emit('open')
    expect(desktop.backend.callsOf('open_ai_project_location')).toEqual([
      { id: 'notes' },
    ])
    internal.unmount()

    stored.isExternal = true
    stored.targetPath = '/work'
    await reload()
    const external = mountTab()
    const externalField = external.get('[data-testid="project-folder"]')
    expect(externalField.text()).not.toContain('settings.projectBadgeExternal')
    expect(externalField.text()).not.toContain('projects/notes')
    expect(externalField.text()).toContain('/work')
    expect(externalField.text()).toContain('settings.projectConvertToInternal')
    expect(
      externalField.get('[data-testid="project-folder-pick"]').text()
    ).toBe('settings.projectFolderChange')
    expect(
      external.findComponent({ name: 'PathDisplay' }).props('canOpen')
    ).toBe(true)
  })

  it('relinks an external project to another folder without converting it', async () => {
    stored.isExternal = true
    stored.targetPath = '/work'
    desktop.backend.handle('pick_directory', () => '/elsewhere')
    await reload()
    const wrapper = mountTab()
    await wrapper.get('[data-testid="project-folder-pick"]').trigger('click')
    await flushPromises()
    // a folder not stored yet cannot be opened
    expect(
      wrapper.findComponent({ name: 'PathDisplay' }).props('canOpen')
    ).toBe(false)
    wrapper.unmount()
    await flushPromises()
    expect(savedProjects().at(-1)?.project).toEqual(
      expect.objectContaining({ targetPath: '/elsewhere', isExternal: true })
    )
    expect(desktop.backend.callsOf('convert_ai_project')).toEqual([])
  })

  it('stores an edited project', async () => {
    const wrapper = mountTab()
    await wrapper.get('input').setValue('Renamed')
    wrapper.unmount()
    await flushPromises()
    expect(savedProjects().at(-1)?.project).toEqual(
      expect.objectContaining({ id: 'notes', name: 'Renamed' })
    )
  })

  it('flushes pending project edits through the settings session', async () => {
    const wrapper = mountTab()
    await wrapper.get('input').setValue('Pending project name')

    await expect(useSettingsSessionStore().flushAll()).resolves.toBe(true)
    expect(savedProjects()).toHaveLength(1)
    expect(savedProjects()[0]?.project).toEqual(
      expect.objectContaining({ id: 'notes', name: 'Pending project name' })
    )
  })

  async function openConflict() {
    stored = { ...project(), name: 'Edited on disk', revision: 'disk' }
    const wrapper = mountTab()
    desktop.backend.handle(
      'save_ai_project',
      ({ project, expectedRevision }) => {
        if (expectedRevision !== 'disk')
          throw new FakeDesktopError({
            code: 'staleRevision',
            message: 'Changed elsewhere',
          })
        stored = { ...project, revision: 'saved' }
        return 'saved'
      }
    )
    await expect(useAiProfilesStore().saveProject(project())).rejects.toThrow(
      'Changed elsewhere'
    )
    return wrapper
  }

  it('flushes the latest typed fields before saving mine after a conflict', async () => {
    const wrapper = await openConflict()
    await wrapper.get('input').setValue('Latest local name')
    await button(wrapper, 'settings.conflictKeepMine').trigger('click')
    await flushPromises()
    expect(savedProjects().at(-1)).toMatchObject({
      project: { name: 'Latest local name' },
      expectedRevision: 'disk',
    })
    expect(stored.name).toBe('Latest local name')
  })

  it('discards pending edits and shows the stored version after reloading a conflict', async () => {
    const wrapper = await openConflict()
    await wrapper.get('input').setValue('Unsaved local name')
    await button(wrapper, 'settings.conflictReload').trigger('click')
    await flushPromises()
    expect(wrapper.get('input').element.value).toBe(stored.name)
    wrapper.unmount()
    await flushPromises()
    expect(savedProjects()).toHaveLength(1)
  })

  it('keeps the conversion dialog open if saving the draft fails', async () => {
    desktop.backend.handle('save_ai_project', () => {
      throw new FakeDesktopError({ code: 'ioError', message: 'Disk full' })
    })
    const wrapper = mountTab()
    await wrapper.get('input').setValue('Pending name')
    await wrapper.get('[data-testid="project-convert"]').trigger('click')
    const dialog = wrapper.getComponent({
      name: 'SettingsProjectConvertDialog',
    })

    dialog.vm.$emit('confirm', {
      targetPath: '/work',
      transferFiles: false,
      trashSource: false,
    })
    await flushPromises()

    expect(savedProjects()).toHaveLength(1)
    expect(desktop.backend.callsOf('convert_ai_project')).toEqual([])
    expect(dialog.props('open')).toBe(true)
  })

  it('shows the profiles with access without changing them', async () => {
    profiles.push(
      profile({ notes: { read: 'allow', write: 'ask', delete: 'ask' } }),
      { ...profile({}), id: 'reader', name: 'Reader' }
    )
    await reload()
    const wrapper = mountTab()
    // the access is shown here and changed on the page of the profile
    const items = wrapper
      .findAllComponents({ name: 'SettingsEntityItem' })
      .filter((item) => item.props('title') === 'Writer')
    expect(items).toHaveLength(1)
    expect(items[0]!.text()).toContain('settings.accessLevelReadWrite')
    expect(wrapper.text()).not.toContain('Reader')
    expect(wrapper.findComponent({ name: 'FieldSelect' }).exists()).toBe(false)
    items[0]!.vm.$emit('open')
    expect(profileSaves()).toEqual([])
    expect(context.navigate).toHaveBeenCalledWith('ai-profile:writer')
  })

  it('connects only selected profiles to a new project', async () => {
    profiles.push(profile({}), { ...profile({}), id: 'reader', name: 'Reader' })
    await reload()
    const wrapper = mountTab('new')
    await wrapper.get('input').setValue('Docs')
    const checkboxes = wrapper.findAllComponents({ name: 'FieldCheckbox' })
    expect(checkboxes.map((item) => item.props('modelValue'))).toEqual([
      false,
      false,
    ])
    await checkboxes[0]!.vm.$emit('update:modelValue', true)
    expect(checkboxes[0]!.props('modelValue')).toBe(true)
    expect(profileSaves()).toEqual([])
    await button(wrapper, 'settings.saveProject').trigger('click')
    await flushPromises()
    expect(profileSaves()).toHaveLength(1)
    expect(profileSaves()[0]?.profile).toMatchObject({
      id: 'reader',
      projectPermissions: {
        [createdProject().id]: { read: 'allow', write: 'ask', delete: 'ask' },
      },
    })
    expect(context.navigate).toHaveBeenCalledWith(
      `ai-project:${createdProject().id}`
    )
  })

  it('opens the created project when one selected profile cannot be granted access', async () => {
    profiles.push(profile({}), { ...profile({}), id: 'reader', name: 'Reader' })
    const message = 'Could not save the reader profile'
    desktop.backend.handle('save_ai_profile', ({ profile }) => {
      if (profile.id === 'reader')
        throw new FakeDesktopError({ code: 'ioError', message })
      return 'profile-revision'
    })
    await reload()
    const wrapper = mountTab('new')
    await wrapper.get('input').setValue('Docs')
    for (const checkbox of wrapper.findAllComponents({
      name: 'FieldCheckbox',
    })) {
      await checkbox.vm.$emit('update:modelValue', true)
    }
    await button(wrapper, 'settings.saveProject').trigger('click')
    await flushPromises()

    expect(desktop.backend.callsOf('create_ai_project')).toHaveLength(1)
    expect(
      profileSaves()
        .map(({ profile }) => profile.id)
        .sort()
    ).toEqual(['reader', 'writer'])
    expect(toastError).toHaveBeenCalledWith(
      expect.objectContaining({ message })
    )
    expect(desktop.backend.callsOf('delete_ai_project')).toEqual([])
    expect(useAiProfilesStore().getProject(createdProject().id)).toBeDefined()
    expect(context.navigate).toHaveBeenCalledWith(
      `ai-project:${createdProject().id}`
    )
  })

  it('reports a folder that could not be picked', async () => {
    stored.isExternal = true
    desktop.backend.handle('pick_directory', () => {
      throw new FakeDesktopError({ code: 'ioError', message: 'Denied' })
    })
    await reload()
    const wrapper = mountTab()
    await wrapper.get('[data-testid="project-folder-pick"]').trigger('click')
    await flushPromises()
    expect(toastError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Denied' })
    )
  })

  it('tells when the project does not exist', () => {
    expect(mountTab('missing').text()).toContain('settings.projectNotFound')
  })
})
