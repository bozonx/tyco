import { flushPromises, mount } from '@vue/test-utils'
import type { ProjectTransferPreview } from '@tyco/shared'
import { describe, expect, it, vi } from 'vitest'

import SettingsProjectConvertDialog from './SettingsProjectConvertDialog.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

const preview = (
  changes: Partial<ProjectTransferPreview> = {},
  files: Partial<ProjectTransferPreview['files']> = {}
): ProjectTransferPreview => ({
  files: {
    fileCount: 2,
    totalBytes: 2048,
    hasGit: false,
    outsideLinks: [],
    ...files,
  },
  takenNames: [],
  isOtherDisk: false,
  sharedFolderCount: 0,
  ...changes,
})

const mountDialog = (props: {
  toExternal: boolean
  isBusy?: boolean
  hasSourceFolder?: boolean
  inspect?: (targetPath?: string) => Promise<ProjectTransferPreview>
}) =>
  mount(SettingsProjectConvertDialog, {
    props: {
      open: false,
      hasSourceFolder: false,
      selectFolder: vi.fn(async () => '/work'),
      inspect: vi.fn(async () => preview()),
      ...props,
    },
    global: {
      stubs: {
        BaseDialog: {
          name: 'BaseDialog',
          emits: ['close'],
          template: '<div><slot /></div>',
        },
      },
    },
  })

const openDialog = async (wrapper: ReturnType<typeof mountDialog>) => {
  await wrapper.setProps({ open: true })
  await flushPromises()
}

describe('SettingsProjectConvertDialog.vue', () => {
  it('submits the selected folder when converting an internal project', async () => {
    const inspect = vi.fn(async () => preview())
    const wrapper = mountDialog({ toExternal: true, inspect })
    await openDialog(wrapper)
    expect(inspect).toHaveBeenCalledWith(undefined)
    expect(wrapper.text()).toContain('settings.projectConvertToExternalMessage')
    const confirm = wrapper.get('[data-testid="convert-confirm"]')
    expect(confirm.attributes('disabled')).toBeDefined()

    await wrapper.get('[data-testid="project-folder-pick"]').trigger('click')
    await flushPromises()
    expect(inspect).toHaveBeenLastCalledWith('/work')
    expect(confirm.attributes('disabled')).toBeUndefined()
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('confirm')).toEqual([
      [{ targetPath: '/work', transferFiles: false, trashSource: false }],
    ])
  })

  it.each([
    [
      'settings.projectConvertTakenNames',
      preview({ takenNames: ['readme.md'] }),
    ],
    [
      'settings.projectConvertOutsideLinks',
      preview({}, { outsideLinks: ['out'] }),
    ],
  ])('blocks submission for %s', async (message, blockedPreview) => {
    const wrapper = mountDialog({
      toExternal: true,
      inspect: async () => blockedPreview,
    })
    await openDialog(wrapper)
    await wrapper.get('[data-testid="project-folder-pick"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain(message)
    expect(
      wrapper.get('[data-testid="convert-confirm"]').attributes('disabled')
    ).toBeDefined()
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('confirm')).toBeUndefined()
  })

  it('keeps the selected folder preview when an earlier preview arrives late', async () => {
    let resolveEarlier!: (value: ProjectTransferPreview) => void
    const earlier = new Promise<ProjectTransferPreview>((resolve) => {
      resolveEarlier = resolve
    })
    const wrapper = mountDialog({
      toExternal: true,
      inspect: async (path) => (path ? preview() : earlier),
    })
    await openDialog(wrapper)
    await wrapper.get('[data-testid="project-folder-pick"]').trigger('click')
    await flushPromises()
    resolveEarlier(preview({ takenNames: ['readme.md'] }))
    await flushPromises()

    expect(wrapper.text()).not.toContain('settings.projectConvertTakenNames')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('confirm')).toEqual([
      [{ targetPath: '/work', transferFiles: false, trashSource: false }],
    ])
  })

  it('moves external project files into the workspace and sends the original folder to the trash', async () => {
    const wrapper = mountDialog({
      toExternal: false,
      hasSourceFolder: true,
      inspect: vi.fn(async () => preview({}, { hasGit: true })),
    })
    await openDialog(wrapper)
    expect(wrapper.text()).toContain('settings.projectConvertHasGit')
    expect(wrapper.text()).toContain('settings.projectConvertMoveHint')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('confirm')).toEqual([
      [{ targetPath: undefined, transferFiles: true, trashSource: true }],
    ])
  })

  it('blocks confirmation on inspection failure and recovers after reopening', async () => {
    const inspect = vi.fn(async () => preview())
    inspect.mockRejectedValueOnce(new Error('Folder unavailable'))
    const wrapper = mountDialog({
      toExternal: false,
      hasSourceFolder: true,
      inspect,
    })

    await openDialog(wrapper)
    expect(wrapper.text()).toContain('Folder unavailable')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('confirm')).toBeUndefined()

    await wrapper.setProps({ open: false })
    await openDialog(wrapper)
    expect(wrapper.text()).not.toContain('Folder unavailable')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('confirm')).toEqual([
      [{ targetPath: undefined, transferFiles: true, trashSource: true }],
    ])
  })

  it('blocks a move from a folder another project uses', async () => {
    const wrapper = mountDialog({
      toExternal: false,
      hasSourceFolder: true,
      inspect: vi.fn(async () => preview({ sharedFolderCount: 1 })),
    })
    await openDialog(wrapper)
    expect(wrapper.text()).toContain('settings.projectConvertTrashShared')
    expect(
      wrapper.get('[data-testid="convert-confirm"]').attributes('disabled')
    ).toBeDefined()
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('confirm')).toBeUndefined()
  })

  it.each([true, false])(
    'shows progress and ignores dismissal while moving (toExternal: %s)',
    async (toExternal) => {
      const wrapper = mountDialog({ toExternal, hasSourceFolder: true })
      await openDialog(wrapper)
      await wrapper.setProps({ isBusy: true })
      expect(wrapper.get('progress').attributes('value')).toBeUndefined()
      expect(wrapper.text()).toContain('settings.projectConvertMoving')
      expect(wrapper.find('button').exists()).toBe(false)
      wrapper.getComponent({ name: 'BaseDialog' }).vm.$emit('close')
      await wrapper.get('form').trigger('submit')
      expect(wrapper.emitted('cancel')).toBeUndefined()
      expect(wrapper.emitted('confirm')).toBeUndefined()

      await wrapper.setProps({ isBusy: false })
      wrapper.getComponent({ name: 'BaseDialog' }).vm.$emit('close')
      expect(wrapper.emitted('cancel')).toHaveLength(1)
    }
  )

  it('changes the type without moving files when no folder is linked on this device', async () => {
    const inspect = vi.fn(async () => preview())
    const wrapper = mountDialog({ toExternal: false, inspect })
    await openDialog(wrapper)
    expect(inspect).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('settings.projectConvertNoSourceFolder')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('confirm')).toEqual([
      [{ targetPath: undefined, transferFiles: false, trashSource: false }],
    ])
  })
})
