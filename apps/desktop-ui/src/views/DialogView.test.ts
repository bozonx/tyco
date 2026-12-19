import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_USER_CONFIG } from '@tyco/shared'
import { i18n } from '../lib/i18n'
import { useDesktopStore } from '../stores/desktop'
import { useDialogHistoryStore } from '../stores/dialog-history'
import { useDialogStore } from '../stores/dialog'
import { useToastStore } from '../stores/toast'
import { FakeDesktopError } from '../test/fake-desktop-backend'
import { loadFakeDesktop, type TestDesktop } from '../test/install-fake-desktop'
import DialogView from './DialogView.vue'

vi.mock('../components/dialog/DialogToolbar.vue', () => ({
  default: {
    name: 'DialogToolbar',
    template: '<div class="dialog-toolbar-mock" />',
  },
}))

function deferred() {
  let resolve = () => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('DialogView.vue', () => {
  let desktop: TestDesktop

  beforeEach(async () => {
    desktop = await loadFakeDesktop({
      userConfig: {
        ...DEFAULT_USER_CONFIG,
        isInDevelopment: true,
        dialog: { ...DEFAULT_USER_CONFIG.dialog, isEnabled: true },
      },
    })
  })

  afterEach(() => {
    desktop.dispose()
  })

  it('renders headphones notice for call source when not yet acknowledged', async () => {
    desktop.setUserConfig({
      dialog: {
        ...DEFAULT_USER_CONFIG.dialog,
        isEnabled: true,
        source: 'microphoneAndSystem',
        isHeadphonesNoticeAcknowledged: false,
      },
    })
    const wrapper = mount(DialogView, {
      global: { plugins: [i18n, desktop.pinia] },
    })

    const notice = wrapper.find('.dialog-headphones-notice')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain(i18n.global.t('dialog.headphonesNotice'))

    const button = notice.find('button')
    await button.trigger('click')
    await flushPromises()

    const desktopStore = useDesktopStore()
    expect(desktopStore.userConfig.dialog.isHeadphonesNoticeAcknowledged).toBe(
      true
    )
    expect(wrapper.find('.dialog-headphones-notice').exists()).toBe(false)
  })

  it('does not render headphones notice when already acknowledged', async () => {
    desktop.setUserConfig({
      dialog: {
        ...DEFAULT_USER_CONFIG.dialog,
        isEnabled: true,
        source: 'microphoneAndSystem',
        isHeadphonesNoticeAcknowledged: true,
      },
    })
    const wrapper = mount(DialogView, {
      global: { plugins: [i18n, desktop.pinia] },
    })

    expect(wrapper.find('.dialog-headphones-notice').exists()).toBe(false)
  })

  it('does not render headphones notice for computer sound source', async () => {
    desktop.setUserConfig({
      dialog: {
        ...DEFAULT_USER_CONFIG.dialog,
        isEnabled: true,
        source: 'system',
        isHeadphonesNoticeAcknowledged: false,
      },
    })
    const wrapper = mount(DialogView, {
      global: { plugins: [i18n, desktop.pinia] },
    })

    expect(wrapper.find('.dialog-headphones-notice').exists()).toBe(false)
  })

  it('renders headphones hint in empty state for call source', async () => {
    desktop.setUserConfig({
      dialog: {
        ...DEFAULT_USER_CONFIG.dialog,
        isEnabled: true,
        source: 'microphoneAndSystem',
      },
    })
    const wrapper = mount(DialogView, {
      global: { plugins: [i18n, desktop.pinia] },
    })

    const emptyHint = wrapper.find('.dialog-empty-hint')
    expect(emptyHint.exists()).toBe(true)
    expect(emptyHint.text()).toContain(
      i18n.global.t('dialog.emptyHeadphonesHint')
    )
  })

  it('renders content search bar when isSearchOpen is true', async () => {
    const wrapper = mount(DialogView, {
      global: { plugins: [i18n, desktop.pinia] },
    })

    expect(wrapper.findComponent({ name: 'ContentSearchBar' }).exists()).toBe(
      false
    )

    const dialogStore = useDialogStore()
    dialogStore.openSearch()
    await flushPromises()

    expect(wrapper.findComponent({ name: 'ContentSearchBar' }).exists()).toBe(
      true
    )
  })

  it('loads an old pending translation as interrupted and preserves its saved language', async () => {
    desktop.backend.dialogs.push({
      id: 'saved-dialog',
      title: '',
      source: 'system',
      startedAt: 1000,
      updatedAt: 2000,
      translationTargetLanguage: 'ru',
      segments: [
        {
          id: 'segment-1',
          side: 'remote',
          startMs: 1000,
          endMs: 2000,
          text: 'Hello',
          translationState: 'pending',
        },
      ],
    })
    const dialog = useDialogStore()
    expect(await dialog.openDialog('saved-dialog')).toBe('opened')
    expect(dialog.segments[0].translationState).toBe('interrupted')
    await dialog.updateConfig({ translationTargetLanguage: 'es' })
    expect(dialog.effectiveTranslationLanguage).toBe('ru')
    expect(dialog.startsNewDialogForLanguage).toBe(true)
    expect(desktop.backend.dialogs[0].translationTargetLanguage).toBe('ru')
  })

  it('offers to translate the last words of a broken connection again', async () => {
    desktop.backend.dialogs.push({
      id: 'cut-dialog',
      title: '',
      source: 'system',
      startedAt: 1000,
      updatedAt: 2000,
      translationTargetLanguage: 'ru',
      segments: [
        {
          id: 'segment-1',
          side: 'remote',
          startMs: 1000,
          endMs: 2000,
          text: 'So the release',
          isIncomplete: true,
          translationState: 'idle',
        },
        {
          id: 'segment-2',
          side: 'me',
          startMs: 3000,
          endMs: 4000,
          text: 'Mine',
          isIncomplete: true,
          translationState: 'idle',
        },
      ],
    })
    const dialog = useDialogStore()
    expect(await dialog.openDialog('cut-dialog')).toBe('opened')
    expect(dialog.segments.map((segment) => segment.translationState)).toEqual([
      'interrupted',
      'idle',
    ])
  })

  it('tells of dialog settings that could not be saved', async () => {
    const dialog = useDialogStore()
    desktop.backend.handle('save_user_config', () => {
      throw new FakeDesktopError({
        code: 'operationFailed',
        message: 'disk full',
      })
    })
    expect(await dialog.updateConfig({ isTranslationOnly: true })).toBe(false)
    expect(useToastStore().toasts.map((toast) => toast.message)).toContain(
      i18n.global.t('toast.settingsSaveFailed')
    )
  })

  it('closes a notice and remembers where the desktop hid the subtitles', async () => {
    const dialog = useDialogStore()
    dialog.errorText = 'Some audio was skipped'
    const wrapper = mount(DialogView, {
      global: { plugins: [i18n, desktop.pinia] },
    })
    await wrapper.find('.dialog-error-dismiss').trigger('click')
    expect(dialog.errorText).toBe('')
    expect(wrapper.find('.dialog-error').exists()).toBe(false)

    dialog.isSubtitlesShown = true
    const geometry = { x: 10, y: 20, width: 600, height: 120 }
    await desktop.emit('app://subtitles-hidden', geometry)
    await flushPromises()
    expect(dialog.isSubtitlesShown).toBe(false)
    expect(desktop.backend.userConfig.dialog?.compactGeometry).toEqual(geometry)
    wrapper.unmount()
  })

  it('hides a subtitles window whose show command finished after disabling development mode', async () => {
    const dialog = useDialogStore()
    dialog.status = 'running'
    const entered = deferred()
    const show = deferred()
    const hide = vi.fn(() => null)
    desktop.backend.handle('publish_subtitles', () => undefined)
    desktop.backend.handle('show_subtitles', () => {
      entered.resolve()
      return show.promise
    })
    desktop.backend.handle('hide_subtitles', hide)

    const showing = dialog.showSubtitles()
    await entered.promise
    desktop.setUserConfig({ isInDevelopment: false })
    await flushPromises()
    show.resolve()
    await showing
    await flushPromises()
    expect(hide).toHaveBeenCalledOnce()
    expect(dialog.isSubtitlesShown).toBe(false)
  })

  it('refreshes an open recording after its file arrives', async () => {
    const file = 'call.opus'
    desktop.backend.dialogs.push({
      id: 'recorded-dialog',
      title: '',
      source: 'system',
      startedAt: 1000,
      updatedAt: 2000,
      translationTargetLanguage: '',
      segments: [],
      recordingFiles: [file],
      sessionBreaks: [
        {
          id: 'break-1',
          timestampMs: 1000,
          isRecording: true,
          recordingFile: file,
        },
      ],
    })
    let exists = false
    desktop.backend.handle('check_dialog_recordings', ({ files }) =>
      files.map(() => exists)
    )
    vi.useFakeTimers()
    const wrapper = mount(DialogView, {
      global: { plugins: [i18n, desktop.pinia] },
    })
    try {
      const dialog = useDialogStore()
      expect(await dialog.openDialog('recorded-dialog')).toBe('opened')
      expect(dialog.recordingExists[file]).toBe(false)
      exists = true
      await vi.advanceTimersByTimeAsync(15_000)
      expect(dialog.recordingExists[file]).toBe(true)
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('drains the current dialog snapshot before deleting and leaves it detached', async () => {
    const id = 'saved-dialog'
    desktop.backend.dialogs.push({
      id,
      title: 'Before',
      source: 'system',
      startedAt: 1000,
      updatedAt: 2000,
      translationTargetLanguage: '',
      segments: [],
      recordingFiles: ['call.opus'],
    })
    const dialog = useDialogStore()
    expect(await dialog.openDialog(id)).toBe('opened')
    dialog.currentDialogTitle = 'Changed'
    const { promise, resolve } = deferred()
    desktop.backend.handle('save_dialog', () => promise)
    const remove = vi.fn(() => {
      const removed = desktop.backend.dialogs[0]
      desktop.backend.dialogs = []
      return removed
    })
    desktop.backend.handle('delete_dialog', remove)
    const history = useDialogHistoryStore()
    const removing = history.removeDialog(id)

    await flushPromises()
    expect(remove).not.toHaveBeenCalled()
    expect(await dialog.openDialog(id)).toBe('cancelled')
    resolve()
    await expect(removing).resolves.toBe(true)
    expect(remove).toHaveBeenCalledOnce()
    expect(dialog.currentDialogId).toBeNull()
    await dialog.stopAndSave()
    expect(desktop.backend.dialogs).toEqual([])
    await history.dispose()
  })

  it('does not render headphones hint in empty state for computer sound source', async () => {
    desktop.setUserConfig({
      dialog: {
        ...DEFAULT_USER_CONFIG.dialog,
        isEnabled: true,
        source: 'system',
      },
    })
    const wrapper = mount(DialogView, {
      global: { plugins: [i18n, desktop.pinia] },
    })

    expect(wrapper.find('.dialog-empty-hint').exists()).toBe(false)
  })
})
