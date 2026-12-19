import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  installFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import { createTestSettingsContext } from '../../test/settings-context'
import SettingsChatPromptsTab from './SettingsChatPromptsTab.vue'
import type { UserConfig } from '@tyco/shared'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

describe('SettingsChatPromptsTab', () => {
  let desktop: TestDesktop

  beforeEach(() => {
    desktop = installFakeDesktop({}, 'main')
    desktop.backend.handle('list_ai_profiles', () => [
      { id: 'writer', name: 'Writer' } as never,
    ])
  })

  afterEach(() => {
    desktop.dispose()
  })

  const mountTab = (config: Partial<UserConfig> = {}) => {
    const context = createTestSettingsContext({
      isInDevelopment: true,
      ...config,
    })
    const wrapper = mount(SettingsChatPromptsTab, {
      global: {
        plugins: [desktop.pinia],
        provide: context.provide,
        stubs: { ConfirmModal: true, Teleport: true },
      },
    })
    return { context, wrapper }
  }

  it('adds a prompt of every profile and sets its profile', async () => {
    const { context, wrapper } = mountTab()
    await flushPromises()
    expect(wrapper.text()).toContain('chatPrompts.empty')

    const addButton = wrapper
      .findAll('button')
      .find((button) => button.text() === 'settings.addChatPrompt')
    await addButton!.trigger('click')

    expect(context.draft.value.chatPrompts.items).toEqual([
      {
        id: expect.stringMatching(/^chat-prompt-[a-f0-9-]{36}$/),
        name: '',
        rule: '',
        profileId: '',
      },
    ])
    await wrapper.get('[role="combobox"]').trigger('click')
    const options = wrapper.findAll('[role="option"]')
    expect(options.map((option) => option.text())).toEqual([
      'chatPrompts.everyProfile',
      'Writer',
    ])
    await options[1].trigger('click')
    expect(context.draft.value.chatPrompts.items[0]?.profileId).toBe('writer')
  })

  it('warns about a prompt whose profile is gone', async () => {
    const config = {
      chatPrompts: {
        items: [{ id: 'a', name: 'A', rule: 'Do it', profileId: 'gone' }],
      },
    }
    desktop.setUserConfig(config)
    const { wrapper } = mountTab(config)
    await flushPromises()
    expect(wrapper.text()).toContain('chatPrompts.profileMissing')
    expect(wrapper.get('[role="combobox"]').text()).toBe(
      'chatPrompts.missingProfile'
    )
  })

  it('removes a non-empty prompt only upon confirmation and drops its actions', async () => {
    const { context, wrapper } = mountTab({
      chatPrompts: {
        items: [
          { id: 'a', name: 'A', rule: 'Do it', profileId: '' },
          { id: 'b', name: 'B', rule: 'Do that', profileId: '' },
        ],
      },
      actionPages: [
        {
          inputMode: 'selection',
          slots: {
            q: { type: 'chatPrompt', promptId: 'a' },
            w: { type: 'chatPrompt', promptId: 'b' },
          },
        },
      ],
      customActionSlots: [
        { action: { type: 'chatPrompt', promptId: 'a' }, takesSelection: true },
      ],
    })
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((button) => button.attributes('aria-label') === 'common.delete')!
      .trigger('click')

    // Still not deleted before confirmation
    expect(
      context.draft.value.chatPrompts.items.map((item) => item.id)
    ).toEqual(['a', 'b'])

    // Confirm removal
    const modal = wrapper.findComponent({ name: 'ConfirmModal' })
    expect(modal.props('open')).toBe(true)
    modal.vm.$emit('confirm')
    await flushPromises()

    const draft = context.draft.value
    expect(draft.chatPrompts.items.map((item) => item.id)).toEqual(['b'])
    expect(draft.actionPages[0]?.slots).toEqual({
      w: { type: 'chatPrompt', promptId: 'b' },
    })
    expect(draft.customActionSlots[0]?.action).toBeNull()
  })

  it('removes an empty prompt immediately without confirmation', async () => {
    const { context, wrapper } = mountTab({
      chatPrompts: {
        items: [
          { id: 'empty', name: '', rule: '', profileId: '' },
          { id: 'b', name: 'B', rule: 'Do that', profileId: '' },
        ],
      },
    })
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((button) => button.attributes('aria-label') === 'common.delete')!
      .trigger('click')

    const modal = wrapper.findComponent({ name: 'ConfirmModal' })
    expect(modal.props('open')).toBe(false)
    expect(
      context.draft.value.chatPrompts.items.map((item) => item.id)
    ).toEqual(['b'])
  })

  it('tells that a named prompt without a text is not in the menu', async () => {
    const { wrapper } = mountTab({
      chatPrompts: {
        items: [{ id: 'b', name: 'B', rule: ' ', profileId: '' }],
      },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('settings.itemWithoutTextHint')
  })

  it('shows a failed profile load with a retry', async () => {
    desktop.backend.handle('list_ai_profiles', () => {
      throw new Error('Workspace unavailable')
    })
    const { wrapper } = mountTab({
      chatPrompts: {
        items: [{ id: 'a', name: 'A', rule: 'Do', profileId: 'writer' }],
      },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('Workspace unavailable')
    expect(wrapper.text()).toContain('common.retry')
  })

  it('shows workspaceDisconnectedHint instead of profileMissing for disconnected workspaces', async () => {
    desktop.backend.handle('list_ai_workspaces', () => [
      {
        workspaceId: 'v1',
        name: 'Work',
        isMain: false,
        status: 'disconnected',
      } as never,
    ])
    const { wrapper } = mountTab({
      chatPrompts: {
        items: [
          {
            id: 'a',
            name: 'Work prompt',
            rule: 'Summarize',
            profileId: 'p1',
            vaultId: 'v1',
          },
        ],
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('chatPrompts.workspaceDisconnectedHint')
    expect(wrapper.text()).not.toContain('chatPrompts.profileMissing')
    expect(wrapper.get('[role="combobox"]').text()).toBe(
      'chatPrompts.workspaceDisconnected'
    )
  })

  it('omits vaultId when switching a prompt back to a main-workspace profile', async () => {
    const { context, wrapper } = mountTab({
      chatPrompts: {
        items: [
          {
            id: 'a',
            name: 'Work prompt',
            rule: 'Summarize',
            profileId: 'p1',
            vaultId: 'v1',
          },
        ],
      },
    })
    await flushPromises()

    await wrapper.get('[role="combobox"]').trigger('click')
    const writerOption = wrapper
      .findAll('[role="option"]')
      .find((option) => option.text() === 'Writer')
    await writerOption!.trigger('click')

    const updated = context.draft.value.chatPrompts.items[0]
    expect(updated).toEqual({
      id: 'a',
      name: 'Work prompt',
      rule: 'Summarize',
      profileId: 'writer',
    })
    expect('vaultId' in updated!).toBe(false)
  })
})
