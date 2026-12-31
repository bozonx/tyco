import { flushPromises, mount } from '@vue/test-utils'
import type { WorkspaceInfo } from '@tyco/shared'
import { expect, it, vi } from 'vitest'

import { loadFakeDesktop } from '../../test/install-fake-desktop'
import { createTestSettingsContext } from '../../test/settings-context'
import SettingsWorkspaceHistorySection from './SettingsWorkspaceHistorySection.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

it('updates a connected workspace history without clearing saved chats', async () => {
  const desktop = await loadFakeDesktop()
  try {
    const workspace: WorkspaceInfo = {
      workspaceId: 'archive',
      name: 'Archive',
      path: '/archive',
      isMain: false,
      status: 'connected',
      isWritableByOthers: false,
      chatHistory: { storage: 'disk', retentionDays: 30 },
    }
    desktop.backend.handle('set_ai_workspace_chat_history', () => undefined)
    const wrapper = mount(SettingsWorkspaceHistorySection, {
      props: { workspace },
      global: {
        provide: createTestSettingsContext().provide,
        plugins: [desktop.pinia],
        stubs: { AppIcon: true, FieldSelect: true },
      },
    })
    wrapper
      .getComponent({ name: 'FieldSelect' })
      .vm.$emit('update:modelValue', 'session')
    await flushPromises()
    expect(desktop.backend.callsOf('set_ai_workspace_chat_history')).toEqual([
      {
        workspaceId: 'archive',
        chatHistory: { storage: 'session', retentionDays: 30 },
      },
    ])
    expect(desktop.backend.callsOf('clear_chats')).toEqual([])
    expect(desktop.backend.callsOf('delete_chat')).toEqual([])
    wrapper.unmount()
  } finally {
    desktop.dispose()
  }
})
