import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  installFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import { MenuModals, useMenuModalsStore } from '../../stores/menu-modals'
import { FakeDesktopError } from '../../test/fake-desktop-backend'
import ChatPromptsMenu from './ChatPromptsMenu.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

describe('ChatPromptsMenu', () => {
  let desktop: TestDesktop

  beforeEach(() => {
    desktop = installFakeDesktop({}, 'quick')
    desktop.backend.handle('hide_window', () => undefined)
    desktop.backend.handle('open_main_chat', () => undefined)
    desktop.backend.handle('list_ai_profiles', () => [])
    desktop.setUserConfig({
      chatPrompts: {
        items: [
          {
            id: 'item-1',
            name: 'Summarize',
            rule: 'Summarize this in 3 bullet points',
            profileId: '',
          },
          {
            id: 'item-2',
            name: 'Critique',
            rule: 'Critique this code',
            profileId: 'gone',
          },
          { id: 'item-3', name: 'Empty', rule: '  ', profileId: '' },
        ],
      },
    })
  })

  afterEach(() => {
    desktop.dispose()
  })

  const mountMenu = (props: Record<string, unknown> = {}) =>
    mount(ChatPromptsMenu, {
      props: { text: 'Some sample text', ...props },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          TextPreview: {
            props: ['text'],
            template: '<div class="text-preview">{{ text }}</div>',
          },
          ActionOverlayLayout: {
            name: 'ActionOverlayLayout',
            template:
              '<div class="layout"><slot name="preview" /><slot name="actions" /></div>',
          },
        },
      },
      attachTo: document.body,
    })

  const names = (wrapper: ReturnType<typeof mountMenu>) =>
    wrapper.findAll('.chat-prompt-name').map((cell) => cell.text())

  it('lists the prompts with a text and the context', async () => {
    const wrapper = mountMenu()
    await flushPromises()
    expect(wrapper.find('textarea').element.value).toBe('Some sample text')
    expect(names(wrapper)).toEqual(['Summarize', 'Critique'])
    expect(wrapper.text()).toContain('chatPrompts.missingProfile')
    wrapper.unmount()
  })

  it('runs a prompt as a quick request, without a profile that is gone', async () => {
    const wrapper = mountMenu()
    await flushPromises()
    const menuModalsStore = useMenuModalsStore()

    await wrapper.find('.search-grid-search-input').setValue('crit')
    expect(names(wrapper)).toEqual(['Critique'])
    await wrapper
      .find('.search-grid-search-input')
      .trigger('keydown', { key: 'Enter' })

    expect(menuModalsStore.currentStep?.modal).toBe(MenuModals.QUICK_AI_REQUEST)
    expect(menuModalsStore.currentStep?.params).toEqual(
      expect.objectContaining({
        text: 'Some sample text',
        profileId: null,
        prompt: 'Critique this code',
      })
    )
    wrapper.unmount()
  })

  it('runs a prompt with its profile and without the removed context', async () => {
    desktop.backend.handle('list_ai_profiles', () => [
      { id: 'gone', name: 'Reviewer' } as never,
    ])
    const wrapper = mountMenu()
    await flushPromises()
    const menuModalsStore = useMenuModalsStore()

    await wrapper
      .find('button[aria-label="action.removeContext"]')
      .trigger('click')
    await wrapper
      .find('.search-grid-search-input')
      .trigger('keydown', { key: 'ArrowDown' })
    await wrapper
      .find('.search-grid-grid')
      .trigger('keydown', { key: 'w', code: 'KeyW' })

    expect(menuModalsStore.currentStep?.params).toEqual(
      expect.objectContaining({
        text: '',
        profileId: 'gone',
        prompt: 'Critique this code',
      })
    )
    wrapper.unmount()
  })

  it('offers retry and keeps profile prompts unavailable when listing profiles fails', async () => {
    desktop.backend.handle('list_ai_profiles', () => {
      throw new Error('Profiles unavailable')
    })
    const wrapper = mountMenu()
    await flushPromises()

    expect(names(wrapper)).toEqual(['Summarize'])
    expect(wrapper.text()).not.toContain('chatPrompts.missingProfile')
    desktop.backend.handle('list_ai_profiles', () => [
      { id: 'gone', name: 'Reviewer' } as never,
    ])
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'common.retry')!
      .trigger('click')
    await flushPromises()
    expect(names(wrapper)).toEqual(['Summarize', 'Critique'])
    expect(wrapper.text()).toContain('Reviewer')
    wrapper.unmount()
  })

  it('distinguishes a skipped unreadable profile from a deleted profile', async () => {
    desktop.backend.handle('get_ai_profile', () => {
      throw new FakeDesktopError({
        code: 'invalidData',
        message: 'Unreadable profile',
      })
    })

    const wrapper = mountMenu()
    await flushPromises()
    expect(names(wrapper)).toEqual(['Summarize'])
    expect(wrapper.text()).toContain('Unreadable profile')
    expect(wrapper.text()).not.toContain('chatPrompts.missingProfile')
    wrapper.unmount()
  })

  it('keeps context disabled on return and passes empty text to other actions', async () => {
    const menus = useMenuModalsStore()
    menus.nextModal(MenuModals.CHAT_PROMPTS, { text: 'Private text' })
    const wrapper = mountMenu({ ...menus.currentStep?.params })
    await wrapper.get('[aria-label="action.removeContext"]').trigger('click')
    expect(
      wrapper
        .getComponent({ name: 'ActionOverlayLayout' })
        .attributes('other-actions-text')
    ).toBe('')
    expect(menus.currentStep?.params).toMatchObject({
      text: 'Private text',
      isContextDisabled: true,
    })

    await wrapper.get('.search-grid-cell').trigger('click')
    expect(menus.currentStep?.params).toMatchObject({ text: '' })
    wrapper.unmount()
    menus.back()

    const back = mountMenu({ ...menus.currentStep?.params })
    expect(back.get('.context-restore-btn').text()).toBe(
      'action.restoreContext'
    )
    back.unmount()
  })

  it('points to the settings when there are no prompts', async () => {
    desktop.setUserConfig({ chatPrompts: { items: [] } })
    const wrapper = mountMenu()
    await flushPromises()
    expect(wrapper.find('.search-grid-empty').text()).toBe('chatPrompts.empty')
    expect(wrapper.text()).toContain('chatPrompts.emptyHint')
    wrapper.unmount()
  })

  it('allows editing the text and uses edited text for running a prompt', async () => {
    const wrapper = mountMenu()
    await flushPromises()
    const menuModalsStore = useMenuModalsStore()

    const textarea = wrapper.find('textarea')
    await textarea.setValue('Edited context for prompt')

    await wrapper.find('.search-grid-search-input').setValue('crit')
    await wrapper
      .find('.search-grid-search-input')
      .trigger('keydown', { key: 'Enter' })

    expect(menuModalsStore.currentStep?.modal).toBe(MenuModals.QUICK_AI_REQUEST)
    expect(menuModalsStore.currentStep?.params).toEqual(
      expect.objectContaining({
        text: 'Edited context for prompt',
        profileId: null,
        prompt: 'Critique this code',
      })
    )
    wrapper.unmount()
  })

  it('keeps ContextPreview mounted after clearing the editable text', async () => {
    const wrapper = mountMenu({ text: 'Initial context' })
    await flushPromises()

    const textarea = wrapper.find('textarea')
    expect(textarea.exists()).toBe(true)

    await textarea.setValue('')
    await flushPromises()

    expect(wrapper.find('textarea').exists()).toBe(true)
    wrapper.unmount()
  })
})
