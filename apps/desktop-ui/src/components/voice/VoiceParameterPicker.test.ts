import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import VoiceParameterPicker from './VoiceParameterPicker.vue'

const options = [
  { id: 'en', name: 'English' },
  { id: 'de', name: 'German' },
  { id: 'fr', name: 'French' },
]

describe('VoiceParameterPicker', () => {
  it('picks an option via click and via slot key', async () => {
    const wrapper = mount(VoiceParameterPicker, {
      props: { parameterLabel: 'Language', options },
    })
    await wrapper.findAll('.voice-param-option')[1]!.trigger('click')
    expect(wrapper.emitted('pick')?.[0]).toEqual(['de'])

    const handled = wrapper.vm.handleKeyDown(
      new KeyboardEvent('keydown', { code: 'KeyE', key: 'e' })
    )
    expect(handled).toBe(true)
    expect(wrapper.emitted('pick')?.[1]).toEqual(['fr'])
    wrapper.unmount()
  })

  it('resets pageStart when options change', async () => {
    const wrapper = mount(VoiceParameterPicker, {
      props: { parameterLabel: 'Language', options },
    })
    await wrapper.setProps({ options: [{ id: 'es', name: 'Spanish' }] })
    expect(wrapper.vm.pageStart).toBe(0)
    wrapper.unmount()
  })
})
