import { flushPromises, mount } from '@vue/test-utils'
import type { AiProfile } from '@tyco/shared'
import { expect, it, vi } from 'vitest'

import { useAiProfilesStore } from '../../stores/ai-profiles'
import { loadFakeDesktop } from '../../test/install-fake-desktop'
import ChatProfileProjects from './ChatProfileProjects.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

it('uses the current project grant and isolates matching project IDs in chat', async () => {
  const desktop = await loadFakeDesktop()
  try {
    let profile: AiProfile = {
      id: 'writer',
      name: 'Writer',
      memoryMode: 'auto',
      projectPermissions: {},
      createdAt: 1,
      updatedAt: 1,
      revision: 'r1',
    }
    desktop.backend.handle('list_ai_profiles', () => [profile])
    desktop.backend.handle('save_ai_profile', ({ profile: updated }) => {
      profile = updated
      return 'r2'
    })
    desktop.backend.handle('list_ai_projects', () =>
      ['notes', 'archive:notes'].map((id) => ({
        id,
        name: 'Notes',
        isExternal: false,
        createdAt: 1,
        updatedAt: 1,
      }))
    )
    const store = useAiProfilesStore()
    await store.loadAll()
    const wrapper = mount(ChatProfileProjects, {
      props: { profile: store.getProfile(profile.id)! },
      global: { plugins: [desktop.pinia], stubs: { AppIcon: true } },
    })
    await flushPromises()
    expect(wrapper.findAll('li')).toHaveLength(0)

    await store.setProjectAccess(profile.id, 'notes', 'read')
    await wrapper.setProps({ profile: store.getProfile(profile.id)! })
    expect(wrapper.findAll('li')).toHaveLength(1)
    await wrapper
      .get('button[aria-label="chat.newProjectChat"]')
      .trigger('click')
    expect(wrapper.emitted('start-project-chat')).toEqual([['notes']])

    await store.setProjectAccess(profile.id, 'notes', undefined)
    await wrapper.setProps({ profile: store.getProfile(profile.id)! })
    expect(wrapper.findAll('li')).toHaveLength(0)
    expect(profile.projectPermissions).toEqual({})
    wrapper.unmount()
  } finally {
    desktop.dispose()
  }
})
