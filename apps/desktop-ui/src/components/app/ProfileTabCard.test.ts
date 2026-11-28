import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiProfile, ProfileMemoryJournalEntry } from '@tyco/shared'

import {
  installFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import ProfileTabCard from './ProfileTabCard.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ locale: { value: 'en-US' }, t: (key: string) => key }),
}))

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

describe('ProfileTabCard', () => {
  let desktop: TestDesktop
  const anchor = document.createElement('button')

  beforeEach(() => {
    desktop = installFakeDesktop()
    document.body.append(anchor)
  })

  afterEach(() => {
    desktop.dispose()
    anchor.remove()
    document.body.innerHTML = ''
  })

  function mountCard(patch: Partial<AiProfile> = {}) {
    return mount(ProfileTabCard, {
      props: { profile: profile(patch), anchor },
      attachTo: document.body,
      global: { plugins: [desktop.pinia], stubs: { AppIcon: true } },
    })
  }

  const card = () => document.querySelector<HTMLElement>('.profile-card')!

  it('shows the latest memory changes, each opening its file', async () => {
    desktop.backend.handle('list_ai_profile_memory_changes', () => [
      change({ file: 'tools.md', added: ['- Uses pnpm'] }),
    ])
    const wrapper = mountCard()
    await flushPromises()

    expect(desktop.backend.callsOf('list_ai_profile_memory_changes')).toEqual([
      { profileId: 'doc', limit: 5 },
    ])
    expect(card().textContent).toContain('Uses pnpm')
    card().querySelector<HTMLElement>('.memory-change-file')!.click()
    expect(wrapper.emitted('openMemory')).toEqual([['tools.md']])

    const open = [...card().querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'nav.openProfileMemory'
    )!
    open.click()
    expect(wrapper.emitted('openMemory')?.[1]).toEqual([])
    wrapper.unmount()
  })

  it('reads no changes of a memory that is off', async () => {
    const wrapper = mountCard({ memoryMode: 'off' })
    await flushPromises()
    expect(desktop.backend.callsOf('list_ai_profile_memory_changes')).toEqual(
      []
    )
    expect(card().querySelector('.profile-card-changes')).toBeNull()
    wrapper.unmount()
  })

  it('closes on Escape and tells when the pointer comes and goes', async () => {
    const wrapper = mountCard()
    await flushPromises()
    card().dispatchEvent(new PointerEvent('pointerenter'))
    card().dispatchEvent(new PointerEvent('pointerleave'))
    expect(wrapper.emitted('enter')).toHaveLength(1)
    expect(wrapper.emitted('leave')).toHaveLength(1)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })
})
