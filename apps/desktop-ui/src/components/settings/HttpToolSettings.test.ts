import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import { emptyHttpSettings } from '../../lib/chat-tools/http-access'
import HttpToolSettings from './HttpToolSettings.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}))

const mountWith = (props: Record<string, unknown>) =>
  mount(HttpToolSettings, {
    props: {
      kind: 'aiCommand',
      shared: undefined,
      device: undefined,
      secretVariables: [],
      hasValue: () => true,
      ...props,
    },
  })

describe('HttpToolSettings', () => {
  it('warns about an access a command turned on without a rule', () => {
    const wrapper = mountWith({
      device: { ...emptyHttpSettings(), access: { loopback: 'regular' } },
    })
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
  })

  it('warns about a secret variable for plain HTTP to the internet', () => {
    const wrapper = mountWith({
      shared: { ...emptyHttpSettings(), secretVariableIds: ['v'] },
      secretVariables: [
        { id: 'v', name: 'KEY', aiHttpOrigin: 'http://api.example.com' },
      ],
    })
    expect(wrapper.find('[role="status"]').text()).toContain(
      'http://api.example.com'
    )
  })

  it('grants a secret variable in the shared part', async () => {
    const wrapper = mountWith({
      secretVariables: [
        { id: 'v', name: 'KEY', aiHttpOrigin: 'https://api.example.com' },
        { id: 'w', name: 'NO_SITE' },
      ],
      hasValue: (id: string) => id === 'v',
    })
    expect(wrapper.text()).toContain('https://api.example.com')
    expect(wrapper.text()).toContain('chatTools.http.noSite')
    expect(wrapper.text()).toContain('chatTools.http.noValueHere')
    await wrapper.find('input[type="checkbox"]').setValue(true)
    expect(wrapper.emitted('update')?.[0]).toEqual([
      { access: {}, rules: [], secretVariableIds: ['v'] },
      undefined,
    ])
  })

  it('lets a deleted variable be taken off', async () => {
    const wrapper = mountWith({
      shared: { ...emptyHttpSettings(), secretVariableIds: ['gone'] },
    })
    expect(wrapper.text()).toContain('chatTools.http.missingVariable')
    const remove = wrapper
      .findAll('button')
      .find((button) => button.text().includes('chatTools.http.remove'))!
    await remove.trigger('click')
    expect(wrapper.emitted('update')?.[0]).toEqual([undefined, undefined])
  })

  it('shows nothing to fix for a complete setup', () => {
    const wrapper = mountWith({
      device: {
        ...emptyHttpSettings(),
        access: { loopback: 'regular' },
        rules: [{ origin: 'http://localhost:3000', methods: ['GET'] }],
      },
    })
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
  })
})
