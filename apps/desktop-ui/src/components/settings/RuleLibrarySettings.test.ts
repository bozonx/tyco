import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  installFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import { createTestSettingsContext } from '../../test/settings-context'
import RuleLibrarySettings from './RuleLibrarySettings.vue'
import { SHORTCUT_SLOT_KEYS, type UserConfig } from '@tyco/shared'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}))

describe('RuleLibrarySettings', () => {
  let desktop: TestDesktop

  beforeEach(() => {
    desktop = installFakeDesktop({}, 'main')
  })

  afterEach(() => {
    desktop.dispose()
  })

  const mountSettings = (config: Partial<UserConfig> = {}) => {
    const context = createTestSettingsContext(config)
    const wrapper = mount(RuleLibrarySettings, {
      props: {
        libraryKey: 'transformations',
        idPrefix: 'transform',
        isMainActionOf: (action, id) =>
          action.type === 'transformation' && action.transformationId === id,
      },
      global: {
        plugins: [desktop.pinia],
        provide: context.provide,
        stubs: { ConfirmModal: true, SettingsTaskModel: true, Teleport: true },
      },
    })
    return { context, wrapper }
  }

  it('adds an item into an empty slot and updates its name and rule', async () => {
    const { context, wrapper } = mountSettings({
      transformations: { items: [], slots: {} },
    })

    await wrapper.get('.empty-slot').trigger('click')
    const id = context.draft.value.transformations.items[0]?.id
    expect(id).toMatch(/^transform-[a-f0-9-]{36}$/)
    expect(context.draft.value.transformations.items).toEqual([
      { id, name: '', rule: '' },
    ])
    expect(context.draft.value.transformations.slots).toEqual({
      [SHORTCUT_SLOT_KEYS[0]!]: id,
    })

    await wrapper.get('.slot-content input').setValue('Summarize')
    await wrapper.get('.slot-content textarea').setValue('Write 3 bullets')

    expect(context.draft.value.transformations.items).toEqual([
      { id, name: 'Summarize', rule: 'Write 3 bullets' },
    ])
  })

  it('deletes an empty slotted item immediately without confirmation', async () => {
    const { context, wrapper } = mountSettings({
      transformations: {
        items: [{ id: 't-1', name: ' ', rule: '' }],
        slots: { [SHORTCUT_SLOT_KEYS[0]!]: 't-1' },
      },
    })

    await wrapper.get('.delete-btn').trigger('click')

    const modal = wrapper.findComponent({ name: 'ConfirmModal' })
    expect(modal.props('open')).toBe(false)
    expect(context.draft.value.transformations.items).toEqual([])
    expect(context.draft.value.transformations.slots).toEqual({})
  })

  it('confirms deletion of a non-empty item and drops dangling main and custom actions', async () => {
    const { context, wrapper } = mountSettings({
      transformations: {
        items: [
          { id: 't-1', name: 'Polish', rule: 'Improve clarity' },
          { id: 't-2', name: 'Shorten', rule: 'Make shorter' },
        ],
        slots: {
          [SHORTCUT_SLOT_KEYS[0]!]: 't-1',
          [SHORTCUT_SLOT_KEYS[1]!]: 't-2',
        },
      },
      actionPages: [
        {
          inputMode: 'selection',
          slots: {
            q: { type: 'transformation', transformationId: 't-1' },
            w: { type: 'transformation', transformationId: 't-2' },
          },
        },
      ],
      customActionSlots: [
        {
          action: { type: 'transformation', transformationId: 't-1' },
          takesSelection: true,
        },
        {
          action: { type: 'transformation', transformationId: 't-2' },
          takesSelection: true,
        },
      ],
    })

    await wrapper.get('.delete-btn').trigger('click')

    // Still present until confirmed
    expect(
      context.draft.value.transformations.items.map((item) => item.id)
    ).toEqual(['t-1', 't-2'])

    const modal = wrapper.findComponent({ name: 'ConfirmModal' })
    expect(modal.props('open')).toBe(true)
    expect(modal.props('message')).toContain('"name":"Polish"')

    modal.vm.$emit('confirm')
    await wrapper.vm.$nextTick()

    expect(
      context.draft.value.transformations.items.map((item) => item.id)
    ).toEqual(['t-2'])
    expect(context.draft.value.transformations.slots).toEqual({
      [SHORTCUT_SLOT_KEYS[1]!]: 't-2',
    })
    expect(context.draft.value.actionPages[0]?.slots).toEqual({
      w: { type: 'transformation', transformationId: 't-2' },
    })
    expect(context.draft.value.customActionSlots[0]?.action).toBeNull()
    expect(context.draft.value.customActionSlots[1]?.action).toEqual({
      type: 'transformation',
      transformationId: 't-2',
    })
  })

  it('shows unslotted rules, edits them, and assigns one to a free slot', async () => {
    const { context, wrapper } = mountSettings({
      transformations: {
        items: [
          { id: 't-1', name: 'Slotted', rule: 'Rule 1' },
          { id: 't-extra', name: 'Extra', rule: 'Rule extra' },
        ],
        slots: { [SHORTCUT_SLOT_KEYS[0]!]: 't-1' },
      },
    })

    expect(wrapper.find('.unslotted-card').exists()).toBe(true)
    const unslottedCard = wrapper.get('.unslotted-card')
    await unslottedCard.get('input').setValue('Renamed extra')
    expect(
      context.draft.value.transformations.items.find(
        (item) => item.id === 't-extra'
      )?.name
    ).toBe('Renamed extra')

    const assignBtn = unslottedCard
      .findAll('button')
      .find((btn) => btn.text().includes('settings.assignFreeSlot'))
    expect(assignBtn).toBeDefined()
    await assignBtn!.trigger('click')

    expect(context.draft.value.transformations.slots).toEqual({
      [SHORTCUT_SLOT_KEYS[0]!]: 't-1',
      [SHORTCUT_SLOT_KEYS[1]!]: 't-extra',
    })
    expect(wrapper.findAll('.unslotted-card')).toHaveLength(0)
  })

  it('drops empty items and their dangling actions on unmount', () => {
    const { context, wrapper } = mountSettings({
      transformations: {
        items: [
          { id: 'empty-1', name: ' ', rule: ' ' },
          { id: 't-2', name: '', rule: 'Keep me' },
        ],
        slots: {
          [SHORTCUT_SLOT_KEYS[0]!]: 'empty-1',
          [SHORTCUT_SLOT_KEYS[1]!]: 't-2',
        },
      },
      actionPages: [
        {
          inputMode: 'selection',
          slots: {
            q: { type: 'transformation', transformationId: 'empty-1' },
            w: { type: 'transformation', transformationId: 't-2' },
          },
        },
      ],
      customActionSlots: [
        {
          action: { type: 'transformation', transformationId: 'empty-1' },
          takesSelection: true,
        },
      ],
    })

    wrapper.unmount()

    expect(
      context.draft.value.transformations.items.map((item) => item.id)
    ).toEqual(['t-2'])
    expect(context.draft.value.transformations.slots).toEqual({
      [SHORTCUT_SLOT_KEYS[1]!]: 't-2',
    })
    expect(context.draft.value.actionPages[0]?.slots).toEqual({
      w: { type: 'transformation', transformationId: 't-2' },
    })
    expect(context.draft.value.customActionSlots[0]?.action).toBeNull()
  })
})
