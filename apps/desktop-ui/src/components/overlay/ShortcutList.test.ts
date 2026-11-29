import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import ShortcutList from './ShortcutList.vue'

const mocks = vi.hoisted(() => ({
  toEditor: vi.fn(),
  back: vi.fn(),
  closeAll: vi.fn(),
  cancelPending: vi.fn(),
  currentModalParams: {} as Record<string, unknown>,
  goToEditor: vi.fn(),
  discardQuickInput: vi.fn(),
  currentModal: 'insert',
  breadcrumbs: ['insert'] as string[],
}))

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

vi.mock('../../composables/use-editor-navigation', () => ({
  useEditorNavigation: () => ({ toEditor: mocks.toEditor }),
}))

vi.mock('../../stores/quick-input', () => ({
  useQuickInputStore: () => ({ discard: mocks.discardQuickInput }),
}))

vi.mock('../../stores/menu-modals', () => ({
  MenuModals: {
    NONE: 'none',
    INSERT: 'insert',
    AI_TASK: 'ai-task',
    TRANSLATE: 'translate',
    DIFF: 'diff',
    PREVIEW: 'preview',
    ACTION_SELECT: 'action-select',
    CORRECTION: 'correction',
  },
  useMenuModalsStore: () => ({
    get currentModal() {
      return mocks.currentModal
    },
    get menuBreadcrumbs() {
      return mocks.breadcrumbs
    },
    get currentModalParams() {
      return mocks.currentModalParams
    },
    back: mocks.back,
    closeAll: mocks.closeAll,
    cancelPending: mocks.cancelPending,
  }),
}))

vi.mock('../../navigation', () => ({
  appNavigation: { goToEditor: mocks.goToEditor },
}))

const press = (
  code: string,
  init: KeyboardEventInit = {},
  target?: EventTarget
) => {
  const down = new KeyboardEvent('keydown', { code, ...init })
  const up = new KeyboardEvent('keyup', { code, ...init })
  if (target) {
    target.dispatchEvent(down)
    target.dispatchEvent(up)
  } else {
    window.dispatchEvent(down)
    window.dispatchEvent(up)
  }
}

