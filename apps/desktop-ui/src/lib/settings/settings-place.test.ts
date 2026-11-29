import { describe, expect, it } from 'vitest'

import {
  SETTINGS_TAB_STORAGE_KEY,
  readStoredSettingsTab,
  readStoredSettingsWorkspace,
  writeStoredSettingsTab,
  writeStoredSettingsWorkspace,
} from './settings-place'

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  }
}

describe('settings place', () => {
  it('keeps the last tab and workspace', () => {
    const storage = memoryStorage()
    expect(readStoredSettingsTab(storage)).toBe('')
    writeStoredSettingsTab(storage, 'ai-profile:p1')
    writeStoredSettingsWorkspace(storage, 'w2')
    expect(readStoredSettingsTab(storage)).toBe('ai-profile:p1')
    expect(readStoredSettingsWorkspace(storage)).toBe('w2')
  })

  it('forgets an empty value', () => {
    const storage = memoryStorage()
    writeStoredSettingsTab(storage, 'llm')
    writeStoredSettingsTab(storage, '')
    expect(storage.map.has(SETTINGS_TAB_STORAGE_KEY)).toBe(false)
  })

  it('reads nothing from a missing or failing storage', () => {
    expect(readStoredSettingsTab(undefined)).toBe('')
    const failing = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {},
    }
    expect(readStoredSettingsWorkspace(failing)).toBe('')
    expect(() => writeStoredSettingsTab(failing, 'llm')).not.toThrow()
  })
})
