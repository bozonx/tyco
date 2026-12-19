import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import { createTestSettingsContext } from '../../test/settings-context'
import SettingsHistoryTab from './SettingsHistoryTab.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

describe('SettingsHistoryTab.vue', () => {
  it('shows dialog history and the profile link only in development mode', () => {
    const mountTab = (isInDevelopment: boolean) =>
      mount(SettingsHistoryTab, {
        global: {
          provide: createTestSettingsContext({ isInDevelopment }).provide,
          stubs: {
            SettingsEditorHistorySection: {
              template: '<div class="editor-history-stub" />',
            },
            SettingsDialogHistorySection: {
              template: '<div class="dialog-history-stub" />',
            },
            SettingsChatHistorySection: {
              template: '<div class="chat-history-stub" />',
            },
          },
        },
      })

    expect(mountTab(true).find('.editor-history-stub').exists()).toBe(true)
    expect(mountTab(false).find('.editor-history-stub').exists()).toBe(true)
    expect(mountTab(true).find('.dialog-history-stub').exists()).toBe(true)
    expect(mountTab(false).find('.dialog-history-stub').exists()).toBe(false)
    expect(mountTab(true).text()).toContain('settings.aiProfilesTab')
    expect(mountTab(false).text()).not.toContain('settings.aiProfilesTab')
    expect(mountTab(false).findAll('.chat-history-stub')).toHaveLength(1)
  })
})
