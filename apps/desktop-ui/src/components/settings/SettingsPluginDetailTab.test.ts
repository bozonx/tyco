import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useOperationsStore } from '../../stores/operations'
import {
  installFakeDesktop,
  type TestDesktop,
} from '../../test/install-fake-desktop'
import { createTestSettingsContext } from '../../test/settings-context'
import SettingsPluginDetailTab from './SettingsPluginDetailTab.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

describe('SettingsPluginDetailTab.vue', () => {
  let context: ReturnType<typeof createTestSettingsContext>
  let desktop: TestDesktop
  beforeEach(() => {
    desktop = installFakeDesktop()
    context = createTestSettingsContext({ isInDevelopment: true, plugins: {} })
  })
  afterEach(() => desktop.dispose())

  const pluginWithConfig = {
    pluginId: 'SamplePlugin',
    labelKey: 'plugin.sample.label',
    isEnabled: true,
    fields: [{ type: 'text' as const, name: 'token', value: 'secret123' }],
  }

  it('renders plugin details with fields when enabled', () => {
    const wrapper = mount(SettingsPluginDetailTab, {
      props: { plugin: pluginWithConfig },
      global: {
        provide: context.provide,
        stubs: {
          Button: {
            template:
              '<button class="btn-stub" @click="$emit(\'click\')"><slot /></button>',
          },
          FieldSwitch: {
            props: ['modelValue', 'label'],
            template:
              '<button class="checkbox-stub" :data-enabled="modelValue" @click="$emit(\'update:modelValue\', !value)">{{ label }}</button>',
          },
          ConfigFields: {
            props: ['config'],
            template: '<div class="fields-stub" />',
          },
        },
      },
    })

    expect(wrapper.text()).toContain('plugin.sample.label')
    expect(wrapper.find('.fields-stub').exists()).toBe(true)
  })

  it('goes back to the plugins from the back button', async () => {
    const wrapper = mount(SettingsPluginDetailTab, {
      props: { plugin: pluginWithConfig },
      global: {
        provide: context.provide,
        stubs: {
          Button: {
            template:
              '<button class="btn-back" @click="$emit(\'click\')"><slot /></button>',
          },
          FieldSwitch: true,
          ConfigFields: true,
        },
      },
    })

    await wrapper.find('.btn-back').trigger('click')
    expect(context.navigate).toHaveBeenCalledWith('plugins')
  })

  it('switches the plugin from its toggle', async () => {
    const wrapper = mount(SettingsPluginDetailTab, {
      props: { plugin: pluginWithConfig },
      global: {
        provide: context.provide,
        stubs: {
          Button: true,
          FieldSwitch: {
            props: ['modelValue', 'label'],
            template:
              '<button class="checkbox-stub" @click="$emit(\'update:modelValue\', false)">toggle</button>',
          },
          ConfigFields: true,
        },
      },
    })

    await wrapper.find('.checkbox-stub').trigger('click')
    expect(context.draft.value.plugins.SamplePlugin).toEqual({
      isEnabled: false,
      settings: {},
    })
  })

  it('stores the modified plugin config', async () => {
    const wrapper = mount(SettingsPluginDetailTab, {
      props: { plugin: pluginWithConfig },
      global: {
        provide: context.provide,
        stubs: {
          Button: true,
          FieldSwitch: true,
          ConfigFields: {
            props: ['config'],
            template:
              '<button class="cfg-stub" @click="$emit(\'update:values\', { token: \'new-token\' })">update</button>',
          },
        },
      },
    })

    await wrapper.find('.cfg-stub').trigger('click')
    expect(context.draft.value.plugins.SamplePlugin).toEqual({
      isEnabled: false,
      settings: { token: 'new-token' },
    })
  })

  it('shows disabled hint when plugin is not enabled', () => {
    const wrapper = mount(SettingsPluginDetailTab, {
      props: { plugin: { ...pluginWithConfig, isEnabled: false } },
      global: {
        provide: context.provide,
        stubs: { Button: true, FieldSwitch: true, ConfigFields: true },
      },
    })

    expect(wrapper.find('.fields-stub').exists()).toBe(false)
    expect(wrapper.text()).toContain('settings.pluginDisabledHint')
  })

  it('offers a folder picker for the notes setting and previews plugin tools', async () => {
    const previewConfig = vi.fn(async (config: Record<string, unknown>) => ({
      issues: [{ messageKey: 'plugin.sample.problem' }],
      samples: [`${String(config.folder)}/note.md`],
    }))
    useOperationsStore().registerPluginOperations('SamplePlugin', [
      {
        id: 'write',
        description: 'Writes',
        inputSchema: { type: 'object' },
        previewConfig,
        run: async () => ({ ok: true }),
      },
    ])
    const wrapper = mount(SettingsPluginDetailTab, {
      props: {
        plugin: {
          ...pluginWithConfig,
          directoryFieldName: 'folder',
          fields: [{ type: 'text' as const, name: 'folder', value: '/notes' }],
        },
      },
      global: {
        provide: context.provide,
        stubs: {
          ConfigFields: {
            props: ['config', 'directoryField'],
            template: '<div class="fields-stub" :data-dir="directoryField" />',
          },
        },
      },
    })
    await flushPromises()

    expect(wrapper.get('.fields-stub').attributes('data-dir')).toBe('folder')
    expect(previewConfig).toHaveBeenCalledWith({ folder: '/notes' })
    expect(wrapper.get('[role="alert"]').text()).toBe('plugin.sample.problem')
    expect(wrapper.get('pre').text()).toBe('/notes/note.md')
  })

  it('turns the voice call of a plugin operation off and sets its phrases', async () => {
    useOperationsStore().registerPluginOperations('SamplePlugin', [
      {
        id: 'write',
        description: 'Writes',
        inputSchema: { type: 'object' },
        voicePhrasesKey: 'plugin.sample.voice',
        run: async () => ({ ok: true }),
      },
    ])
    const wrapper = mount(SettingsPluginDetailTab, {
      props: { plugin: pluginWithConfig },
      global: {
        provide: context.provide,
        stubs: {
          ConfigFields: true,
          FieldSwitch: {
            props: ['modelValue', 'label'],
            template:
              '<button class="switch-stub" :data-label="label" @click="$emit(\'update:modelValue\', !modelValue)" />',
          },
          FieldTextArea: {
            props: ['modelValue', 'placeholder'],
            template:
              '<textarea class="phrases-stub" :placeholder="placeholder" @input="$emit(\'update:modelValue\', $event.target.value)" />',
          },
        },
      },
    })

    await wrapper.get('.phrases-stub').setValue('memo\nsave memo')
    expect(context.draft.value.plugins.SamplePlugin?.voice).toEqual({
      write: { isEnabled: true, phrases: ['memo', 'save memo'] },
    })
    const voiceSwitch = wrapper
      .findAll('.switch-stub')
      .find((item) => item.attributes('data-label') === 'voiceCommands.enabled')
    await voiceSwitch!.trigger('click')
    expect(context.draft.value.plugins.SamplePlugin?.voice).toEqual({
      write: { isEnabled: false, phrases: ['memo', 'save memo'] },
    })
    expect(wrapper.find('.phrases-stub').exists()).toBe(false)
  })
})
