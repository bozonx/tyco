import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appNavigation } from '../../navigation'
import { useEditorInputStore } from '../../stores/editor-input'
import {
  installFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import { FakeDesktopError } from '../../test/fake-desktop-backend'
import FavoritesMenu from './FavoritesMenu.vue'
import { MenuModals, useMenuModalsStore } from '../../stores/menu-modals'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

describe('FavoritesMenu', () => {
  let desktop: TestDesktop

  beforeEach(() => {
    desktop = installFakeDesktop({}, 'quick')
    desktop.setState({ windowId: 'win-1' })
    desktop.backend.handle('hide_window', () => undefined)
    desktop.backend.handle('paste_into_target_and_hide', () => undefined)
    desktop.setUserConfig({
      favorites: {
        items: [
          { id: 'favorite-1', text: 'First favorite text' },
          { id: 'favorite-2', text: 'Second favorite content' },
          { id: 'favorite-3', text: 'Another code fragment' },
        ],
      },
    })
  })

  afterEach(() => {
    desktop.dispose()
  })

  const mountMenu = (props: Record<string, unknown> = {}) =>
    mount(FavoritesMenu, {
      props: { ...props },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          AppIcon: true,
          KeyboardKey: { template: '<kbd class="kbd"><slot /></kbd>' },
        },
      },
    })

  it('renders all favorites initially in grid and highlights the first one', () => {
    const wrapper = mountMenu()
    const items = wrapper.findAll('.search-grid-cell')
    expect(items).toHaveLength(3)
    expect(items[0]?.classes()).toContain('is-selected')
    expect(items[0]?.text()).toContain('First favorite text')
    expect(items[1]?.text()).toContain('Second favorite content')
    // First 15 favorites display their slot key
    expect(items[0]?.find('.search-grid-slot-key').text()).toBe('Q')
    expect(items[1]?.find('.search-grid-slot-key').text()).toBe('W')
    expect(items[2]?.find('.search-grid-slot-key').text()).toBe('E')
  })

  it('returns to the underlying menu on Escape and closes the window with the close button', async () => {
    const hidden = vi.fn()
    desktop.backend.handle('hide_window', hidden)
    const menus = useMenuModalsStore(desktop.pinia)
    menus.nextModal(MenuModals.INSERT, {})
    menus.nextModal(MenuModals.FAVORITES, {})
    const wrapper = mountMenu()
    await wrapper
      .find('.search-grid-grid')
      .trigger('keydown', { key: 'Escape' })
    expect(menus.currentModal).toBe(MenuModals.INSERT)
    expect(hidden).not.toHaveBeenCalled()
    menus.nextModal(MenuModals.STYLING, { text: '' })
    menus.nextModal(MenuModals.FAVORITES, {})
    await flushPromises()
    await wrapper.find('.action-overlay-close').trigger('click')
    await flushPromises()
    expect(hidden).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('filters favorites by query in search input', async () => {
    const wrapper = mountMenu()
    const input = wrapper.find('.search-grid-search-input')
    await input.setValue('code')

    const items = wrapper.findAll('.search-grid-cell')
    expect(items).toHaveLength(1)
    expect(items[0]?.text()).toContain('Another code fragment')
  })

  it('navigates from search into grid on ArrowDown and navigates with arrow keys', async () => {
    const wrapper = mountMenu()
    const input = wrapper.find('.search-grid-search-input')

    // ArrowDown in search input moves focus to grid and selects index 0
    await input.trigger('keydown', { key: 'ArrowDown' })
    const grid = wrapper.find('.search-grid-grid')

    let items = wrapper.findAll('.search-grid-cell')
    expect(items[0]?.classes()).toContain('is-selected')

    // ArrowRight in grid moves to next item
    await grid.trigger('keydown', { key: 'ArrowRight' })
    items = wrapper.findAll('.search-grid-cell')
    expect(items[1]?.classes()).toContain('is-selected')

    // ArrowLeft moves back
    await grid.trigger('keydown', { key: 'ArrowLeft' })
    items = wrapper.findAll('.search-grid-cell')
    expect(items[0]?.classes()).toContain('is-selected')
  })

  it('inserts selected favorite on Enter', async () => {
    let insertedText = ''
    desktop.backend.handle('paste_into_target_and_hide', (args) => {
      insertedText = (args as { text: string }).text
      return undefined
    })

    const wrapper = mountMenu()
    const input = wrapper.find('.search-grid-search-input')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(insertedText).toBe('First favorite text')
  })

  it('inserts favorite on letter key press in grid', async () => {
    let insertedText = ''
    desktop.backend.handle('paste_into_target_and_hide', (args) => {
      insertedText = (args as { text: string }).text
      return undefined
    })

    const wrapper = mountMenu()
    // The grid has the focus at first
    const grid = wrapper.find('.search-grid-grid')

    // Press 'w' (which corresponds to favorite index 1)
    await grid.trigger('keydown', { code: 'KeyW', key: 'w' })
    await flushPromises()

    expect(insertedText).toBe('Second favorite content')
  })

  it('inserts favorite on click', async () => {
    let insertedText = ''
    desktop.backend.handle('paste_into_target_and_hide', (args) => {
      insertedText = (args as { text: string }).text
      return undefined
    })

    const wrapper = mountMenu()
    const items = wrapper.findAll('.search-grid-cell')
    await items[1]?.trigger('click')
    await flushPromises()

    expect(insertedText).toBe('Second favorite content')
  })

  it('displays empty message when nothing matches', async () => {
    const wrapper = mountMenu()
    const input = wrapper.find('.search-grid-search-input')
    await input.setValue('nonexistent text')

    expect(wrapper.findAll('.search-grid-cell')).toHaveLength(0)
    expect(wrapper.find('.search-grid-empty').text()).toBe(
      'favorites.noMatches'
    )
  })

  it('filters out whitespace-only favorites and shows openSettings notice when none remain', async () => {
    desktop.backend.handle('activate_mode', () => undefined)
    desktop.setUserConfig({
      favorites: {
        items: [{ id: 'empty-1', name: 'Named only', text: '   ' }],
      },
    })

    const wrapper = mountMenu()
    expect(wrapper.findAll('.search-grid-cell')).toHaveLength(0)
    expect(wrapper.text()).toContain('favorites.emptyHint')

    const openBtn = wrapper
      .findAll('button')
      .find((btn) => btn.text().includes('common.openSettings'))
    expect(openBtn).toBeDefined()
    await openBtn!.trigger('click')

    expect(desktop.backend.callsOf('activate_mode')).toEqual([
      { mode: 'config', settingsTab: 'favorites' },
    ])
  })

  it('copies to clipboard and hides quick window when there is no insert target', async () => {
    desktop.setState({ windowId: undefined })
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    const wrapper = mountMenu()
    await wrapper.findAll('.search-grid-cell')[0]?.trigger('click')
    await flushPromises()

    expect(desktop.backend.callsOf('paste_into_target_and_hide')).toEqual([])
    expect(writeText).toHaveBeenCalledWith('First favorite text')
    expect(desktop.backend.callsOf('hide_window')).toHaveLength(1)
  })

  it('leaves favorites open when clipboard access fails', async () => {
    desktop.setState({ windowId: undefined })
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi
          .fn()
          .mockRejectedValue(new Error('Clipboard unavailable')),
      },
      configurable: true,
    })
    const menus = useMenuModalsStore()
    menus.nextModal(MenuModals.FAVORITES)
    const wrapper = mountMenu()
    await wrapper.get('.search-grid-cell').trigger('click')
    await flushPromises()

    expect(menus.currentModal).toBe(MenuModals.FAVORITES)
    expect(desktop.backend.callsOf('hide_window')).toHaveLength(0)
  })

  it('reports the native clipboard fallback through a desktop notification', async () => {
    desktop.backend.handle('paste_into_target_and_hide', () => {
      throw new FakeDesktopError({
        code: 'pasteClipboardFallback',
        message: 'Target rejected paste',
      })
    })
    desktop.backend.handle('show_desktop_notification', () => undefined)
    const wrapper = mountMenu()
    await wrapper.get('.search-grid-cell').trigger('click')
    await flushPromises()

    expect(desktop.backend.callsOf('show_desktop_notification')).toEqual([
      {
        summary: 'toast.insertFailed',
        body: 'selection.resultInClipboard\nTarget rejected paste',
      },
    ])
  })

  it('replaces editor selection and closes modals when on editor route', async () => {
    vi.spyOn(appNavigation, 'isCurrent').mockReturnValue(true)
    const editorInputStore = useEditorInputStore()
    const replaceSelection = vi.spyOn(editorInputStore, 'replaceSelection')
    const menuModalsStore = useMenuModalsStore()
    menuModalsStore.nextModal(MenuModals.FAVORITES)

    const wrapper = mountMenu()
    await wrapper.findAll('.search-grid-cell')[0]?.trigger('click')
    await flushPromises()

    expect(replaceSelection).toHaveBeenCalledWith(
      'First favorite text',
      'plain'
    )
    expect(menuModalsStore.currentModal).toBe(MenuModals.NONE)
    expect(desktop.backend.callsOf('paste_into_target_and_hide')).toEqual([])
  })
})
