import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import SecretVariableAiOrigin from './SecretVariableAiOrigin.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

describe('SecretVariableAiOrigin', () => {
  it('applies a typed site when the field is left, https assumed', async () => {
    const wrapper = mount(SecretVariableAiOrigin, {
      props: { modelValue: undefined },
    })
    const input = wrapper.find('input')
    await input.setValue('api.example.com/')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    await input.trigger('blur')
    expect(wrapper.emitted('update:modelValue')).toEqual([
      ['https://api.example.com'],
    ])
  })

  it('keeps a value that is not a site and says why', async () => {
    const wrapper = mount(SecretVariableAiOrigin, {
      props: { modelValue: 'https://api.example.com' },
    })
    const input = wrapper.find('input')
    await input.setValue('https://api.example.com/v1')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.text()).toContain('variables.aiHttpOriginInvalid')
  })

  it('clears the site with an empty field', async () => {
    const wrapper = mount(SecretVariableAiOrigin, {
      props: { modelValue: 'https://api.example.com' },
    })
    const input = wrapper.find('input')
    await input.setValue('')
    await input.trigger('blur')
    expect(wrapper.emitted('update:modelValue')).toEqual([[null]])
  })
})
