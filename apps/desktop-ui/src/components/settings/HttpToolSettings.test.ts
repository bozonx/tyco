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
  it('offers asking in a profile and switches HTTP access in a command', async () => {
    const profile = mountWith({ kind: 'profile' })
    const options = profile
      .getComponent({ name: 'SegmentedControl' })
      .props('options') as { id: string }[]
    expect(options.map((item) => item.id)).toEqual(['off', 'ask', 'allow'])

    const command = mountWith({})
    const switches = command.findAll('input[role="switch"]')
    expect(switches).toHaveLength(4)
    expect((switches[0]!.element as HTMLInputElement).checked).toBe(false)
    await switches[0]!.setValue(true)
    expect(command.emitted('update')?.[0]).toEqual([
      { access: { internetHttps: 'allow' }, secretVariables: [] },
      undefined,
    ])
  })

  it('keeps the local access on the device', async () => {
    const wrapper = mountWith({ kind: 'profile' })
    const loopback = wrapper.findAllComponents({ name: 'SegmentedControl' })[3]
    loopback.vm.$emit('update:modelValue', 'allow')
    expect(wrapper.emitted('update')?.[0]).toEqual([
      undefined,
      { access: { loopback: 'allow' } },
    ])
  })

  it('gives a profile no secret variable until the user checks it', async () => {
    const wrapper = mountWith({
      kind: 'profile',
      secretVariables: [
        { id: 'v1', name: 'KEY_1' },
        { id: 'v2', name: 'KEY_2' },
      ],
      hasValue: (id: string) => id !== 'v1',
    })
    expect(wrapper.text()).toContain('chatTools.http.noValueHere')
    expect(wrapper.find('input[type="text"]').exists()).toBe(false)
    const checkboxes = wrapper.findAll('input[type="checkbox"]')
    expect(checkboxes).toHaveLength(2)
    expect(
      checkboxes.map((box) => (box.element as HTMLInputElement).checked)
    ).toEqual([false, false])

    await checkboxes[1].setValue(true)
    expect(wrapper.emitted('update')?.[0]).toEqual([
      { access: {}, pickedSecretVariableIds: ['v2'] },
      undefined,
    ])
    await wrapper.setProps({
      shared: { access: {}, pickedSecretVariableIds: ['v2'] },
    })
    await wrapper.findAll('input[type="checkbox"]')[1].setValue(false)
    // nothing picked is nothing to keep
    expect(wrapper.emitted('update')?.[1]).toEqual([undefined, undefined])
  })

  it('gives a secret variable out in a command once its origin is valid', async () => {
    const wrapper = mountWith({ secretVariables: [{ id: 'v', name: 'KEY' }] })
    await wrapper
      .find('input[type="checkbox"]:not([role="switch"])')
      .setValue(true)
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

  it('warns about a secret variable over plain HTTP without blocking local or internet origins', () => {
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
      'chatTools.http.warnPlainSecret'
    )
    expect(wrapper.find('[role="status"]').text()).toContain(
      'http://api.example.com'
    )
  })

  it('lets a deleted variable be taken off', async () => {
    const wrapper = mountWith({
      kind: 'profile',
      shared: { access: {}, pickedSecretVariableIds: ['gone'] },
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
        access: { internetHttps: 'allow' },
        secretVariables: [
          { variableId: 'v', origin: 'https://api.example.com' },
        ],
      },
      secretVariables: [{ id: 'v', name: 'KEY' }],
    })
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
  })

  it('warns that a command reaches no site until its access allows it', () => {
    const wrapper = mountWith({
      shared: {
        access: {},
        secretVariables: [
          { variableId: 'v', origin: 'https://api.example.com' },
        ],
      },
      secretVariables: [{ id: 'v', name: 'KEY' }],
    })
    expect(wrapper.find('[role="status"]').text()).toContain(
      'chatTools.http.warnAccessOff'
    )
  })
})
