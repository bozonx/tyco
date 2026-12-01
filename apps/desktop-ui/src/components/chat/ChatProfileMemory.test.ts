import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiProfile, ProfileMemoryJournalEntry } from '@tyco/shared'

import {
  installFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import ChatProfileMemory from './ChatProfileMemory.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ locale: { value: 'en-US' }, t: (key: string) => key }),
}))

const { goToProfileMemory } = vi.hoisted(() => ({ goToProfileMemory: vi.fn() }))

vi.mock('../../navigation', () => ({ appNavigation: { goToProfileMemory } }))

const change = (
  patch: Partial<ProfileMemoryJournalEntry>
): ProfileMemoryJournalEntry => ({
  journalFile: '2026-11_desk.log',
  timestampMs: Date.parse('2026-11-28T10:00:00Z'),
  kind: 'add',
  file: 'core.md',
  added: [],
  removed: [],
  ...patch,
})

const profile = (patch: Partial<AiProfile> = {}): AiProfile => ({
  id: 'doc',
  name: 'Doc',
  memoryMode: 'auto',
  projectPermissions: {},
  createdAt: 1,
  updatedAt: 1,
  ...patch,
})

describe('ChatProfileMemory', () => {
  let desktop: TestDesktop

  beforeEach(() => {
    goToProfileMemory.mockClear()
    desktop = installFakeDesktop()
  })

  afterEach(() => {
    desktop.dispose()
    document.body.innerHTML = ''
  })

  function mountMemory(patch: Partial<AiProfile> = {}) {
    return mount(ChatProfileMemory, {
      props: { profile: profile(patch) },
      attachTo: document.body,
      global: { plugins: [desktop.pinia], stubs: { AppIcon: true } },
    })
  }

  const memory = () => document.querySelector<HTMLElement>('.profile-memory')!

  it('shows the latest memory changes, each opening its file', async () => {
    desktop.backend.handle('list_ai_profile_memory_changes', () => [
      change({ file: 'tools.md', added: ['- Uses pnpm'] }),
    ])
    const wrapper = mountMemory()
    await flushPromises()

    expect(desktop.backend.callsOf('list_ai_profile_memory_changes')).toEqual([
      { profileId: 'doc', limit: 5 },
    ])
    expect(memory().textContent).toContain('Uses pnpm')
    memory().querySelector<HTMLElement>('.memory-change-file')!.click()
    expect(goToProfileMemory).toHaveBeenNthCalledWith(1, 'doc', 'tools.md')

    await wrapper.get('.profile-memory-link').trigger('click')
    expect(goToProfileMemory).toHaveBeenNthCalledWith(2, 'doc', undefined)
    await wrapper
      .get('[aria-label="nav.settings · chat.sidebarMemory"]')
      .trigger('click')
    expect(goToProfileMemory).toHaveBeenNthCalledWith(3, 'doc', undefined)
    expect(wrapper.find('.profile-memory-indicator').exists()).toBe(false)
    await wrapper.setProps({ profile: profile({ memoryMode: 'read-only' }) })
    expect(
      wrapper.get('.profile-memory-indicator').attributes('aria-label')
    ).toBe('settings.profileMemoryModeReadOnly')
    wrapper.unmount()
  })

  it('reads no changes of a memory that is off', async () => {
    const wrapper = mountMemory({ memoryMode: 'off' })
    await flushPromises()
    expect(desktop.backend.callsOf('list_ai_profile_memory_changes')).toEqual(
      []
    )
    expect(memory().querySelector('.profile-memory-changes')).toBeNull()
    wrapper.unmount()
  })
})
