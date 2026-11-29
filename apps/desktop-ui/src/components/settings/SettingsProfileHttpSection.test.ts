import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import { HTTP_SOURCE, sourceState } from '../../lib/chat-tools/tool-catalog'
import { CORE_CATALOG } from '../../lib/chat-tools/tool-catalog-entries'
import { installFakeDesktop } from '../../test/install-fake-desktop'
import SegmentedControl from '../common/SegmentedControl.vue'
import HttpToolSettings from './HttpToolSettings.vue'
import SettingsProfileHttpSection from './SettingsProfileHttpSection.vue'
import type { ProfileToolSettings } from '@tyco/shared'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

const HTTP_TOOLS = CORE_CATALOG.find(
  (entry) => entry.source === HTTP_SOURCE
)!.tools

const mountWith = (props: Record<string, unknown> = {}) =>
  mount(SettingsProfileHttpSection, {
    props: {
      tools: undefined,
      catalog: undefined,
      http: undefined,
      device: undefined,
      secretVariables: [],
      hasValue: () => true,
      ...props,
    },
  })

describe('SettingsProfileHttpSection', () => {
  it('switches the tool in its header and sets every row at once', async () => {
    const desktop = installFakeDesktop()
    const wrapper = mountWith()
    const control = wrapper.findComponent(SegmentedControl)
    const props = control.props() as {
      modelValue: string
      options: { id: string }[]
    }
    expect(props.modelValue).toBe('ask')
    expect(props.options.map((item) => item.id)).toEqual([
      'off',
      'ask',
      'allow',
    ])

    control.vm.$emit('update:modelValue', 'off')
    const [tools] = wrapper.emitted('updateTools')![0] as [ProfileToolSettings]
    expect(sourceState(undefined, tools, HTTP_TOOLS)).toBe('off')
    // the rows are kept
    expect(wrapper.emitted('updateHttp')).toBeUndefined()

    await wrapper.setProps({ tools })
    expect(
      wrapper.find('.settings-section-content').attributes('inert')
    ).toBeDefined()

    control.vm.$emit('update:modelValue', 'allow')
    const [shared, device, enabled] = wrapper.emitted('updateHttp')![0] as [
      unknown,
      unknown,
      ProfileToolSettings,
    ]
    expect(shared).toEqual({
      access: { internetHttps: 'allow', internetHttp: 'allow' },
      secretVariableIds: [],
    })
    expect(device).toEqual({
      access: { localNetwork: 'allow', loopback: 'allow' },
      secretVariableIds: [],
    })
    expect(sourceState(undefined, enabled, HTTP_TOOLS)).toBe('allow')
    wrapper.unmount()
    desktop.dispose()
  })

  it('selects nothing in the header while the rows differ', () => {
    const desktop = installFakeDesktop()
    const wrapper = mountWith({
      http: { access: { internetHttps: 'allow' }, secretVariableIds: [] },
    })
    const control = wrapper.findComponent(SegmentedControl)
    expect((control.props() as { modelValue: string }).modelValue).toBe('mixed')
    wrapper.unmount()
    desktop.dispose()
  })

  it('shows the tool as off everywhere when the catalog switched it off', () => {
    const desktop = installFakeDesktop()
    const wrapper = mountWith({
      catalog: { sources: { 'core:http': { isEnabled: false } } },
    })
    expect(wrapper.text()).toContain('toolPermissions.sourceOffEverywhere')
    expect(
      wrapper.find('.settings-section-content').attributes('inert')
    ).toBeDefined()
    wrapper.unmount()
    desktop.dispose()
  })

  it('passes the settings changes on', () => {
    const desktop = installFakeDesktop()
    const wrapper = mountWith()
    wrapper
      .findComponent(HttpToolSettings)
      .vm.$emit('update', { access: {}, secretVariableIds: ['v'] }, undefined)
    expect(wrapper.emitted('updateHttp')![0]).toEqual([
      { access: {}, secretVariableIds: ['v'] },
      undefined,
    ])
    wrapper.unmount()
    desktop.dispose()
  })
})
