import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import { i18n } from '../../lib/i18n'
import InlineEditField from './InlineEditField.vue'

const wrappers: ReturnType<typeof mount>[] = []
function setup(props: Record<string, unknown> = {}) {
  const wrapper = mount(InlineEditField, {
    attachTo: document.body,
    global: { plugins: [i18n] },
    props: { modelValue: 'NAME', label: 'Name', testId: 'field', ...props },
  })
  wrappers.push(wrapper)
  return { wrapper, input: wrapper.get('input') }
}

afterEach(() => wrappers.splice(0).forEach((wrapper) => wrapper.unmount()))

describe('InlineEditField', () => {
  it('applies on Enter and the check, drops on Escape and the cross', async () => {
    const { wrapper, input } = setup()
    await input.trigger('keydown', { key: 'Enter' })
    await wrapper.get('[data-testid="field-commit"]').trigger('click')
    expect(wrapper.emitted('commit')).toHaveLength(2)
    await input.trigger('keydown', { key: 'Escape' })
    await wrapper.get('[data-testid="field-cancel"]').trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(2)
  })

  it('applies when focus leaves it, but not when it moves to its buttons', async () => {
    const { wrapper, input } = setup()
    const cancel = wrapper.get('[data-testid="field-cancel"]').element
    await input.trigger('focusout', { relatedTarget: cancel })
    expect(wrapper.emitted('commit')).toBeUndefined()
    await input.trigger('focusout', { relatedTarget: document.body })
    expect(wrapper.emitted('commit')).toHaveLength(1)
  })

  it('normalizes typed text and keeps the caret', async () => {
    const { wrapper, input } = setup({
      modelValue: '',
      normalize: (value: string) => value.toUpperCase(),
    })
    const element = input.element as HTMLInputElement
    element.value = 'abc'
    element.setSelectionRange(1, 1)
    await input.trigger('input')
    expect(element.value).toBe('ABC')
    expect(element.selectionStart).toBe(1)
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['ABC'])
  })

  it('shows the error instead of the note', () => {
    const { wrapper } = setup({ note: 'Will update 2', error: 'Bad name' })
    expect(wrapper.text()).toContain('Bad name')
    expect(wrapper.text()).not.toContain('Will update 2')
  })
})
