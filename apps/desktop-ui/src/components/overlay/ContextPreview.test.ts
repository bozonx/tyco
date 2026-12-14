import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { installFakeDesktop } from '../../test/install-fake-desktop'
import ContextPreview from './ContextPreview.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: { count: number }) =>
      params ? `${key}:${params.count}` : key,
  }),
}))

describe('ContextPreview', () => {
  beforeEach(() => {
    installFakeDesktop()
  })

  it('renders text preview and action buttons when enabled', async () => {
    const wrapper = mount(ContextPreview, {
      props: { text: 'Sample context text', disabled: false },
    })

    expect(wrapper.text()).toContain('Sample context text')
    expect(wrapper.find('.context-disabled-banner').exists()).toBe(false)

    // Remove button
    const removeBtn = wrapper.find('button[aria-label="action.removeContext"]')
    expect(removeBtn.exists()).toBe(true)
    await removeBtn.trigger('click')

    expect(wrapper.emitted('update:disabled')?.[0]).toEqual([true])
    expect(wrapper.emitted('remove')).toHaveLength(1)
  })

  it('renders disabled banner and restore button when disabled', async () => {
    const wrapper = mount(ContextPreview, {
      props: { text: 'Sample context text', disabled: true },
    })

    expect(wrapper.find('.context-disabled-banner').exists()).toBe(true)
    expect(wrapper.text()).toContain('menu.contextRemoved')

    const restoreBtn = wrapper.findComponent({ name: 'Button' })
    expect(restoreBtn.exists()).toBe(true)
    await restoreBtn.trigger('click')

    expect(wrapper.emitted('update:disabled')?.[0]).toEqual([false])
    expect(wrapper.emitted('restore')).toHaveLength(1)
  })

  it('applies is-plain class and centered button variant when appearance is plain', () => {
    const wrapper = mount(ContextPreview, {
      props: {
        text: 'Sample context text',
        disabled: true,
        appearance: 'plain',
      },
    })

    const banner = wrapper.find('.context-disabled-banner')
    expect(banner.classes()).toContain('is-plain')
    const restoreBtn = wrapper.findComponent({ name: 'Button' })
    expect(restoreBtn.props('variant')).toBe('neutral')
    expect(restoreBtn.props('size')).toBe('sm')
  })

  it('passes typeText placeholder to ResultTextEditor in editable mode', () => {
    const wrapper = mount(ContextPreview, {
      props: { text: '', editable: true },
    })

    const editor = wrapper.findComponent({ name: 'ResultTextEditor' })
    expect(editor.exists()).toBe(true)
    expect(editor.props('placeholder')).toBe('menu.typeText')
  })

  it('updates the total without a selection and hides it for removed context', async () => {
    const wrapper = mount(ContextPreview, {
      props: { text: 'Some text', editable: true },
    })

    expect(wrapper.get('.preview-character-count').text()).toBe(
      'common.charsCount:9'
    )
    await wrapper.setProps({ text: '' })
    expect(wrapper.get('.preview-character-count').text()).toBe(
      'common.charsCount:0'
    )
    await wrapper.setProps({ disabled: true })
    expect(wrapper.find('.preview-character-count').exists()).toBe(false)
  })

  it('handles diff mode when oldText is provided', () => {
    const wrapper = mount(ContextPreview, {
      props: {
        text: 'New text',
        oldText: 'Old text',
        diffMode: 'split',
        disabled: false,
      },
    })

    expect(wrapper.findComponent({ name: 'Diff' }).exists()).toBe(true)
  })
})
