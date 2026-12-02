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
    })
    expect(device).toEqual({
      access: { localNetwork: 'allow', loopback: 'allow' },
    })
    expect(sourceState(undefined, enabled, HTTP_TOOLS)).toBe('allow')
    wrapper.unmount()
    desktop.dispose()
  })

  it('selects nothing in the header while the rows differ', () => {
    const desktop = installFakeDesktop()
    const wrapper = mountWith({ http: { access: { internetHttps: 'allow' } } })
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
      .vm.$emit(
        'update',
        { access: {}, pickedSecretVariableIds: ['v'] },
        undefined
      )
    expect(wrapper.emitted('updateHttp')![0]).toEqual([
      { access: {}, pickedSecretVariableIds: ['v'] },
      undefined,
    ])
    wrapper.unmount()
    desktop.dispose()
  })

  it('lists remembered HTTP approvals (shared and device-local) and emits removeApproval', async () => {
    const desktop = installFakeDesktop()
    const wrapper = mountWith({
      secretVariables: [{ id: 'tok', name: 'API_TOKEN' }],
      chatApprovals: [
        {
          origin: 'https://api.example.com',
          addressClass: 'public',
          access: 'write',
          secretVariableIds: ['tok'],
        },
      ],
      device: {
        access: {},
        chatApprovals: [
          {
            origin: 'http://localhost:8080',
            addressClass: 'loopback',
            access: 'read',
          },
        ],
      },
    })
    const block = wrapper.find('[data-testid="http-chat-approvals"]')
    expect(block.exists()).toBe(true)
    expect(block.text()).toContain('https://api.example.com')
    expect(block.text()).toContain('API_TOKEN')
    expect(block.text()).toContain('http://localhost:8080')
    expect(block.text()).toContain('chatTools.http.onThisDevice')

    const removeButtons = block.findAll('button')
    await removeButtons[0]!.trigger('click')
    expect(wrapper.emitted('removeApproval')?.[0]).toEqual([
      'https://api.example.com',
      'public',
    ])
    wrapper.unmount()
    desktop.dispose()
  })
})
