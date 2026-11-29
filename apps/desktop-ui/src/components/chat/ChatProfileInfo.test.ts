import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiProfile, ProfileMemoryJournalEntry } from '@tyco/shared'

import {
  installFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import ChatProfileInfo from './ChatProfileInfo.vue'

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

describe('ChatProfileInfo', () => {
  let desktop: TestDesktop

  beforeEach(() => {
    goToProfileMemory.mockClear()
    desktop = installFakeDesktop()
  })

  afterEach(() => {
    desktop.dispose()
    document.body.innerHTML = ''
  })

  function mountInfo(patch: Partial<AiProfile> = {}) {
    return mount(ChatProfileInfo, {
      props: { profile: profile(patch) },
      attachTo: document.body,
      global: { plugins: [desktop.pinia], stubs: { AppIcon: true } },
    })
  }

  const info = () => document.querySelector<HTMLElement>('.profile-info')!

  it('shows the latest memory changes, each opening its file', async () => {
    desktop.backend.handle('list_ai_profile_memory_changes', () => [
      change({ file: 'tools.md', added: ['- Uses pnpm'] }),
    ])
    const wrapper = mountInfo()
    await flushPromises()

    expect(desktop.backend.callsOf('list_ai_profile_memory_changes')).toEqual([
      { profileId: 'doc', limit: 5 },
    ])
    expect(info().textContent).toContain('Uses pnpm')
    info().querySelector<HTMLElement>('.memory-change-file')!.click()
    expect(goToProfileMemory).toHaveBeenNthCalledWith(1, 'doc', 'tools.md')

    const open = [...info().querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'nav.openProfileMemory'
    )!
    open.click()
    expect(goToProfileMemory).toHaveBeenNthCalledWith(2, 'doc', undefined)
    wrapper.unmount()
  })

  it('reads no changes of a memory that is off', async () => {
    const wrapper = mountInfo({ memoryMode: 'off' })
    await flushPromises()
    expect(desktop.backend.callsOf('list_ai_profile_memory_changes')).toEqual(
      []
    )
    expect(info().querySelector('.profile-info-changes')).toBeNull()
    wrapper.unmount()
  })
})
