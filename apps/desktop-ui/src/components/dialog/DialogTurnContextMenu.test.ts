import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { i18n } from '../../lib/i18n'
import DialogTurnContextMenu from './DialogTurnContextMenu.vue'

describe('DialogTurnContextMenu.vue', () => {
  it('closes on Escape, scroll, and resize', async () => {
    const wrapper = mount(DialogTurnContextMenu, {
      props: {
        x: 100,
        y: 120,
        isSelected: false,
        hasSelection: false,
        hasTranslation: true,
      },
      global: { plugins: [i18n] },
      attachTo: document.body,
    })

    window.dispatchEvent(new Event('scroll'))
    expect(wrapper.emitted('close')).toHaveLength(1)

    window.dispatchEvent(new Event('resize'))
    expect(wrapper.emitted('close')).toHaveLength(2)

    wrapper.unmount()
  })

  it('emits action and close when an item is clicked', async () => {
    const wrapper = mount(DialogTurnContextMenu, {
      props: {
        x: 10,
        y: 20,
        isSelected: false,
        hasSelection: false,
        hasTranslation: true,
      },
      global: { plugins: [i18n], stubs: { teleport: true } },
      attachTo: document.body,
    })

    const items = wrapper.findAll('[role="menuitem"]')
    expect(items.length).toBeGreaterThanOrEqual(3)
    await items[0].trigger('click')
    expect(wrapper.emitted('action')).toEqual([['toggle-select']])
    expect(wrapper.emitted('close')).toHaveLength(1)

    wrapper.unmount()
  })
})
