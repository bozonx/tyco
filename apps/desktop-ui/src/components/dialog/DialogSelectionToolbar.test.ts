import { DEFAULT_USER_CONFIG } from '@tyco/shared'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { i18n } from '../../lib/i18n'
import { appNavigation } from '../../navigation'
import { useChatInputStore } from '../../stores/chat-input'
import { useDesktopStore } from '../../stores/desktop'
import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import { useDialogStore } from '../../stores/dialog'
import DialogSelectionToolbar from './DialogSelectionToolbar.vue'

describe('DialogSelectionToolbar.vue', () => {
  let desktop: TestDesktop

  beforeEach(async () => {
    desktop = await loadFakeDesktop({
      userConfig: {
        ...DEFAULT_USER_CONFIG,
        dialog: { ...DEFAULT_USER_CONFIG.dialog, isEnabled: true },
      },
    })
  })

  afterEach(() => {
    desktop.dispose()
  })

  it('renders active selection count and triggers actions', async () => {
    const dialog = useDialogStore()
    dialog.segments = [
      {
        id: 'turn-1',
        side: 'remote',
        startMs: 0,
        endMs: 1000,
        text: 'Hello',
        isFinal: true,
        translationState: 'idle',
      },
      {
        id: 'turn-2',
        side: 'me',
        startMs: 2000,
        endMs: 3000,
        text: 'Hi',
        isFinal: true,
        translationState: 'idle',
      },
    ]
    dialog.selectedTurnIds = ['turn-1', 'turn-2']

    const wrapper = mount(DialogSelectionToolbar, {
      global: { plugins: [i18n] },
    })

    expect(wrapper.text()).toContain('2 selected')

    const buttons = wrapper.findAll('button')
    // First button is clear (IconButton)
    const clearButton = buttons[0]
    await clearButton.trigger('click')
    expect(dialog.selectedTurnIds).toEqual([])
    wrapper.unmount()
  })

  it('does not clear selection on Escape when a menu is open', async () => {
    const dialog = useDialogStore()
    dialog.selectedTurnIds = ['turn-1']

    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    document.body.appendChild(menu)

    const wrapper = mount(DialogSelectionToolbar, {
      global: { plugins: [i18n] },
    })

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(dialog.selectedTurnIds).toEqual(['turn-1'])

    document.body.removeChild(menu)
    wrapper.unmount()
  })

  it('copies selected turns on Ctrl+C when no text is highlighted', async () => {
    const dialog = useDialogStore()
    dialog.segments = [
      {
        id: 'turn-1',
        side: 'remote',
        startMs: 0,
        endMs: 1000,
        text: 'Hello',
        isFinal: true,
        translationState: 'idle',
      },
    ]
    dialog.selectedTurnIds = ['turn-1']
    const copySpy = vi
      .spyOn(dialog, 'copySelected')
      .mockResolvedValue(undefined)

    const wrapper = mount(DialogSelectionToolbar, {
      global: { plugins: [i18n] },
    })

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'c',
        ctrlKey: true,
        cancelable: true,
      })
    )
    await flushPromises()
    expect(copySpy).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('triggers sendSelectedToActionMenu when clicking action menu button', async () => {
    const dialog = useDialogStore()
    dialog.segments = [
      {
        id: 'turn-1',
        side: 'me',
        startMs: 0,
        endMs: 1000,
        text: 'Hello',
        isFinal: true,
        translationState: 'idle',
      },
    ]
    dialog.selectedTurnIds = ['turn-1']
    const spy = vi
      .spyOn(dialog, 'sendSelectedToActionMenu')
      .mockResolvedValue(undefined as never)

    const wrapper = mount(DialogSelectionToolbar, {
      global: { plugins: [i18n] },
    })

    const buttons = wrapper.findAll('button')
    // Buttons: [Clear, Copy, To action menu] (To chat is hidden when isInDevelopment is false)
    const actionMenuBtn = buttons.find((b) => b.text() === 'To action menu')
    expect(actionMenuBtn).toBeDefined()
    expect(buttons.some((b) => b.text() === 'To chat')).toBe(false)
    await actionMenuBtn!.trigger('click')
    expect(spy).toHaveBeenCalledOnce()
  })

  it('clears selection on Escape key', async () => {
    const dialog = useDialogStore()
    dialog.selectedTurnIds = ['turn-1']

    const wrapper = mount(DialogSelectionToolbar, {
      global: { plugins: [i18n] },
    })

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(dialog.selectedTurnIds).toEqual([])
    wrapper.unmount()
  })

  it('sends formatted selection to chat input with two newlines and navigates to chat', async () => {
    await useDesktopStore().updateUserConfig({ isInDevelopment: true })
    await flushPromises()

    const dialog = useDialogStore()
    dialog.segments = [
      {
        id: 'turn-1',
        side: 'remote',
        startMs: 0,
        endMs: 1000,
        text: 'Hello world',
        isFinal: true,
        translationState: 'idle',
      },
    ]
    dialog.selectedTurnIds = ['turn-1']

    const chatInput = useChatInputStore()
    const setValueSpy = vi.spyOn(chatInput, 'setValue')
    const requestFocusSpy = vi.spyOn(chatInput, 'requestFocus')
    const goToChatSpy = vi
      .spyOn(appNavigation, 'goToChat')
      .mockResolvedValue(undefined as never)

    const wrapper = mount(DialogSelectionToolbar, {
      global: { plugins: [i18n] },
    })

    const buttons = wrapper.findAll('button')
    // Buttons: [Clear, Copy, To chat, To action menu]
    const toChatBtn = buttons[2]
    expect(toChatBtn.text()).toBe('To chat')
    await toChatBtn.trigger('click')

    expect(setValueSpy).toHaveBeenCalledWith(
      dialog.formatSelectedText() + '\n\n'
    )
    expect(requestFocusSpy).toHaveBeenCalledOnce()
    expect(goToChatSpy).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
})
