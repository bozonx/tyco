import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import ChatPromptsView from './ChatPromptsView.vue'

vi.mock('../composables/use-selection-action-context', () => ({
  useSelectionActionContext: () => ({
    text: 'selected text',
    shortcutsDisabled: false,
  }),
}))

describe('ChatPromptsView.vue', () => {
  it('renders ChatPromptsMenu inside ContentPadding with selection context', () => {
    const wrapper = mount(ChatPromptsView, {
      global: {
        stubs: {
          ContentPadding: {
            template: '<div class="content-padding"><slot /></div>',
          },
          ChatPromptsMenu: {
            props: ['text', 'shortcutsDisabled'],
            template:
              '<div class="chat-prompts-menu" :data-text="text" :data-disabled="String(shortcutsDisabled)">ChatPromptsMenu</div>',
          },
        },
      },
    })

    const menu = wrapper.find('.chat-prompts-menu')
    expect(menu.exists()).toBe(true)
    expect(menu.attributes('data-text')).toBe('selected text')
    expect(menu.attributes('data-disabled')).toBe('false')
  })
})
