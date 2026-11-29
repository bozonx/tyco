import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useMenuModalsStore } from '../../stores/menu-modals'
import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import InProgressMessage from './InProgressMessage.vue'

const mocks = vi.hoisted(() => ({ toastKey: vi.fn(), isEditorPage: false }))

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

vi.mock('../../composables/use-toast', () => ({
  default: () => ({ toastKey: mocks.toastKey, toastText: vi.fn() }),
}))

vi.mock('../../composables/use-editor-navigation', () => ({
  useEditorNavigation: () => ({ isEditorPage: () => mocks.isEditorPage }),
}))

describe('InProgressMessage', () => {
  let desktop: TestDesktop

  beforeEach(async () => {
    mocks.toastKey.mockReset()
    mocks.isEditorPage = false
    // a tracked target window: the result can be inserted into it
    desktop = await loadFakeDesktop({ activation: { windowId: 'target' } })
  })

  afterEach(() => desktop.dispose())

  it('renders spinner and cancel button', () => {
    const wrapper = mount(InProgressMessage, { props: { label: 'Working...' } })

    expect(wrapper.find('.loading-spinner').exists()).toBe(true)
    expect(wrapper.text()).toContain('Working...')
    const cancelBtn = wrapper.find('.in-progress-cancel-btn')
    expect(cancelBtn.exists()).toBe(true)
    expect(cancelBtn.text()).toContain('common.cancel')
  })

  it('renders custom cancel button label when provided', () => {
    const wrapper = mount(InProgressMessage, {
      props: { label: 'Working...', cancelLabel: 'Skip' },
    })

    const cancelBtn = wrapper.find('.in-progress-cancel-btn')
    expect(cancelBtn.exists()).toBe(true)
    expect(cancelBtn.text()).toBe('Skip')
  })

  it('renders specific text for correction, transformation, styling, and ai', () => {
    const correctionWrapper = mount(InProgressMessage, {
      props: { correction: true },
    })
    expect(correctionWrapper.text()).toContain('menu.correction')

    const transformationWrapper = mount(InProgressMessage, {
      props: { transformation: true },
    })
    expect(transformationWrapper.text()).toContain('menu.transformation')

    const stylingWrapper = mount(InProgressMessage, {
      props: { styling: true },
    })
    expect(stylingWrapper.text()).toContain('menu.styling')

    const aiWrapper = mount(InProgressMessage, { props: { ai: true } })
    expect(aiWrapper.text()).toContain('menu.aiRequest')

    const defaultWrapper = mount(InProgressMessage)
    expect(defaultWrapper.text()).toContain('common.inProgress')
  })

  it('keeps typed keys from reaching the app underneath', () => {
    const wrapper = mount(InProgressMessage, { attachTo: document.body })
    const input = document.createElement('input')
    document.body.append(input)
    const reached = vi.fn()
    input.addEventListener('keydown', reached)

    const typed = new KeyboardEvent('keydown', {
      key: 'x',
      code: 'KeyX',
      bubbles: true,
      cancelable: true,
    })
    input.dispatchEvent(typed)

    expect(typed.defaultPrevented).toBe(true)
    expect(reached).not.toHaveBeenCalled()
    input.remove()
    wrapper.unmount()
  })

  it('invokes onCancel callback on button click', async () => {
    const onCancel = vi.fn()
    const wrapper = mount(InProgressMessage, { props: { onCancel } })

    await wrapper.find('.in-progress-cancel-btn').trigger('click')
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('falls back to menuModalsStore.cancelPending if no onCancel prop', async () => {
    const menuModalsStore = useMenuModalsStore()
    const cancelSpy = vi.spyOn(menuModalsStore, 'cancelPending')

    const wrapper = mount(InProgressMessage)
    await wrapper.find('.in-progress-cancel-btn').trigger('click')

    expect(cancelSpy).toHaveBeenCalledOnce()
  })

  it('triggers cancel on Escape key when no intent is buffered', async () => {
    const onCancel = vi.fn()
    mount(InProgressMessage, { props: { onCancel } })

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('does not show buffered intent badge before key press even when allowBufferedIntent is true', () => {
    const wrapper = mount(InProgressMessage, {
      props: { allowBufferedIntent: true },
    })
    expect(wrapper.find('.buffered-intent-hints').exists()).toBe(false)
    expect(wrapper.find('.buffered-intent-slot').exists()).toBe(true)
    expect(wrapper.find('.buffered-intent-badge').exists()).toBe(false)
  })

  it('buffers insert on Space or Enter key below the cancel button, and clears intent on Escape without cancelling', async () => {
    const onCancel = vi.fn()
    const menuModalsStore = useMenuModalsStore()
    const wrapper = mount(InProgressMessage, {
      props: { onCancel, allowBufferedIntent: true },
    })

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    expect(menuModalsStore.bufferedIntent).toBe('insert')
    await wrapper.vm.$nextTick()
    const badge = wrapper.find('.buffered-intent-badge')
    const cancelBtn = wrapper.find('.in-progress-cancel-btn')
    expect(badge.exists()).toBe(true)
    expect(wrapper.text()).toContain('menu.willInsertOnFinish')
    expect(
      Boolean(
        cancelBtn.element.compareDocumentPosition(badge.element) &
        Node.DOCUMENT_POSITION_FOLLOWING
      )
    ).toBe(true)

    // Escape clears the buffered intent, doesn't cancel
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(menuModalsStore.bufferedIntent).toBeNull()
    expect(onCancel).not.toHaveBeenCalled()

    // Second Escape cancels
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('buffers copy on C key, and allows changing to insert', async () => {
    const menuModalsStore = useMenuModalsStore()
    const wrapper = mount(InProgressMessage, {
      props: { allowBufferedIntent: true },
    })

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC' }))
    expect(menuModalsStore.bufferedIntent).toBe('copy')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('menu.willCopyOnFinish')

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter' }))
    expect(menuModalsStore.bufferedIntent).toBe('insert')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('menu.willInsertOnFinish')
  })

  it('buffers next-menu shortcut slot actions (e.g. KeyF for transformationMenu) and leaves Tab to focus navigation', async () => {
    const menuModalsStore = useMenuModalsStore()
    const wrapper = mount(InProgressMessage, {
      props: { allowBufferedIntent: true },
    })

    // Default slot 8 ('f') is transformationMenu
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF' }))
    expect(menuModalsStore.bufferedIntent).toEqual({
      slotIndex: 8,
      key: 'F',
      label: 'action.transformationMenu',
      icon: 'mdi:auto-fix',
    })
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('F')
    expect(wrapper.text()).toContain('action.transformationMenu')

    // Tab keeps focus navigation and does not buffer an editor action.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Tab' }))
    expect(menuModalsStore.bufferedIntent).not.toBe('editor')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).not.toContain('shortcuts.insertIntoEditor')
  })

  it('does not buffer correction slot action when already running a correction', () => {
    const menuModalsStore = useMenuModalsStore()
    mount(InProgressMessage, {
      props: { allowBufferedIntent: true, correction: true },
    })

    // Default slot 7 ('d') is correction
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD' }))
    expect(menuModalsStore.bufferedIntent).toBeNull()
  })

  it('ignores repeated keydown events so held Enter does not buffer intent', () => {
    const menuModalsStore = useMenuModalsStore()
    mount(InProgressMessage, { props: { allowBufferedIntent: true } })

    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Enter', repeat: true })
    )
    expect(menuModalsStore.bufferedIntent).toBeNull()
  })

  it('warns and does not register insert intent when target window is unavailable', () => {
    desktop.setState({ windowId: null })
    const menuModalsStore = useMenuModalsStore()
    mount(InProgressMessage, { props: { allowBufferedIntent: true } })

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    expect(menuModalsStore.bufferedIntent).toBeNull()
    expect(mocks.toastKey).toHaveBeenCalledWith('menu.noInsertTarget', 'warn')
  })

  it('offers replaceInEditor on Space when on the editor page and ignores copy during editor correction', async () => {
    mocks.isEditorPage = true
    desktop.setState({ windowId: null })
    const menuModalsStore = useMenuModalsStore()
    const wrapper = mount(InProgressMessage, {
      props: { allowBufferedIntent: true, correction: true },
    })

    expect(wrapper.find('.buffered-intent-badge').exists()).toBe(false)

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC' }))
    expect(menuModalsStore.bufferedIntent).toBeNull()

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    expect(menuModalsStore.bufferedIntent).toBe('insert')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('menu.replaceInEditor')
  })
})
