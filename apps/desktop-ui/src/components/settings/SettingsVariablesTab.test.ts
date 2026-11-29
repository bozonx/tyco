import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { createTestSettingsContext } from '../../test/settings-context'
import {
  installFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import {
  DEFAULT_USER_CONFIG,
  normalizeUserConfig,
  type UserConfig,
} from '@tyco/shared'

import SettingsVariablesTab from './SettingsVariablesTab.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}))

/** Picks a kind of variable in the menu of the create button */
async function createVariable(
  wrapper: ReturnType<typeof mount>,
  label: string
) {
  await wrapper.get('.add-btn button').trigger('click')
  const item = wrapper
    .findAll('[role="menuitem"]')
    .find((candidate) => candidate.text().includes(label))!
  await item.trigger('click')
  await flushPromises()
}

describe('SettingsVariablesTab.vue', () => {
  let desktop: TestDesktop

  beforeEach(() => {
    desktop = installFakeDesktop()
  })

  afterEach(() => {
    desktop.dispose()
  })

  const mountTab = (
    variables: Array<{ id: string; name: string; isSecret?: boolean }> = [],
    commands: Partial<UserConfig>['commands'] = [],
    variableValues: Record<string, string> = {}
  ) => {
    const context = createTestSettingsContext({
      variables,
      variableValues,
      ...(commands.length ? { commands } : {}),
    })
    return {
      context,
      wrapper: mount(SettingsVariablesTab, {
        global: {
          provide: context.provide,
          stubs: {
            Teleport: true,
            DragHandle: {
              emits: ['drag'],
              template: '<button class="drag-handle-stub" />',
            },
            FieldPromptTextArea: {
              props: ['modelValue', 'placeholder', 'modalTitle', 'dataTestid'],
              emits: ['update:modelValue'],
              template:
                '<textarea class="prompt-textarea-stub" :data-testid="dataTestid" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
            },
            ConfirmModal: {
              props: ['open', 'message'],
              emits: ['confirm', 'cancel'],
              template:
                '<div v-if="open" class="confirm-stub">{{ message }}<slot /><button class="confirm-yes" @click="$emit(\'confirm\')" /></div>',
            },
          },
        },
      }),
    }
  }

  it('renders section title, info popover, and create button', () => {
    const { wrapper } = mountTab()
    const section = wrapper.findComponent({ name: 'SettingsSection' })
    expect(section.props('title')).toBe('variables.listTitle')

    const createBtn = wrapper.find('.add-btn')
    expect(createBtn.exists()).toBe(true)
    expect(createBtn.text()).toContain('variables.create')

    const popover = wrapper.findComponent({ name: 'InfoPopover' })
    expect(popover.exists()).toBe(true)
  })

  it('contains variable guidance, secrets warning, and built-ins in the info popover', async () => {
    const { wrapper } = mountTab()
    const popover = wrapper.findComponent({ name: 'InfoPopover' })
    await popover.find('button').trigger('click')
    expect(popover.text()).toContain('variables.hint')
    expect(popover.text()).toContain('variables.secretsNote')
    expect(popover.text()).toContain('variables.builtinTitle')
    expect(popover.text()).toContain('{{var:TYCO_USER_DIR}}')
    expect(popover.text()).toContain('{{var:TYCO_DEVICE_ID}}')
  })

  it('creates a new variable directly at the start of the list with animation when create button is clicked', async () => {
    const { wrapper, context } = mountTab([{ id: 'v1', name: 'EXISTING' }])
    expect(context.draft.value.variables).toHaveLength(1)

    await createVariable(wrapper, 'variables.createPlain')

    expect(context.draft.value.variables).toHaveLength(2)
    // Newly created variable is at index 0 (start of the list)
    const firstVar = context.draft.value.variables[0]!
    expect(firstVar.name).toBe('VAR')

    const cards = wrapper.findAll('.variable-card')
    expect(cards).toHaveLength(2)
    expect(cards[0]?.classes()).toContain('is-new')
  })

  it('creates a secret variable whose value goes to the secret store only', async () => {
    const stored: Record<string, string> = {}
    desktop.backend.handle('set_secret', ({ id, value }) => {
      stored[id] = value
    })
    desktop.backend.handle('get_secret_statuses', () =>
      Object.fromEntries(
        Object.keys(stored).map((id) => [id, { origins: [], available: true }])
      )
    )
    const { wrapper, context } = mountTab()
    await createVariable(wrapper, 'variables.createSecret')
    const variable = context.draft.value.variables[0]!
    expect(variable).toMatchObject({ name: 'VAR', isSecret: true })
    // the type is fixed: there is nothing to switch it with
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false)
    expect(
      wrapper.find(`[data-testid="variable-value-${variable.id}"]`).exists()
    ).toBe(false)
    const field = wrapper.get(
      `[data-testid="variable-secret-value-${variable.id}"]`
    )
    await field.get('input').setValue('abc')
    await field.get('input').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(stored).toEqual({ [`var.${variable.id}`]: 'abc' })
    expect(context.draft.value.variableValues).toEqual({})
    expect(wrapper.text()).not.toContain('variables.valueNotSet')
  })

  it('explains where a secret variable goes', async () => {
    const { wrapper } = mountTab([
      { id: 'token', name: 'TOKEN', isSecret: true },
    ])
    const popover = wrapper.findAllComponents({ name: 'InfoPopover' }).at(1)!
    await popover.find('button').trigger('click')
    for (const key of [
      'variables.secretInfo',
      'variables.secretWhereHeaders',
      'variables.secretWhereBody',
      'variables.secretWhereScript',
      'variables.secretNotElsewhere',
    ])
      expect(popover.text()).toContain(key)
  })

  it('shows empty message when there are no variables', () => {
    const { wrapper } = mountTab([])
    expect(wrapper.find('.variables-empty').exists()).toBe(true)
    expect(wrapper.find('.variables-empty').text()).toBe('variables.empty')
  })

  it('lists existing variables and allows updating value via textarea', async () => {
    const { wrapper, context } = mountTab([{ id: 'v1', name: 'CUSTOM_VAR' }])
    expect(wrapper.find('.variables-empty').exists()).toBe(false)
    const card = wrapper.find('[data-testid="variable-v1"]')
    expect(card.exists()).toBe(true)
    const badge = card.find('.variable-card-actions .variable-usage-badge')
    expect(badge.exists()).toBe(true)
    expect(badge.text()).toBe('0')
    expect(badge.classes()).toContain('ui-badge--muted')
    expect(badge.attributes('title')).toBe('variables.unused')
    expect(badge.attributes('aria-label')).toBe('variables.unused')
    expect(card.text()).not.toContain('{{var:CUSTOM_VAR}}')
    expect(wrapper.find('.drag-handle-stub').exists()).toBe(true)

    const textarea = wrapper.find('[data-testid="variable-value-v1"]')
    expect(textarea.exists()).toBe(true)
    await textarea.setValue('my-new-value')

    expect(context.draft.value.variableValues['v1']).toBe('my-new-value')
  })

  it('shows nested reference errors', async () => {
    const { wrapper, context } = mountTab([
      { id: 'root', name: 'ROOT' },
      { id: 'child', name: 'CHILD' },
    ])
    context.draft.value.variableValues = {
      root: '{{var:CHILD}}',
      child: '{{var:ROOT}}',
    }
    await nextTick()
    expect(wrapper.text()).toContain('variables.hintCycle')
    await wrapper
      .find('[data-testid="variable-root"] .variable-card-actions button')
      .trigger('click')
    expect(wrapper.find('.confirm-stub').text()).toContain('"count":1')
    expect(context.draft.value.variables).toHaveLength(2)
  })

  it('removes an empty variable immediately without confirmation', async () => {
    const { wrapper, context } = mountTab([{ id: 'v1', name: 'VAR' }])
    const removeBtn = wrapper.find(
      '[data-testid="variable-v1"] .variable-card-actions button'
    )
    await removeBtn.trigger('click')

    expect(context.draft.value.variables).toHaveLength(0)
    expect(wrapper.find('.confirm-stub').exists()).toBe(false)
  })

  it('asks for confirmation before removing a variable when a field is set', async () => {
    const { wrapper, context } = mountTab([{ id: 'v1', name: 'CUSTOM_VAR' }])
    const removeBtn = wrapper.find(
      '[data-testid="variable-v1"] .variable-card-actions button'
    )
    await removeBtn.trigger('click')

    expect(context.draft.value.variables).toHaveLength(1)
    expect(wrapper.find('.confirm-stub').exists()).toBe(true)
    expect(wrapper.find('.confirm-stub').text()).toContain('CUSTOM_VAR')

    await wrapper.find('.confirm-yes').trigger('click')
    expect(context.draft.value.variables).toHaveLength(0)
  })

  it('asks for confirmation before removing an unused variable with a value', async () => {
    const { wrapper, context } = mountTab([{ id: 'v1', name: 'VAR' }], [], {
      v1: 'https://example.com',
    })
    const removeBtn = wrapper.find(
      '[data-testid="variable-v1"] .variable-card-actions button'
    )
    await removeBtn.trigger('click')

    expect(context.draft.value.variables).toHaveLength(1)
    expect(wrapper.find('.confirm-stub').exists()).toBe(true)
    expect(wrapper.find('.confirm-stub').text()).toContain('VAR')

    await wrapper.find('.confirm-yes').trigger('click')
    expect(context.draft.value.variables).toHaveLength(0)
  })

  it('asks before removing a variable that commands use', async () => {
    const { wrapper, context } = mountTab(
      [{ id: 'v1', name: 'NOTES' }],
      normalizeUserConfig({
        ...DEFAULT_USER_CONFIG,
        commands: [
          {
            id: 'c1',
            name: 'Ask',
            operationId: 'core.aiTask',
            operationConfig: { prompt: '{{var:NOTES}}' },
          },
        ],
      }).commands
    )
    const badge = wrapper.find(
      '[data-testid="variable-v1"] .variable-card-actions .variable-usage-badge'
    )
    expect(badge.text()).toBe('1')
    expect(badge.classes()).toContain('ui-badge--neutral')
    const usersLabel =
      'variables.usedBy {"count":1}\nvariables.usersCommands {"names":"Ask"}'
    expect(badge.attributes('title')).toBe(usersLabel)
    expect(badge.attributes('aria-label')).toBe(usersLabel)

    await wrapper
      .find('[data-testid="variable-v1"] .variable-card-actions button')
      .trigger('click')
    expect(context.draft.value.variables).toHaveLength(1)
    expect(wrapper.find('.confirm-stub').text()).toContain('"count":1')
    expect(wrapper.get('[data-testid="variable-remove-users"]').text()).toBe(
      'variables.usersCommands {"names":"Ask"}'
    )

    await wrapper.find('.confirm-yes').trigger('click')
    expect(context.draft.value.variables).toHaveLength(0)
  })

  it('warns about a missing value only when something refers to the variable', async () => {
    const { wrapper, context } = mountTab([{ id: 'v1', name: 'NOTES' }])
    expect(wrapper.text()).not.toContain('variables.valueNotSet')
    expect(wrapper.text()).not.toContain('variables.unsetUsedOnDevice')

    context.draft.value.commands = normalizeUserConfig({
      ...DEFAULT_USER_CONFIG,
      commands: [
        {
          id: 'c1',
          name: 'Ask',
          operationId: 'core.aiTask',
          operationConfig: { prompt: '{{var:NOTES}}' },
        },
      ],
    }).commands
    await nextTick()
    expect(wrapper.text()).toContain('variables.valueNotSet')
    expect(wrapper.text()).toContain('variables.unsetUsedOnDevice {"count":1}')
  })

  it('edits a name only after the pencil, and renames what refers to it', async () => {
    const { wrapper, context } = mountTab(
      [{ id: 'v1', name: 'NOTES' }],
      normalizeUserConfig({
        ...DEFAULT_USER_CONFIG,
        commands: [
          {
            id: 'c1',
            name: 'Ask',
            operationId: 'core.aiTask',
            operationConfig: { prompt: '{{var:NOTES}}' },
          },
        ],
      }).commands
    )
    expect(
      wrapper.find('[data-testid="variable-name-input-v1"]').exists()
    ).toBe(false)
    expect(wrapper.get('[data-testid="variable-name-v1"]').text()).toBe('NOTES')

    await wrapper.get('[data-testid="variable-rename-v1"]').trigger('click')
    const input = wrapper.get('[data-testid="variable-name-input-v1"]')
    expect(wrapper.text()).toContain('variables.renameUpdates {"count":1}')

    await input.setValue('DROPPED')
    await input.trigger('keydown', { key: 'Escape' })
    expect(context.draft.value.variables[0]!.name).toBe('NOTES')
    expect(
      wrapper.find('[data-testid="variable-name-input-v1"]').exists()
    ).toBe(false)

    await wrapper.get('[data-testid="variable-rename-v1"]').trigger('click')
    const again = wrapper.get('[data-testid="variable-name-input-v1"]')
    await again.setValue('NOTES_DIR')
    await again.trigger('keydown', { key: 'Enter' })
    expect(context.draft.value.variables[0]!.name).toBe('NOTES_DIR')
    expect(context.draft.value.commands[0]!.operationConfig.prompt).toBe(
      '{{var:NOTES_DIR}}'
    )
    expect(wrapper.get('[data-testid="variable-name-v1"]').text()).toBe(
      'NOTES_DIR'
    )
  })

  it('normalizes a typed name and shows an issue only while it is there', async () => {
    const { wrapper, context } = mountTab([{ id: 'v1', name: 'NOTES' }])
    await wrapper.get('[data-testid="variable-rename-v1"]').trigger('click')
    const input = wrapper.get('[data-testid="variable-name-input-v1"]')
    await input.setValue('notes dir')
    expect((input.element as HTMLInputElement).value).toBe('NOTES_DIR')
    expect(wrapper.text()).not.toContain('variables.errorInvalidName')
    await input.setValue('заметки')
    expect(wrapper.text()).toContain('variables.errorInvalidName')
    await input.setValue('')
    expect(wrapper.text()).not.toContain('variables.errorNoName')
    await input.setValue('docs')
    await wrapper
      .get('[data-testid="variable-name-input-v1-commit"]')
      .trigger('click')
    expect(context.draft.value.variables[0]!.name).toBe('DOCS')
  })

  it('opens the name of a new variable for editing', async () => {
    const { wrapper, context } = mountTab()
    await createVariable(wrapper, 'variables.createPlain')
    const id = context.draft.value.variables[0]!.id
    expect(
      wrapper.find(`[data-testid="variable-name-input-${id}"]`).exists()
    ).toBe(true)
  })
})
