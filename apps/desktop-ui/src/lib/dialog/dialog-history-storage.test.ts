import { DEFAULT_USER_CONFIG, type Dialog } from '@tyco/shared'
import { describe, expect, it, vi } from 'vitest'

import {
  createIpcDialogStorageDriver,
  dialogHistoryConfig,
  dialogHistoryRetentionChoices,
  isDialogHistoryEnabled,
} from './dialog-history-storage'

const sampleDialog: Dialog = {
  id: '2026-11-25_14-03-05_a1b2c3',
  title: 'Sync',
  startedAt: 1000,
  updatedAt: 2000,
  source: 'microphoneAndSystem',
  translationTargetLanguage: 'ru',
  segments: [],
  sessionBreaks: [],
  recordingFiles: [],
  incompleteRecordingFiles: [],
}

describe('dialog-history-storage', () => {
  it('resolves dialog history config defaults and enabled state', () => {
    expect(dialogHistoryConfig(null)).toEqual({ storage: 'disk' })
    expect(isDialogHistoryEnabled(null)).toBe(true)
    expect(
      isDialogHistoryEnabled({
        ...DEFAULT_USER_CONFIG,
        dialog: {
          ...DEFAULT_USER_CONFIG.dialog,
          history: { storage: 'session' },
        },
      })
    ).toBe(false)
    expect(dialogHistoryRetentionChoices(14)).toEqual([0, 7, 14, 30, 90, 365])
  })

  it('delegates all CRUD operations over the IPC history api', async () => {
    const call = vi.fn().mockImplementation(async (command: string) => {
      if (command === 'list_dialogs') return { success: true, result: [] }
      if (command === 'get_dialog')
        return { success: true, result: sampleDialog }
      if (command === 'delete_dialog')
        return { success: true, result: sampleDialog }
      if (command === 'search_dialogs')
        return { success: true, result: [sampleDialog.id] }
      return { success: true, result: undefined }
    })

    const driver = createIpcDialogStorageDriver({ call })

    expect(await driver.listDialogs()).toEqual([])
    expect(await driver.getDialog(sampleDialog.id)).toEqual(sampleDialog)
    await driver.saveDialog(sampleDialog)
    await driver.saveDialog(sampleDialog, true)
    await driver.renameDialog(sampleDialog.id, 'Renamed')
    expect(await driver.deleteDialog(sampleDialog.id)).toEqual(sampleDialog)
    await driver.releaseDialogRecordings(sampleDialog.id)
    expect(await driver.searchDialogs('sync')).toEqual([sampleDialog.id])
    await driver.clearDialogs()

    expect(call).toHaveBeenCalledWith('save_dialog', { dialog: sampleDialog })
    expect(call).toHaveBeenCalledWith('save_dialog', {
      dialog: sampleDialog,
      isRestore: true,
    })
    expect(call).toHaveBeenCalledWith('rename_dialog', {
      id: sampleDialog.id,
      title: 'Renamed',
    })
    expect(call).toHaveBeenCalledWith('release_dialog_recordings', {
      id: sampleDialog.id,
    })
    expect(call).toHaveBeenCalledWith('clear_dialogs')
  })
})