describe('ShortcutList', () => {
  let desktop: TestDesktop
  const openWindow = async (label: 'main' | 'quick') => {
    desktop?.dispose()
    desktop = await loadFakeDesktop({ mode: 'quickInput' }, label)
    desktop.backend.handle('hide_window', () => undefined)
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    await openWindow('main')
    mocks.currentModal = 'insert'
    mocks.breadcrumbs = ['insert']
    mocks.currentModalParams = {}
  })

  afterEach(() => desktop.dispose())

  it('names the window the primary insert goes to, or that there is none', async () => {
    const insert = { id: 'insertIntoWindow', action: vi.fn() }
    desktop.setState({ windowId: 'target', windowAppName: 'Thunderbird' })
    const wrapper = mount(ShortcutList, {
      props: { text: 'hello', spaceKey: insert },
    })
    const primary = () => wrapper.get('.shortcut.is-primary')
    expect(primary().text()).toContain('action.insertIntoApp')
    expect(primary().attributes('title')).toBe('action.insertIntoAppTitle')

    desktop.setState({ windowId: null })
    await wrapper.setProps({ spaceKey: { ...insert, disabled: true } })
    expect(primary().text()).toContain('menu.noInsertTarget')
    expect(primary().attributes('title')).toBe('menu.noInsertTarget')
    wrapper.unmount()
  })

  it('maps actions to physical 5x3 keyboard positions without shifting', () => {
    const qAction = vi.fn()
    const aAction = vi.fn()

    const leftLetterKeys: any[] = new Array(15).fill(undefined)
    leftLetterKeys[0] = { name: 'Action Q', action: qAction } // Q (row 1, col 1)
    leftLetterKeys[5] = { name: 'Action A', action: aAction } // A (row 2, col 1)

    const wrapper = mount(ShortcutList, {
      props: {
        text: 'hello',
        leftLetterKeys,
        isEditorButtonVisible: true,
        escVisible: true,
      },
    })

    const buttons = wrapper.findAllComponents({ name: 'ShortcutButton' })
    // Primary row has Tab and Esc, Grid has Q and A
    const buttonTexts = buttons.map((b) => b.text())
    expect(buttonTexts.some((t) => t.includes('Action Q'))).toBe(true)
    expect(buttonTexts.some((t) => t.includes('Action A'))).toBe(true)

    const qBtn = buttons.find((b) => b.text().includes('Action Q'))
    expect(qBtn?.attributes('title')).toBe('Action Q')

    // Empty slots exist to preserve grid coordinates
    const emptySlots = wrapper.findAll('.shortcut-empty-slot')
    expect(emptySlots.length).toBe(13) // 15 - 2 filled = 13 empty slots
    wrapper.unmount()
  })

  it('sends the text to the editor on Shift+Space and keeps Space for the primary action', () => {
    const spaceAction = vi.fn()
    const wrapper = mount(ShortcutList, {
      props: {
        text: 'result',
        spaceKey: { name: 'Insert', action: spaceAction },
        isEditorButtonVisible: true,
        editorShortcut: true,
      },
    })
    const down = new KeyboardEvent('keydown', {
      code: 'Space',
      shiftKey: true,
      cancelable: true,
    })
    window.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    window.dispatchEvent(
      new KeyboardEvent('keyup', { code: 'Space', shiftKey: true })
    )
    expect(mocks.toEditor).toHaveBeenCalledWith('result')
    expect(spaceAction).not.toHaveBeenCalled()

    press('Space')
    expect(spaceAction).toHaveBeenCalledTimes(1)
    expect(mocks.toEditor).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('shows Shift+Space on the editor button and Ctrl+Shift+Enter while typing', async () => {
    const wrapper = mount(ShortcutList, {
      attachTo: document.body,
      props: {
        text: 'result',
        isEditorButtonVisible: true,
        editorShortcut: true,
        textFocused: false,
      },
    })
    const editorButton = () =>
      wrapper.findAllComponents({ name: 'ShortcutButton' })[0]!
    expect(editorButton().props('keys')).toEqual(['Shift', 'Space'])

    await wrapper.setProps({ textFocused: true })
    expect(editorButton().props('keys')).toEqual(['Ctrl', 'Shift', 'Enter'])

    const input = document.createElement('textarea')
    document.body.appendChild(input)
    press('Space', { shiftKey: true, bubbles: true }, input)
    expect(mocks.toEditor).not.toHaveBeenCalled()
    press('Enter', { ctrlKey: true, shiftKey: true, bubbles: true }, input)
    expect(mocks.toEditor).toHaveBeenCalledWith('result')
    input.remove()
    wrapper.unmount()
  })

  it('ignores Shift+Space without the editor shortcut', () => {
    const wrapper = mount(ShortcutList, {
      props: { text: 'result', isEditorButtonVisible: true },
    })
    expect(
      wrapper.findAllComponents({ name: 'ShortcutButton' })[0]!.props('keys')
    ).toEqual([])
    press('Space', { shiftKey: true })
    expect(mocks.toEditor).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('leaves Tab to focus even when the editor action is available', () => {
    const wrapper = mount(ShortcutList, {
      props: {
        text: 'result',
        isEditorButtonVisible: true,
        editorShortcut: true,
      },
    })
    const down = new KeyboardEvent('keydown', { code: 'Tab', cancelable: true })
    window.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(false)
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Tab' }))
    expect(mocks.toEditor).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('handles Tab, Space/Enter, and custom escAction keyboard shortcuts', async () => {
    const spaceAction = vi.fn()
    const escAction = vi.fn()

    const wrapper = mount(ShortcutList, {
      props: {
        text: 'test text',
        sourceText: 'source text',
        spaceKey: { name: 'Insert', action: spaceAction },
        isEditorButtonVisible: true,
        escVisible: true,
        escAction,
      },
    })

    // Tab belongs to focus navigation.
    const tabEvent = new KeyboardEvent('keydown', {
      code: 'Tab',
      cancelable: true,
    })
    window.dispatchEvent(tabEvent)
    expect(tabEvent.defaultPrevented).toBe(false)

    // Releasing Tab must not replace the editor.
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Tab' }))
    expect(mocks.toEditor).not.toHaveBeenCalled()

    // Keyup Space should trigger primary space action
    press('Space')
    expect(spaceAction).toHaveBeenCalledWith('test text')

    // Keyup Escape should trigger custom escAction
    press('Escape')
    expect(escAction).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('leaves keys typed into a text field to the field, except Escape', () => {
    const spaceAction = vi.fn()
    const qAction = vi.fn()
    const escAction = vi.fn()
    const leftLetterKeys: any[] = new Array(15).fill(undefined)
    leftLetterKeys[0] = { name: 'Action Q', action: qAction }
    const wrapper = mount(ShortcutList, {
      props: {
        text: 'test text',
        spaceKey: { name: 'Insert', action: spaceAction },
        leftLetterKeys,
        isEditorButtonVisible: true,
        escAction,
      },
    })
    const textarea = document.createElement('textarea')
    document.body.append(textarea)

    for (const code of ['Space', 'Enter', 'Tab']) {
      const down = new KeyboardEvent('keydown', {
        code,
        bubbles: true,
        cancelable: true,
      })
      textarea.dispatchEvent(down)
      expect(down.defaultPrevented).toBe(false)
      textarea.dispatchEvent(
        new KeyboardEvent('keyup', { code, bubbles: true })
      )
    }
    press('KeyQ', { bubbles: true }, textarea)
    expect(spaceAction).not.toHaveBeenCalled()
    expect(qAction).not.toHaveBeenCalled()
    expect(mocks.toEditor).not.toHaveBeenCalled()

    press('Escape', { bubbles: true }, textarea)
    expect(escAction).toHaveBeenCalled()

    textarea.remove()
    wrapper.unmount()
  })

  it('switches primary button to Ctrl+Enter, dims grid when text field is focused, and triggers on Ctrl+Enter', async () => {
    const spaceAction = vi.fn()
    const leftLetterKeys: any[] = new Array(15).fill(undefined)
    leftLetterKeys[0] = { name: 'Action Q', action: vi.fn() }
    const wrapper = mount(ShortcutList, {
      attachTo: document.body,
      props: {
        text: 'edited content',
        spaceKey: { name: 'Insert', action: spaceAction },
        leftLetterKeys,
      },
    })

    const primaryButton = wrapper.findAllComponents({
      name: 'ShortcutButton',
    })[1]!
    expect(primaryButton.props('keys')).toEqual(['Space', 'Enter'])
    expect(wrapper.find('.shortcuts-grid-5x3').classes()).not.toContain(
      'is-dimmed'
    )

    const textarea = document.createElement('textarea')
    document.body.append(textarea)

    textarea.focus()
    window.dispatchEvent(new FocusEvent('focusin'))
    await wrapper.vm.$nextTick()

    expect(primaryButton.props('keys')).toEqual(['Ctrl', 'Enter'])
    expect(wrapper.find('.shortcuts-grid-5x3').classes()).toContain('is-dimmed')

    // Normal Space inside textarea does not trigger primary action
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Space', bubbles: true })
    )
    textarea.dispatchEvent(
      new KeyboardEvent('keyup', { code: 'Space', bubbles: true })
    )
    expect(spaceAction).not.toHaveBeenCalled()

    // Ctrl+Enter triggers the primary action with current text
    const ctrlEnter = new KeyboardEvent('keydown', {
      code: 'Enter',
      key: 'Enter',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    textarea.dispatchEvent(ctrlEnter)
    expect(ctrlEnter.defaultPrevented).toBe(true)
    expect(spaceAction).toHaveBeenCalledWith('edited content')

    // Blurring textarea restores Space + Enter and un-dims grid
    textarea.blur()
    window.dispatchEvent(new FocusEvent('focusout'))
    await wrapper.vm.$nextTick()

    expect(primaryButton.props('keys')).toEqual(['Space', 'Enter'])
    expect(wrapper.find('.shortcuts-grid-5x3').classes()).not.toContain(
      'is-dimmed'
    )

    textarea.remove()
    wrapper.unmount()
  })

  it('allows Shift+Tab for reverse focus navigation without triggering editor navigation', () => {
    const wrapper = mount(ShortcutList, {
      props: {
        text: 'test text',
        sourceText: 'source text',
        isEditorButtonVisible: true,
      },
    })

    const shiftTabDown = new KeyboardEvent('keydown', {
      code: 'Tab',
      shiftKey: true,
      cancelable: true,
    })
    window.dispatchEvent(shiftTabDown)
    expect(shiftTabDown.defaultPrevented).toBe(false)

    const shiftTabUp = new KeyboardEvent('keyup', {
      code: 'Tab',
      shiftKey: true,
    })
    window.dispatchEvent(shiftTabUp)
    expect(mocks.toEditor).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('renders custom editorButtonLabel when provided', () => {
    const wrapper = mount(ShortcutList, {
      props: {
        text: 'test',
        isEditorButtonVisible: true,
        editorButtonLabel: 'Put original into editor',
      },
    })
    const tabButton = wrapper
      .findAllComponents({ name: 'ShortcutButton' })
      .find((b) => b.text().includes('Put original into editor'))
    expect(tabButton?.text()).toContain('Put original into editor')
    wrapper.unmount()
  })

  it('resolves Esc to close mode on root screen without breadcrumbs and closes quick window', async () => {
    await openWindow('quick')
    mocks.currentModal = 'insert'
    mocks.breadcrumbs = []

    const wrapper = mount(ShortcutList, {
      props: { text: 'result text', escVisible: true },
    })

    press('Escape')

    expect(mocks.closeAll).toHaveBeenCalled()
    expect(mocks.discardQuickInput).toHaveBeenCalled()
    await flushPromises()
    expect(desktop.backend.callsOf('hide_window')).toHaveLength(1)
    wrapper.unmount()
  })

  it('resolves Esc to back mode on intermediate selection screens', () => {
    mocks.currentModal = 'ai-task'
    mocks.breadcrumbs = ['insert', 'ai-task']

    const wrapper = mount(ShortcutList, {
      props: { text: 'task text', escVisible: true },
    })

    press('Escape')

    expect(mocks.back).toHaveBeenCalled()
    expect(mocks.closeAll).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('goes back on Escape when breadcrumbs exist in quick window', async () => {
    await openWindow('quick')
    mocks.currentModal = 'ai-task'
    mocks.breadcrumbs = ['insert', 'ai-task']

    const wrapper = mount(ShortcutList, {
      props: { text: 'task text', escVisible: true },
    })

    press('Escape')

    expect(mocks.back).toHaveBeenCalled()
    expect(mocks.closeAll).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('leaves Shift+Escape to the global close', async () => {
    await openWindow('quick')
    mocks.currentModal = 'ai-task'
    mocks.breadcrumbs = ['insert', 'ai-task']

    const wrapper = mount(ShortcutList, {
      props: { text: 'task text', escVisible: true },
    })

    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyW', ctrlKey: true })
    )
    await flushPromises()
    expect(mocks.back).not.toHaveBeenCalled()
    expect(desktop.backend.callsOf('hide_window')).toHaveLength(0)
    wrapper.unmount()
  })

  it('respects explicit escMode prop', () => {
    mocks.currentModal = 'insert'

    const wrapper = mount(ShortcutList, {
      props: { text: 'text', escVisible: true, escMode: 'back' },
    })

    press('Escape')
    expect(mocks.goToEditor).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('does not trigger navigation on Backspace keyup', () => {
    mocks.currentModal = 'diff'
    mocks.breadcrumbs = ['ai-task', 'diff']

    const wrapper = mount(ShortcutList, { props: { text: 'diff text' } })

    press('Backspace')
    expect(mocks.back).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('triggers mapped letter key action on keyup', async () => {
    const qAction = vi.fn()
    const leftLetterKeys: any[] = [{ name: 'Action Q', action: qAction }]

    const wrapper = mount(ShortcutList, {
      props: { text: 'text for q', leftLetterKeys },
    })

    press('KeyQ')
    expect(qAction).toHaveBeenCalledWith('text for q')
    wrapper.unmount()
  })

  it('ignores the release of a key pressed before the list appeared', () => {
    const spaceAction = vi.fn()
    const wrapper = mount(ShortcutList, {
      props: {
        text: 'text',
        spaceKey: { name: 'Insert', action: spaceAction },
      },
    })

    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Enter' }))

    expect(spaceAction).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('ignores a key whose text changed while it was held', async () => {
    const spaceAction = vi.fn()
    const wrapper = mount(ShortcutList, {
      props: {
        text: 'original',
        spaceKey: { name: 'Insert', action: spaceAction },
      },
    })

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    await wrapper.setProps({ text: 'corrected' })
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space' }))
    expect(spaceAction).not.toHaveBeenCalled()

    press('Space')
    expect(spaceAction).toHaveBeenCalledWith('corrected')
    wrapper.unmount()
  })

  it('triggers mapped letter key action even when focus is on a button', () => {
    const qAction = vi.fn()
    const leftLetterKeys: any[] = [{ name: 'Action Q', action: qAction }]

    const wrapper = mount(ShortcutList, {
      props: { text: 'text for q', leftLetterKeys },
    })

    const button = document.createElement('button')
    document.body.append(button)
    button.focus()

    press('KeyQ', { bubbles: true }, button)
    expect(qAction).toHaveBeenCalledWith('text for q')

    button.remove()
    wrapper.unmount()
  })

  it('leaves Space and Enter to a focused button instead of running spaceKey', () => {
    const spaceAction = vi.fn()
    const wrapper = mount(ShortcutList, {
      props: {
        text: 'text',
        spaceKey: { name: 'Insert', action: spaceAction },
      },
    })

    const button = document.createElement('button')
    document.body.append(button)
    button.focus()

    press('Space', { bubbles: true }, button)
    press('Enter', { bubbles: true }, button)
    expect(spaceAction).not.toHaveBeenCalled()

    button.remove()
    wrapper.unmount()
  })
})
