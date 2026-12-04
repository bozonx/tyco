import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { RuleLibraryMenuKind } from '../../lib/modals/rule-library-menu'
import { useHistoryStore } from '../../stores/history'
import { useInvocationsStore } from '../../stores/invocations'
import { MenuModals, useMenuModalsStore } from '../../stores/menu-modals'
import { useToastStore } from '../../stores/toast'
import {
  loadFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import ContextPreview from '../overlay/ContextPreview.vue'
import RuleLibraryMenu from './RuleLibraryMenu.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

const transform = vi.fn()

const kind: RuleLibraryMenuKind = {
  titleKey: 'menu.transformation',
  operationId: 'core.transformation',
  minTextLength: 3,
  pending: { transformation: true },
  settingsTab: 'transformations',
  emptyKey: 'menu.transformationsEmpty',
  emptyHintKey: 'menu.transformationsEmptyHint',
  getLibrary: (config) => config?.transformations,
  clearStartupItem: vi.fn(),
}

describe('RuleLibraryMenu', () => {
  let shortcutListProps: Record<string, any> = {}
  let desktop: TestDesktop

  const mountMenu = (props: Record<string, unknown> = {}) =>
    mount(RuleLibraryMenu, {
      props: { kind, text: 'Initial text', ...props },
      global: {
        plugins: [desktop.pinia],
        stubs: {
          ContextPreview: true,
          ActionOverlayLayout: {
            template: `<div><slot name="preview" /><slot name="actions" /></div>`,
          },
          ShortcutList: {
            props: ['text', 'leftLetterKeys'],
            setup(props: any) {
              shortcutListProps = props
              return () => null
            },
          },
        },
      },
    })

  const setTransformations = (
    items: Array<{ id: string; name: string; rule: string }>,
    slots: Record<string, string> = { q: items[0]?.id ?? '' }
  ) => {
    desktop.setUserConfig({ transformations: { items, slots } })
  }

  beforeEach(async () => {
    desktop = await loadFakeDesktop()
    shortcutListProps = {}
    transform.mockReset()
    vi.mocked(kind.clearStartupItem).mockReset()
    vi.spyOn(useInvocationsStore(), 'call').mockImplementation(transform)
  })

  afterEach(() => desktop.dispose())

  it('renders editable ContextPreview and updates draftText across modal step and actions', async () => {
    setTransformations([{ id: 't-1', name: 'Polish', rule: 'Improve clarity' }])
    const menus = useMenuModalsStore()
    menus.nextModal(MenuModals.TRANSFORMATION, { text: 'Initial text' })
    const wrapper = mountMenu()

    const preview = wrapper.findComponent(ContextPreview)
    expect(preview.exists()).toBe(true)
    expect(preview.props('editable')).toBe(true)
    expect(shortcutListProps.text).toBe('Initial text')

    preview.vm.$emit('update:text', 'Modified text')
    await nextTick()

    expect(shortcutListProps.text).toBe('Modified text')
    expect(menus.currentModalParams).toMatchObject({ text: 'Modified text' })
  })

  it('shows empty state and opens settings when no rules have instructions', async () => {
    desktop.backend.handle('activate_mode', () => undefined)
    setTransformations([{ id: 't-1', name: 'Draft', rule: '   ' }], {
      q: 't-1',
    })

    const wrapper = mountMenu()
    expect(wrapper.text()).toContain('menu.transformationsEmpty')
    expect(wrapper.text()).toContain('menu.transformationsEmptyHint')

    const openBtn = wrapper
      .findAll('button')
      .find((btn) => btn.text().includes('common.openSettings'))
    expect(openBtn).toBeDefined()
    await openBtn!.trigger('click')

    expect(desktop.backend.callsOf('activate_mode')).toEqual([
      { mode: 'config', settingsTab: 'transformations' },
    ])
  })

  it('tells that the rules have no keys when none is on a key', () => {
    setTransformations([{ id: 't-1', name: 'Polish', rule: 'Improve' }], {})

    const wrapper = mountMenu()
    expect(wrapper.text()).toContain('menu.rulesWithoutKeyHint')
    expect(wrapper.text()).not.toContain('menu.transformationsEmptyHint')
  })

  it('runs a rule, preserves source and result whitespace verbatim, and records instruction in history', async () => {
    setTransformations([
      { id: 't-1', name: 'Polish', rule: '  Make it concise  ' },
    ])
    const historyStore = useHistoryStore()
    const saveSource = vi
      .spyOn(historyStore, 'saveSource')
      .mockResolvedValue('source-1')
    const saveSourceResult = vi
      .spyOn(historyStore, 'saveSourceResult')
      .mockResolvedValue()
    transform.mockResolvedValue({ ok: true, content: '  Result text  ' })

    const menus = useMenuModalsStore()
    menus.nextModal(MenuModals.TRANSFORMATION, { text: '  Original body\n' })
    mountMenu({ text: '  Original body\n' })

    await shortcutListProps.leftLetterKeys[0].action()
    await flushPromises()

    expect(transform).toHaveBeenCalledWith(
      'core.transformation',
      '  Original body\n',
      expect.objectContaining({
        operationConfig: { prompt: '  Make it concise  ' },
      })
    )
    expect(saveSource).toHaveBeenCalledWith(
      '  Original body\n',
      'transformation',
      undefined,
      { text: 'Make it concise', inputKind: 'typed' }
    )
    expect(saveSourceResult).toHaveBeenCalledWith('source-1', '  Result text  ')
    expect(menus.currentStep?.modal).toBe(MenuModals.DIFF)
    expect(menus.currentStep?.params).toEqual({
      oldText: '  Original body\n',
      newText: '  Result text  ',
    })
  })

  it('warns and skips LLM call when trimmed text is shorter than minTextLength', async () => {
    setTransformations([{ id: 't-1', name: 'Polish', rule: 'Make crisp' }])
    const toastStore = useToastStore()
    const toastKey = vi.spyOn(toastStore, 'toastKey')

    mountMenu({ text: 'hi' })
    await shortcutListProps.leftLetterKeys[0].action()

    expect(transform).not.toHaveBeenCalled()
    expect(toastKey).toHaveBeenCalledWith('toast.textTooShortToProcess', 'warn')
  })

  it('warns when starting with a missing or empty rule', async () => {
    setTransformations([{ id: 't-1', name: 'Empty rule', rule: ' ' }], {})
    const toastStore = useToastStore()
    const toastKey = vi.spyOn(toastStore, 'toastKey')
    const menus = useMenuModalsStore()
    menus.nextModal(MenuModals.TRANSFORMATION, {
      text: 'Long enough text',
      transformationId: 'missing-id',
    })

    mountMenu({ text: 'Long enough text', itemId: 'missing-id' })
    await flushPromises()

    expect(kind.clearStartupItem).toHaveBeenCalledWith(menus.currentStepId)
    expect(transform).not.toHaveBeenCalled()
    expect(toastKey).toHaveBeenCalledWith('menu.ruleNotFound', 'warn')
  })

  it('auto-runs startup itemId once via useMenuStartup', async () => {
    setTransformations([{ id: 't-1', name: 'Polish', rule: 'Tighten prose' }])
    transform.mockResolvedValue({ ok: true, content: 'Crisp body' })
    const menus = useMenuModalsStore()
    menus.nextModal(MenuModals.TRANSFORMATION, {
      text: 'Wordy body',
      transformationId: 't-1',
    })
    const startupStepId = menus.currentStepId

    mountMenu({ text: 'Wordy body', itemId: 't-1' })
    await flushPromises()

    expect(kind.clearStartupItem).toHaveBeenCalledWith(startupStepId)
    expect(transform).toHaveBeenCalledWith(
      'core.transformation',
      'Wordy body',
      expect.objectContaining({ operationConfig: { prompt: 'Tighten prose' } })
    )
  })

  it('cancels pending modal operations on unmount', async () => {
    const menus = useMenuModalsStore()
    menus.nextModal(MenuModals.TRANSFORMATION, { text: 'Initial text' })
    const wrapper = mountMenu()
    menus.setPendingModal({ transformation: true })
    expect(menus.pendingModal).toEqual({ transformation: true })

    wrapper.unmount()
    expect(menus.pendingModal).toBeNull()
  })
})
