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

  it('warns about a credential for plain HTTP to the internet', () => {
    const wrapper = mountWith({
      shared: {
        ...emptyHttpSettings(),
        credentials: [
          {
            variableId: 'v',
            origin: 'http://api.example.com',
            header: 'X-Key',
          },
        ],
      },
      secretVariables: [{ id: 'v', name: 'KEY' }],
    })
    expect(wrapper.find('[role="status"]').text()).toContain(
      'http://api.example.com'
    )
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
