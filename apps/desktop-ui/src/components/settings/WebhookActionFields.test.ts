import { mount } from '@vue/test-utils'
import type { CommandConfig } from '@tyco/shared'
import { describe, expect, it, vi } from 'vitest'

import { createCommand } from '../../lib/commands/command-config'
import { createTestSettingsContext } from '../../test/settings-context'
import WebhookActionFields from './WebhookActionFields.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))
vi.mock('../../stores/operations', async () => {
  const { testOperations } = await import('../../lib/operations/testing')
  const tools = testOperations()
  return { useOperationsStore: () => tools }
})

const webhook = (
  operationConfig: Record<string, unknown> = {}
): CommandConfig => ({
  ...createCommand('webhook', 'wh1'),
  name: 'Hook',
  operationConfig: {
    url: 'https://hooks.example.com/run',
    method: 'POST',
    payloadTemplate: '',
    ...operationConfig,
  },
})

const mountFields = (command: CommandConfig) =>
  mount(WebhookActionFields, {
    props: { command },
    global: {
      provide: createTestSettingsContext({
        variables: [{ id: 'token', name: 'TOKEN', isSecret: true }],
      }).provide,
      stubs: { ActionTemplateField: true, InfoTooltip: true },
    },
  })

const updates = (wrapper: ReturnType<typeof mountFields>) =>
  wrapper.emitted('update') ?? []

const button = (wrapper: ReturnType<typeof mountFields>, label: string) =>
  wrapper.findAll('button').find((item) => item.text() === label)!

const templateFields = (wrapper: ReturnType<typeof mountFields>) =>
  wrapper.findAllComponents({ name: 'ActionTemplateField' })

describe('WebhookActionFields.vue', () => {
  it('edits headers as rows', async () => {
    const wrapper = mountFields(webhook({ headers: { Accept: 'text/plain' } }))
    // the editor hands each change back, as the settings do
    await wrapper.setProps({
      onUpdate: (field: string, value: unknown) => {
        const command = wrapper.props('command')
        void wrapper.setProps({
          command: {
            ...command,
            operationConfig: { ...command.operationConfig, [field]: value },
          },
        })
      },
    } as never)
    await wrapper.get('input.header-name').setValue('Content-Type')
    await button(wrapper, 'common.add').trigger('click')
    await wrapper
      .findComponent({ name: 'IconButton' })
      .vm.$emit('click', new MouseEvent('click'))
    // the empty row stays in the editor until it gets a name
    expect(updates(wrapper)).toEqual([
      ['headers', { 'Content-Type': 'text/plain' }],
      ['headers', {}],
    ])
  })

  it('keeps a row with a repeated name in the editor only', async () => {
    const wrapper = mountFields(webhook({ headers: { Accept: 'text/plain' } }))
    await button(wrapper, 'common.add').trigger('click')
    await wrapper.findAll('input.header-name').at(1)!.setValue('accept')
    expect(updates(wrapper)).toEqual([])
    expect(wrapper.findAll('input.header-name')).toHaveLength(2)
    expect(wrapper.text()).toContain('settings.actionWebhookHeaderDuplicate')
  })

  it('does not add a second empty header', async () => {
    const wrapper = mountFields(webhook({ headers: { '': '' } }))
    await button(wrapper, 'common.add').trigger('click')
    expect(updates(wrapper)).toEqual([])
  })

  it('keeps a header value in the config, with its variables', () => {
    const wrapper = mountFields(
      webhook({ headers: { 'X-Device': '{{var:TYCO_DEVICE_ID}}' } })
    )
    expect(wrapper.find('input[type="password"]').exists()).toBe(false)
    const field = templateFields(wrapper).at(-1)!
    expect(field.props('modelValue')).toBe('{{var:TYCO_DEVICE_ID}}')
    expect(field.props('canUseVariables')).toBe(true)
    field.vm.$emit('update:modelValue', 'v2')
    expect(updates(wrapper)).toEqual([['headers', { 'X-Device': 'v2' }]])
  })

  it('offers secret variables in the headers and the body, not in the URL', () => {
    const wrapper = mountFields(webhook({ headers: { Accept: 'text/plain' } }))
    const [url, body, header] = templateFields(wrapper)
    expect(url!.props('canUseSecretVariables')).toBeFalsy()
    expect(body!.props('canUseSecretVariables')).toBe(true)
    expect(header!.props('canUseSecretVariables')).toBe(true)
  })

  it('suggests a secret variable for a credential typed as it is', () => {
    const plain = mountFields(
      webhook({ headers: { Authorization: 'Bearer abc' } })
    )
    expect(plain.text()).toContain(
      'settings.actionWebhookHeaderUseSecretVariable'
    )
    const secret = mountFields(
      webhook({ headers: { Authorization: 'Bearer {{var:TOKEN}}' } })
    )
    expect(secret.text()).not.toContain(
      'settings.actionWebhookHeaderUseSecretVariable'
    )
  })

  it('provides info tooltips on field rows rather than input controls', () => {
    const wrapper = mountFields(webhook())
    const fieldRows = wrapper.findAllComponents({ name: 'FieldRow' })
    expect(fieldRows[0].props('info')).toBe('settings.actionWebhookUrlInfo')
    expect(fieldRows[1].props('info')).toBe('settings.actionWebhookBodyInfo')
    expect(fieldRows[2].props('info')).toBe('settings.actionWebhookHeadersInfo')
  })
})
