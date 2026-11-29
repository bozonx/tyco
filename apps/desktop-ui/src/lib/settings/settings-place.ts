/**
 * Where the settings were left: the open tab and the AI workspace shown on the
 * AI profiles tab. Opening the settings again returns there. Kept in the local
 * storage of this device, not in the config: it is a place, not a setting.
 */
export const SETTINGS_TAB_STORAGE_KEY = 'tyco:settings-tab'
export const SETTINGS_WORKSPACE_STORAGE_KEY = 'tyco:settings-workspace'

type ReadableStorage = Pick<Storage, 'getItem'> | null | undefined
type WritableStorage =
  Pick<Storage, 'setItem' | 'removeItem'> | null | undefined

function readItem(storage: ReadableStorage, key: string): string {
  if (!storage) return ''
  try {
    return storage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

function writeItem(storage: WritableStorage, key: string, value: string) {
  if (!storage) return
  try {
    if (value) storage.setItem(key, value)
    else storage.removeItem(key)
  } catch {
    // a full or blocked storage only forgets the place
  }
}

/** The settings tab last open, empty when none was kept */
export const readStoredSettingsTab = (storage: ReadableStorage) =>
  readItem(storage, SETTINGS_TAB_STORAGE_KEY)

export const writeStoredSettingsTab = (storage: WritableStorage, tab: string) =>
  writeItem(storage, SETTINGS_TAB_STORAGE_KEY, tab)

/** The AI workspace last shown, empty for the main one */
export const readStoredSettingsWorkspace = (storage: ReadableStorage) =>
  readItem(storage, SETTINGS_WORKSPACE_STORAGE_KEY)

export const writeStoredSettingsWorkspace = (
  storage: WritableStorage,
  workspaceId: string
) => writeItem(storage, SETTINGS_WORKSPACE_STORAGE_KEY, workspaceId)

/** The browser storage, absent outside a window */
export function browserStorage(): Storage | undefined {
  try {
    return typeof window !== 'undefined' ? window.localStorage : undefined
  } catch {
    return undefined
  }
}
