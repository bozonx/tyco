import { flushPromises, mount } from '@vue/test-utils'
import type { WorkspaceInfo } from '@tyco/shared'
import { expect, it, vi } from 'vitest'

import { useAiProfilesStore } from '../../stores/ai-profiles'
import { loadFakeDesktop } from '../../test/install-fake-desktop'
import { createTestSettingsContext } from '../../test/settings-context'
import SettingsWorkspaceHistorySection from './SettingsWorkspaceHistorySection.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

it('changes history settings silently and clears only the selected workspace after confirmation', async () => {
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
    desktop.backend.handle('list_ai_profiles', () =>
      ['writer', 'archive:writer'].map((id) => ({
        id,
        name: 'Writer',
        memoryMode: 'off',
        projectPermissions: {},
        createdAt: 1,
        updatedAt: 1,
      }))
    )
    desktop.backend.handle('list_chats', () => [
      { id: 'notes', title: 'Notes', lastMessageAt: 1 },
    ])
    await useAiProfilesStore().loadAll()
    const wrapper = mount(SettingsWorkspaceHistorySection, {
      props: { workspace },
      global: {
        provide: createTestSettingsContext().provide,
        plugins: [desktop.pinia],
        stubs: { AppIcon: true, FieldSelect: true, ConfirmModal: true },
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
    const clear = wrapper.getComponent({ name: 'SettingsHistoryClear' })
    await clear.get('button').trigger('click')
    const confirm = clear.getComponent({ name: 'ConfirmModal' })
    expect(confirm.props('open')).toBe(true)
    expect(desktop.backend.callsOf('clear_chats')).toEqual([])
    confirm.vm.$emit('confirm')
    await flushPromises()
    expect(desktop.backend.callsOf('clear_chats')).toEqual([
      { profileId: 'archive:writer' },
    ])
    wrapper.unmount()
  } finally {
    desktop.dispose()
  }
})
