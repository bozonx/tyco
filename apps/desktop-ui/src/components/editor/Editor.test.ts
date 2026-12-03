import { config, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import Editor from './Editor.vue'
import Icon from '../common/AppIcon.vue'
import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

let desktop: TestDesktop

describe('Editor.vue toolbar', () => {
  beforeEach(async () => {
    desktop = await loadFakeDesktop()
    desktop.setUserConfig({ isInDevelopment: true })
    config.global.plugins = [desktop.pinia]
    vi.clearAllMocks()
  })

  it('renders Case and Format dropdowns in the left column and action buttons in the right column', async () => {
    const wrapper = mount(Editor, {
      global: {
        stubs: {
          Icon: true,
          EditorInput: true,
          DropdownMenu: {
            props: ['label', 'items'],
            template:
              '<div class="dropdown-stub" :data-label="label"><button>{{ label }}</button></div>',
          },
          Button: {
            props: ['title'],
            template:
              '<button class="btn-stub" :title="title"><slot /></button>',
          },
        },
      },
    })

    // Check dropdowns
    const dropdowns = wrapper.findAll('.dropdown-stub')
    expect(dropdowns).toHaveLength(2)
    expect(dropdowns[0].attributes('data-label')).toBe('editor.case')
    expect(dropdowns[1].attributes('data-label')).toBe('editor.format')

    // Check top right buttons: Ask AI, styling, transformation, translation and insertIntoWindow
    const stylingBtn = wrapper.find('button[title="action.stylingMenu"]')
    expect(stylingBtn.exists()).toBe(true)

    const transformationBtn = wrapper.find(
      'button[title="action.transformationMenu"]'
    )
    expect(transformationBtn.exists()).toBe(true)

    const translateBtn = wrapper.find('button[title="action.translationMenu"]')
    expect(translateBtn.exists()).toBe(true)

    const insertBtn = wrapper.find('button[title="action.insertIntoWindow"]')
    expect(insertBtn.exists()).toBe(true)

    const rightColumn = wrapper.find('[data-testid="editor-toolbar-right"]')
    const rightButtons = rightColumn.findAll('.btn-stub')
    const titles = rightButtons.map((btn) => btn.attributes('title'))
    expect(titles).toEqual([
      'action.saveAsFavorite',
      'editor.askAi',
      'action.stylingMenu',
      'action.transformationMenu',
      'action.translationMenu',
      'action.insertIntoWindow',
      'menu.actions (Esc)',
    ])
    expect(wrapper.find('.toolbar-divider').exists()).toBe(false)
    await rightColumn.get('button[title="menu.actions (Esc)"]').trigger('click')
    expect(wrapper.emitted('open-actions')).toHaveLength(1)
  })

  it('toggles the Markdown view with one highlighted button that resets on leave', async () => {
    const stubs = {
      Icon: true,
      EditorInput: true,
      DropdownMenu: true,
      Button: {
        props: ['title', 'active'],
        template:
          '<button class="btn-stub" :class="{ \'btn-active\': active }" :title="title"><slot /></button>',
      },
    }
    const wrapper = mount(Editor, { global: { stubs } })
    const toggle = () => wrapper.find('.view-mode-toggle')

    expect(toggle().attributes('aria-pressed')).toBe('false')
    expect(toggle().classes()).not.toContain('btn-active')
    expect(toggle().attributes('title')).toBe('editor.markup.switchToSource')
    expect(toggle().findComponent(Icon).props('icon')).toBe('mdi:format-text')

    await toggle().trigger('click')
    expect(toggle().attributes('aria-pressed')).toBe('true')
    expect(toggle().classes()).toContain('btn-active')
    expect(toggle().attributes('title')).toBe('editor.markup.switchToFormatted')
    expect(toggle().findComponent(Icon).props('icon')).toBe(
      'mdi:language-markdown-outline'
    )

    wrapper.unmount()
    const next = mount(Editor, { global: { stubs } })
    expect(next.find('.view-mode-toggle').attributes('aria-pressed')).toBe(
      'false'
    )
    next.unmount()
  })

  it('renders plugin toolbar buttons in left and right positions', async () => {
    const { useToolbarStore } = await import('../../stores/toolbar')
    const toolbarStore = useToolbarStore()

    toolbarStore.registerToolbarItems([
      {
        id: 'left-tool',
        icon: 'mdi:hammer',
        position: 'left',
        tooltipKey: 'tool.left',
        action: vi.fn(),
      },
      {
        id: 'right-tool',
        icon: 'mdi:star',
        position: 'right',
        tooltipKey: 'tool.right',
        action: vi.fn(),
      },
    ])

    const wrapper = mount(Editor, {
      global: {
        stubs: {
          Icon: true,
          EditorInput: true,
          DropdownMenu: true,
          Button: {
            props: ['title'],
            template:
              '<button class="btn-stub" :title="title"><slot /></button>',
          },
        },
      },
    })

    const leftBtn = wrapper.find('button[title="tool.left"]')
    expect(leftBtn.exists()).toBe(true)

    const rightBtn = wrapper.find('button[title="tool.right"]')
    expect(rightBtn.exists()).toBe(true)

    const leftColumn = wrapper.find('[data-testid="editor-toolbar-left"]')
    const rightColumn = wrapper.find('[data-testid="editor-toolbar-right"]')
    expect(leftColumn.get('.toolbar-divider').element.nextElementSibling).toBe(
      leftBtn.element
    )
    expect(
      rightColumn.get('.toolbar-divider').element.previousElementSibling
    ).toBe(rightBtn.element)
    expect(
      leftColumn
        .findAll('.btn-stub:not(.view-mode-toggle)')
        .map((btn) => btn.attributes('title'))
    ).toEqual(['editor.search.title', 'tool.left'])
    expect(
      rightColumn.findAll('.btn-stub').map((btn) => btn.attributes('title'))
    ).toEqual([
      'tool.right',
      'action.saveAsFavorite',
      'editor.askAi',
      'action.stylingMenu',
      'action.transformationMenu',
      'action.translationMenu',
      'action.insertIntoWindow',
      'menu.actions (Esc)',
    ])
  })

  it('renders toolbar buttons with text labels and respects selectionOnly disabled state', async () => {
    const { useToolbarStore } = await import('../../stores/toolbar')
    const { useEditorInputStore } = await import('../../stores/editor-input')
    const toolbarStore = useToolbarStore()
    const editorInputStore = useEditorInputStore()

    const onAction = vi.fn()
    toolbarStore.registerToolbarItems([
      {
        id: 'diacritics-acute',
        label: '◌́',
        position: 'left',
        selectionOnly: true,
        tooltipKey: 'plugin.diacritics.acute',
        action: onAction,
      },
    ])

    const wrapper = mount(Editor, {
      global: {
        stubs: {
          Icon: true,
          EditorInput: true,
          DropdownMenu: true,
          Button: {
            props: ['title', 'disabled'],
            template:
              '<button class="btn-stub" :title="title" :disabled="disabled"><slot /></button>',
          },
        },
      },
    })

    const acuteBtn = wrapper.find('button[title="plugin.diacritics.acute"]')
    expect(acuteBtn.exists()).toBe(true)
    expect(acuteBtn.text()).toContain('◌́')
    expect(acuteBtn.attributes('disabled')).toBeDefined()

    // Select text in editor
    editorInputStore.setSelection('a', 0, 1)
    await wrapper.vm.$nextTick()

    expect(acuteBtn.attributes('disabled')).toBeUndefined()
  })

  it('does not render the bottom actions block for registered actions', async () => {
    const { useActionMenuStore } = await import('../../stores/action-menu')
    useActionMenuStore().registerActionsItems([
      { labelKey: 'plugin.custom', action: vi.fn() },
    ])

    const wrapper = mount(Editor, {
      global: {
        stubs: {
          Icon: true,
          EditorInput: true,
          DropdownMenu: true,
          Button: {
            props: ['title'],
            template:
              '<button class="btn-stub" :title="title"><slot /></button>',
          },
        },
      },
    })

    expect(wrapper.text()).not.toContain('editor.actions')
    expect(wrapper.text()).not.toContain('plugin.custom')
  })

  it('includes registered plugin case and format items in dropdowns', async () => {
    const { useEditMenuStore } = await import('../../stores/edit-menu')
    const editMenuStore = useEditMenuStore()

    editMenuStore.registerCaseItems([
      { id: 'custom-case', labelKey: 'edit.customCase', action: vi.fn() },
    ])

    editMenuStore.registerFormatItems([
      { id: 'custom-format', labelKey: 'edit.customFormat', action: vi.fn() },
    ])

    let caseItemsPassed: any[] = []
    let formatItemsPassed: any[] = []

    mount(Editor, {
      global: {
        stubs: {
          Icon: true,
          EditorInput: true,
          Button: true,
          DropdownMenu: {
            props: ['label', 'items'],
            setup(props) {
              if (props.label === 'editor.case') {
                caseItemsPassed = props.items as any[]
              }
              if (props.label === 'editor.format') {
                formatItemsPassed = props.items as any[]
              }
              return () => null
            },
          },
        },
      },
    })

    expect(
      caseItemsPassed.some((item) => item.label === 'edit.customCase')
    ).toBe(true)
    expect(
      formatItemsPassed.some((item) => item.label === 'edit.customFormat')
    ).toBe(true)
  })

  it('renders dev quick buttons and activates mode with editor text', async () => {
    const { useEditorInputStore } = await import('../../stores/editor-input')
    const editorInputStore = useEditorInputStore()

    editorInputStore.setValue('hello from editor test', 'plain')

    desktop.backend.handle('activate_mode', () => undefined)

    const wrapper = mount(Editor, {
      global: {
        stubs: {
          Icon: true,
          EditorInput: true,
          DropdownMenu: true,
          Button: {
            props: ['title'],
            template:
              // the click listener falls through to the button
              '<button class="btn-stub" :title="title"><slot /></button>',
          },
        },
      },
    })

    const selectQuickBtn = wrapper.find('button[title="Open Quick Select"]')
    expect(selectQuickBtn.exists()).toBe(true)

    await selectQuickBtn.trigger('click')

    await flushPromises()
    expect(desktop.backend.callsOf('activate_mode')).toEqual([
      { mode: 'selectionActions', text: 'hello from editor test' },
    ])
  })

  it('renders info tooltip with selection hint in the right rail and not in footer', () => {
    const wrapper = mount(Editor, {
      global: {
        stubs: {
          Icon: true,
          EditorInput: true,
          DropdownMenu: true,
          Button: true,
          InfoTooltip: {
            props: ['text', 'align', 'placement'],
            template:
              '<div class="info-tooltip-stub" :data-text="text" :data-align="align" :data-placement="placement"></div>',
          },
        },
      },
    })

    const rail = wrapper.find('.editor-rail')
    expect(rail.exists()).toBe(true)

    const tooltip = rail.find('.info-tooltip-stub')
    expect(tooltip.exists()).toBe(true)
    expect(tooltip.attributes('data-text')).toBe('editor.selectionHint')
    expect(tooltip.attributes('data-align')).toBe('end')
    expect(tooltip.attributes('data-placement')).toBe('bottom')

    expect(wrapper.find('.editor-hint').exists()).toBe(false)
  })

  const mountEditor = () =>
    mount(Editor, {
      global: {
        stubs: {
          Icon: true,
          EditorInput: true,
          DropdownMenu: true,
          VoiceRecognitionMenu: {
            props: ['variant'],
            template: '<div class="voice-stub" :data-variant="variant" />',
          },
          Button: {
            props: ['title'],
            template:
              '<button class="btn-stub" :title="title"><slot /></button>',
          },
        },
      },
    })

  it('sends the selection, or the whole text, to the chat with Ask AI', async () => {
    const { useEditorInputStore } = await import('../../stores/editor-input')
    const { useChatStore } = await import('../../stores/chat')
    const editorInputStore = useEditorInputStore()
    const attachToChat = vi
      .spyOn(useChatStore(), 'attachToChat')
      .mockResolvedValue()
    const wrapper = mount(Editor, {
      global: {
        stubs: {
          Icon: true,
          EditorInput: true,
          DropdownMenu: true,
          Button: {
            props: ['title', 'disabled'],
            template:
              '<button class="btn-stub" :title="title" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
          },
        },
      },
    })
    const askAi = () => wrapper.find('.ask-ai')

    expect(askAi().attributes('disabled')).toBeDefined()

    editorInputStore.setValue('Hello foo world')
    await wrapper.vm.$nextTick()
    await askAi().trigger('click')
    expect(attachToChat).toHaveBeenLastCalledWith(
      'Hello foo world',
      'editorText'
    )

    editorInputStore.setSelection('foo', 6, 9)
    await wrapper.vm.$nextTick()
    await askAi().trigger('click')
    expect(attachToChat).toHaveBeenLastCalledWith('foo', 'editorSelection')
  })

  it('opens styling and transformation modals from the toolbar', async () => {
    const { useEditorInputStore } = await import('../../stores/editor-input')
    const { MenuModals, useMenuModalsStore } =
      await import('../../stores/menu-modals')
    const editorInputStore = useEditorInputStore()
    const menuModalsStore = useMenuModalsStore()
    const nextModalSpy = vi.spyOn(menuModalsStore, 'nextModal')

    const wrapper = mount(Editor, {
      global: {
        stubs: {
          Icon: true,
          EditorInput: true,
          DropdownMenu: true,
          Button: {
            props: ['title', 'disabled'],
            template:
              '<button class="btn-stub" :title="title" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
          },
        },
      },
    })

    editorInputStore.setValue('Sample text')

    const stylingBtn = wrapper.find('button[title="action.stylingMenu"]')
    await stylingBtn.trigger('click')
    expect(nextModalSpy).toHaveBeenCalledWith(MenuModals.STYLING, {
      text: 'Sample text',
      stylingId: undefined,
    })

    const transformationBtn = wrapper.find(
      'button[title="action.transformationMenu"]'
    )
    await transformationBtn.trigger('click')
    expect(nextModalSpy).toHaveBeenCalledWith(MenuModals.TRANSFORMATION, {
      text: 'Sample text',
      transformationId: undefined,
    })
  })

  it('tells that the buttons act on the selection while there is one', async () => {
    const { useEditorInputStore } = await import('../../stores/editor-input')
    const editorInputStore = useEditorInputStore()
    const wrapper = mountEditor()

    expect(wrapper.find('.selection-chip').exists()).toBe(false)

    editorInputStore.setValue('Hello foo world')
    editorInputStore.setSelection('foo', 6, 9)
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.selection-chip').exists()).toBe(true)
    expect(
      wrapper.find('button[title="editor.appliesToSelection"]').exists()
    ).toBe(true)
  })

  it('runs the voice input in a bar under the editor, which stays inert', async () => {
    const { MenuModals, useMenuModalsStore } =
      await import('../../stores/menu-modals')
    const menuModalsStore = useMenuModalsStore()
    const wrapper = mountEditor()

    menuModalsStore.nextModal(MenuModals.VOICE_RECOGNITION, { inline: true })
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.voice-stub').attributes('data-variant')).toBe('bar')
    expect(wrapper.find('.editor-input-area').attributes('inert')).toBeDefined()
  })

  it('trims editor text when saving as favorite and shows check feedback', async () => {
    const { useEditorInputStore } = await import('../../stores/editor-input')
    const { useDesktopStore } = await import('../../stores/desktop')
    const editorInputStore = useEditorInputStore()
    const desktopStore = useDesktopStore()

    const wrapper = mount(Editor, {
      global: {
        stubs: {
          Icon: true,
          EditorInput: true,
          DropdownMenu: true,
          Button: {
            props: ['title', 'disabled'],
            template:
              '<button class="btn-stub" :title="title" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
          },
        },
      },
    })

    editorInputStore.setValue('  Reusable note  \n')
    await wrapper.vm.$nextTick()

    const saveBtn = wrapper.find('button[title="action.saveAsFavorite"]')
    expect(saveBtn.exists()).toBe(true)
    await saveBtn.trigger('click')
    await vi.waitFor(() =>
      expect(desktopStore.userConfig.favorites.items).toHaveLength(1)
    )

    expect(desktopStore.userConfig.favorites.items[0]?.text).toBe(
      '  Reusable note  \n'
    )
    expect(
      wrapper.find('button[title="action.savedAsFavorite"]').exists()
    ).toBe(true)
  })
})

afterEach(() => {
  config.global.plugins = []
  desktop.dispose()
})
