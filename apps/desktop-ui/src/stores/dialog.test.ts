import { DEFAULT_USER_CONFIG } from '@tyco/shared'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { FakeDesktopError } from '../test/fake-desktop-backend'
import { loadFakeDesktop, type TestDesktop } from '../test/install-fake-desktop'
import { useDialogStore } from './dialog'

describe('useDialogStore', () => {
  let desktop: TestDesktop

  beforeEach(async () => {
    desktop = await loadFakeDesktop({
      userConfig: {
        ...DEFAULT_USER_CONFIG,
        isInDevelopment: true,
        dialog: {
          ...DEFAULT_USER_CONFIG.dialog,
          isEnabled: true,
          translationTargetLanguage: 'es',
          remoteLanguage: 'en-US',
        },
      },
    })
  })

  afterEach(() => {
    desktop.dispose()
  })

  it('rolls back currentDialogTitle when renameDialog fails', async () => {
    const dialog = useDialogStore()
    dialog.currentDialogId = 'dlg-1'
    dialog.currentDialogTitle = 'Original'
    desktop.backend.handle('rename_dialog', () => {
      throw new FakeDesktopError({
        code: 'operationFailed',
        message: 'disk full',
      })
    })

    await expect(dialog.renameDialog('dlg-1', 'Updated')).rejects.toThrow()
    expect(dialog.currentDialogTitle).toBe('Original')
  })

  it('resets pinned language state if initial start fails on an empty dialog', async () => {
    const dialog = useDialogStore()
    desktop.backend.handle('start_voice_capture', () => {
      throw new FakeDesktopError({
        code: 'operationFailed',
        message: 'no device',
      })
    })

    await dialog.start()
    expect(dialog.currentDialogId).toBeNull()

    // Changing config should now take effect immediately because the failed
    // empty start did not leave currentTranslationLanguage pinned.
    desktop.setUserConfig({
      dialog: {
        ...DEFAULT_USER_CONFIG.dialog,
        isEnabled: true,
        translationTargetLanguage: 'fr',
      },
    })
    expect(dialog.effectiveTranslationLanguage).toBe('fr')
  })
})
