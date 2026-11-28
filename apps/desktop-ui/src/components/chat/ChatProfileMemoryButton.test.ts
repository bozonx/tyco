import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileMemoryJournalEntry } from '@tyco/shared'

import {
  installFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import ChatProfileMemoryButton from './ChatProfileMemoryButton.vue'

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

/** The listener falls through to the button, as it does to the real one */
const clickable = {
  props: ['disabled'],
  template: '<button :disabled="disabled"><slot /></button>',
}

describe('ChatProfileMemoryButton', () => {
  let desktop: TestDesktop

  beforeEach(() => {
    desktop = installFakeDesktop()
  })

  afterEach(() => desktop.dispose())

  function mountButton() {
    return mount(ChatProfileMemoryButton, {
      props: { profileId: 'doc', icon: 'mdi:brain', label: 'Memory: auto' },
      attachTo: document.body,
      global: {
        plugins: [desktop.pinia],
        stubs: { AppIcon: true, IconButton: clickable, Button: clickable },
      },
    })
  }

  it('shows the latest changes and opens the journal of the newest', async () => {
    desktop.backend.handle('list_ai_profile_memory_changes', () => [
      change({ added: ['- Prefers tea'], journalFile: '2026-11_laptop.log' }),
      change({ kind: 'replace', removed: ['- Old fact'] }),
    ])
    const wrapper = mountButton()
    await wrapper.find('button').trigger('click')
    await flushPromises()

    expect(desktop.backend.callsOf('list_ai_profile_memory_changes')).toEqual([
      { profileId: 'doc', limit: 5 },
    ])
    expect(wrapper.text()).toContain('Prefers tea')
    expect(wrapper.text()).toContain('memoryJournal.kind.replace · core.md')
    expect(wrapper.find('.is-removal').text()).toBe('Old fact')

    const openButton = wrapper
      .findAll('button')
      .find((button) => button.text() === 'memoryJournal.openLatest')!
    await openButton.trigger('click')
    await flushPromises()
    expect(desktop.backend.callsOf('open_ai_profile_memory_journal')).toEqual([
      { profileId: 'doc', file: '2026-11_laptop.log' },
    ])
    wrapper.unmount()
  })

  it('says when nothing was saved and cannot open a journal', async () => {
    const wrapper = mountButton()
    await wrapper.find('button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('memoryJournal.recentEmpty')
    const openButton = wrapper
      .findAll('button')
      .find((button) => button.text() === 'memoryJournal.openLatest')!
    expect(openButton.attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('hands the settings to the sidebar', async () => {
    const wrapper = mountButton()
    await wrapper.find('button').trigger('click')
    await flushPromises()
    const settingsButton = wrapper
      .findAll('button')
      .find((button) => button.text() === 'chat.profileSettings')!
    await settingsButton.trigger('click')
    expect(wrapper.emitted('openSettings')).toHaveLength(1)
    wrapper.unmount()
  })
})
