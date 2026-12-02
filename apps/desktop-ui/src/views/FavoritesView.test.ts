import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import FavoritesView from './FavoritesView.vue'

vi.mock('../composables/use-selection-action-context', () => ({
  useSelectionActionContext: () => ({ text: '', shortcutsDisabled: true }),
}))

describe('FavoritesView.vue', () => {
  it('renders FavoritesMenu inside ContentPadding with shortcutsDisabled context', () => {
    const wrapper = mount(FavoritesView, {
      global: {
        stubs: {
          ContentPadding: {
            template: '<div class="content-padding"><slot /></div>',
          },
          FavoritesMenu: {
            props: ['shortcutsDisabled'],
            template:
              '<div class="favorites-menu" :data-disabled="String(shortcutsDisabled)">FavoritesMenu</div>',
          },
        },
      },
    })

    const menu = wrapper.find('.favorites-menu')
    expect(menu.exists()).toBe(true)
    expect(menu.attributes('data-disabled')).toBe('true')
  })
})
