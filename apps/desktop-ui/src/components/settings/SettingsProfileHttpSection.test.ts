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
  it('switches the tool in its header between off and by rules', async () => {
    const desktop = installFakeDesktop()
    const wrapper = mountWith()
    const control = wrapper.findComponent(SegmentedControl)
    const props = control.props() as {
      modelValue: string
      options: { id: string }[]
    }
    expect(props.modelValue).toBe('ask')
    expect(props.options.map((item) => item.id)).toEqual(['off', 'ask'])

    control.vm.$emit('update:modelValue', 'off')
    const [tools] = wrapper.emitted('updateTools')![0] as [ProfileToolSettings]
    expect(sourceState(undefined, tools, HTTP_TOOLS)).toBe('off')

    await wrapper.setProps({ tools })
    expect(
      wrapper.find('.settings-section-content').attributes('inert')
    ).toBeDefined()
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
      .vm.$emit(
        'update',
        { access: {}, rules: [], secretVariableIds: ['v'] },
        undefined
      )
    expect(wrapper.emitted('updateHttp')![0]).toEqual([
      { access: {}, rules: [], secretVariableIds: ['v'] },
      undefined,
    ])
    wrapper.unmount()
    desktop.dispose()
  })
})
