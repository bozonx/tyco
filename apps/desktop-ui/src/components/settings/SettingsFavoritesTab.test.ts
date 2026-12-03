import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { createTestSettingsContext } from '../../test/settings-context'
import SettingsFavoritesTab from './SettingsFavoritesTab.vue'
import type { UserConfig } from '@tyco/shared'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}))

describe('SettingsFavoritesTab', () => {
  const mountTab = (config: Partial<UserConfig> = {}) => {
    const context = createTestSettingsContext(config)
    const wrapper = mount(SettingsFavoritesTab, {
      global: {
        provide: context.provide,
        stubs: {
          SettingsSection: {
            props: ['title', 'info'],
            template:
              '<div class="settings-section"><slot name="actions" /><slot /></div>',
          },
          FieldPromptTextArea: {
            props: ['modelValue', 'placeholder', 'modalTitle'],
            emits: ['update:modelValue'],
            template:
              '<textarea class="field-prompt-text-area" :data-modal-title="modalTitle" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
          },
          DragHandle: true,
          IconButton: {
            props: ['icon', 'label'],
            emits: ['click'],
            template:
              '<button class="icon-btn" @click="$emit(\'click\')">{{ label }}</button>',
          },
          Button: {
            emits: ['click'],
            template:
              '<button class="btn" @click="$emit(\'click\')"><slot /></button>',
          },
          StateMessage: {
            props: ['message'],
            template: '<div class="state-message">{{ message }}</div>',
          },
          ConfirmModal: true,
        },
      },
    })
    return { wrapper, context }
  }

  it('renders empty state when there are no favorites', () => {
    const { wrapper } = mountTab({ favorites: { items: [] } })
    expect(wrapper.find('.state-message').text()).toBe('settings.noFavorites')
    expect(wrapper.findAll('.favorite-card')).toHaveLength(0)
  })

  it('renders existing favorites list', () => {
    const { wrapper } = mountTab({
      favorites: {
        items: [
          { id: 'favorite-1', text: 'Text 1' },
          { id: 'favorite-2', text: 'Text 2' },
        ],
      },
    })
    const cards = wrapper.findAll('.favorite-card')
    expect(cards).toHaveLength(2)
  })

  it('adds a new favorite to the bottom when Add button is clicked', async () => {
    const { wrapper, context } = mountTab({
      favorites: { items: [{ id: 'favorite-1', text: 'Existing' }] },
    })

    const addBtn = wrapper.find('.btn')
    await addBtn.trigger('click')
    await nextTick()

    const items = context.draft.value.favorites.items
    expect(items).toHaveLength(2)
    expect(items[0]?.id).toBe('favorite-1')
    expect(items[1]?.text).toBe('')
    expect(items[1]?.id).toMatch(/^favorite-[a-f0-9-]{36}$/)
  })

  it('highlights empty favorites with is-empty class', () => {
    const { wrapper } = mountTab({
      favorites: {
        items: [
          { id: 'favorite-1', text: 'Has text' },
          { id: 'favorite-2', text: '   ' },
        ],
      },
    })

    const cards = wrapper.findAll('.favorite-card')
    expect(cards[0]?.classes()).not.toContain('is-empty')
    expect(cards[1]?.classes()).toContain('is-empty')
  })

  it('updates favorite text on textarea input', async () => {
    const { wrapper, context } = mountTab({
      favorites: { items: [{ id: 'favorite-1', text: 'Initial' }] },
    })

    const textarea = wrapper.find('textarea')
    await textarea.setValue('Modified content')
    await nextTick()

    expect(context.draft.value.favorites.items[0]?.text).toBe(
      'Modified content'
    )
  })

  it('deletes a non-empty favorite only upon confirmation', async () => {
    const { wrapper, context } = mountTab({
      favorites: {
        items: [
          { id: 'favorite-1', text: 'Keep' },
          { id: 'favorite-2', text: 'Delete me' },
        ],
      },
    })

    const deleteButtons = wrapper.findAll('.icon-btn')
    expect(deleteButtons).toHaveLength(2)
    await deleteButtons[1]?.trigger('click')
    await nextTick()

    // Not deleted before confirmation
    expect(context.draft.value.favorites.items).toHaveLength(2)

    const modal = wrapper.findComponent({ name: 'ConfirmModal' })
    expect(modal.props('open')).toBe(true)
    modal.vm.$emit('confirm')
    await nextTick()

    expect(context.draft.value.favorites.items).toHaveLength(1)
    expect(context.draft.value.favorites.items[0]?.id).toBe('favorite-1')
  })

  it('deletes an empty favorite immediately without confirmation', async () => {
    const { wrapper, context } = mountTab({
      favorites: {
        items: [
          { id: 'favorite-1', text: 'Keep' },
          { id: 'favorite-2', text: '' },
        ],
      },
    })

    const deleteButtons = wrapper.findAll('.icon-btn')
    expect(deleteButtons).toHaveLength(2)
    await deleteButtons[1]?.trigger('click')
    await nextTick()

    const modal = wrapper.findComponent({ name: 'ConfirmModal' })
    expect(modal.props('open')).toBe(false)
    expect(context.draft.value.favorites.items).toHaveLength(1)
    expect(context.draft.value.favorites.items[0]?.id).toBe('favorite-1')
  })

  it('deletes the confirmed favorite by id even if the list is reordered', async () => {
    const { wrapper, context } = mountTab({
      favorites: {
        items: [
          { id: 'favorite-1', name: 'First', text: 'Body 1' },
          { id: 'favorite-2', name: 'Second', text: 'Body 2' },
        ],
      },
    })

    const deleteButtons = wrapper.findAll('.icon-btn')
    await deleteButtons[1]?.trigger('click')
    await nextTick()

    const modal = wrapper.findComponent({ name: 'ConfirmModal' })
    expect(modal.props('open')).toBe(true)
    expect(modal.props('message')).toContain('"name":"Second"')

    // Reorder before confirming
    context.draft.value.favorites = {
      items: [...context.draft.value.favorites.items].reverse(),
    }
    await nextTick()

    modal.vm.$emit('confirm')
    await nextTick()

    expect(context.draft.value.favorites.items.map((item) => item.id)).toEqual([
      'favorite-1',
    ])
  })

  it('sets FieldPromptTextArea modalTitle from favorite name or fallback tab title', () => {
    const { wrapper } = mountTab({
      favorites: {
        items: [
          { id: 'favorite-1', name: 'Named snippet', text: 'Body 1' },
          { id: 'favorite-2', name: '  ', text: 'Body 2' },
        ],
      },
    })

    const areas = wrapper.findAll('textarea')
    expect(areas[0]?.attributes('data-modal-title')).toBe('Named snippet')
    expect(areas[1]?.attributes('data-modal-title')).toBe(
      'settings.favoritesTab'
    )
  })

  it('warns on duplicate favorite texts and drops empty favorites on unmount', () => {
    const { wrapper, context } = mountTab({
      favorites: {
        items: [
          { id: 'favorite-1', text: 'Same text' },
          { id: 'favorite-2', text: ' Same text ' },
          { id: 'favorite-empty', text: '   ', name: ' ' },
        ],
      },
    })

    expect(wrapper.text()).toContain('toast.favoriteAlreadyExists')

    wrapper.unmount()

    expect(context.draft.value.favorites.items.map((item) => item.id)).toEqual([
      'favorite-1',
      'favorite-2',
    ])
  })
})
