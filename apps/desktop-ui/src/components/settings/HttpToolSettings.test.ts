import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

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
  it('offers asking in a profile only', () => {
    const optionsOf = (kind: string) =>
      (
        mountWith({ kind })
          .findAllComponents({ name: 'SegmentedControl' })[0]
          .props() as { options: { id: string }[] }
      ).options.map((item) => item.id)
    expect(optionsOf('profile')).toEqual(['off', 'ask', 'allow'])
    expect(optionsOf('aiCommand')).toEqual(['off', 'allow'])
  })

  it('keeps the local access on the device', async () => {
    const wrapper = mountWith({ kind: 'profile' })
    const loopback = wrapper.findAllComponents({ name: 'SegmentedControl' })[3]
    loopback.vm.$emit('update:modelValue', 'allow')
    expect(wrapper.emitted('update')?.[0]).toEqual([
      undefined,
      { access: { loopback: 'allow' }, secretVariableIds: [] },
    ])
  })

  it('gives a secret variable out in a profile by its checkbox', async () => {
    const wrapper = mountWith({
      kind: 'profile',
      secretVariables: [{ id: 'v', name: 'KEY' }],
      hasValue: () => false,
    })
    expect(wrapper.text()).toContain('chatTools.http.noValueHere')
    expect(wrapper.find('input[type="text"]').exists()).toBe(false)
    await wrapper.find('input[type="checkbox"]').setValue(true)
    expect(wrapper.emitted('update')?.[0]).toEqual([
      { access: {}, secretVariableIds: ['v'] },
      undefined,
    ])
  })

  it('gives a secret variable out in a command once its origin is valid', async () => {
    const wrapper = mountWith({ secretVariables: [{ id: 'v', name: 'KEY' }] })
    await wrapper.find('input[type="checkbox"]').setValue(true)
    // checked without an origin: nothing is saved yet, the field asks for one
    expect(wrapper.emitted('update')).toBeUndefined()
    expect(wrapper.find('[role="alert"]').text()).toContain(
      'chatTools.http.secretOriginMissing'
    )
    const origin = wrapper.find('input[type="text"]')
    await origin.setValue('https://api.example.com/v1')
    expect(wrapper.emitted('update')).toBeUndefined()
    await origin.setValue('api.example.com')
    expect(wrapper.emitted('update')?.[0]).toEqual([
      {
        access: {},
        secretVariables: [
          { variableId: 'v', origin: 'https://api.example.com' },
        ],
      },
      undefined,
    ])
  })

  it('warns about a secret variable for plain HTTP to the internet', () => {
    const wrapper = mountWith({
      shared: {
        access: { internetHttp: 'allow' },
        secretVariables: [
          { variableId: 'v', origin: 'http://api.example.com' },
        ],
      },
      secretVariables: [{ id: 'v', name: 'KEY' }],
    })
    expect(wrapper.find('[role="status"]').text()).toContain(
      'http://api.example.com'
    )
  })

  it('lets a deleted variable be taken off', async () => {
    const wrapper = mountWith({
      kind: 'profile',
      shared: { access: {}, secretVariableIds: ['gone'] },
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
      shared: {
        access: {},
        secretVariables: [
          { variableId: 'v', origin: 'https://api.example.com' },
        ],
      },
      secretVariables: [{ id: 'v', name: 'KEY' }],
    })
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
  })
})
