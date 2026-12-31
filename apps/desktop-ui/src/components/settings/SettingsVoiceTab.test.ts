import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { DEFAULT_USER_CONFIG, type UserConfig } from '@tyco/shared'

import type * as InputDevices from '../../lib/stt/input-devices'
import { useSecretsStore } from '../../stores/secrets'
import { createTestSettingsContext } from '../../test/settings-context'
import SettingsVoiceTab from './SettingsVoiceTab.vue'

const micMocks = vi.hoisted(() => ({
  listInputDevices: vi.fn().mockResolvedValue([
    { id: 'Built-in Mic', label: 'Built-in Mic', isDefault: true },
    { id: 'USB Mic', label: 'USB Mic', isDefault: false },
  ]),
  startTest: vi.fn().mockResolvedValue(undefined),
  stopTest: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

vi.mock('../../lib/stt/input-devices', async (importOriginal) => {
  const actual = await importOriginal<typeof InputDevices>()
  return {
    ...actual,
    listInputDevices: micMocks.listInputDevices,
    createMicrophoneTester: () => ({
      start: micMocks.startTest,
      stop: micMocks.stopTest,
    }),
  }
})

const BILLING_MODELS = [
  { id: 'deepgram/nova-3', protocol: 'deepgram' as const, name: 'Nova 3' },
  {
    id: 'deepgram/nova-2-phonecall',
    protocol: 'deepgram' as const,
    name: 'Nova 2 Phonecall',
  },
  {
    id: 'google/gemini-3.5-transcribe-live',
    protocol: 'google' as const,
    name: 'Gemini Live',
  },
]

describe('SettingsVoiceTab.vue', () => {
  let pinia: ReturnType<typeof createPinia>

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    vi.clearAllMocks()
  })

  function createConfig(overrides: Partial<UserConfig> = {}): UserConfig {
    return reactive({
      ...structuredClone(DEFAULT_USER_CONFIG),
      stt: {
        ...structuredClone(DEFAULT_USER_CONFIG.stt),
        provider: 'sherpaOnnx',
        correctionMode: 'off',
        isStylingBarEnabled: false,
        isStylingBarDirectInsertEnabled: false,
        providers: {
          billing: {
            modelId: 'deepgram/nova-3',
            language: 'auto',
            models: BILLING_MODELS,
          },
          sherpaOnnx: { baseUrl: 'ws://localhost:6006' },
        },
      },
      ...overrides,
    }) as UserConfig
  }

  const mountTab = (userConfig: UserConfig) => {
    return mount(SettingsVoiceTab, {
      global: {
        provide: createTestSettingsContext(userConfig).provide,
        stubs: {
          SettingsSection: {
            props: ['title', 'info'],
            template:
              '<section class="section-stub" :data-title="title" :data-info="info"><slot /></section>',
          },
          FieldRow: {
            props: ['label', 'hint', 'info', 'error'],
            template:
              '<div class="field-row-stub" :data-label="label" :data-hint="hint" :data-error="error"><slot /></div>',
          },
          FieldSelect: {
            props: ['modelValue', 'options', 'disabled'],
            template:
              '<select class="field-select-stub" :value="modelValue" :disabled="disabled" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="option in options" :key="option.id" :value="option.id">{{ option.name }}</option></select>',
          },
          FieldInput: {
            props: ['modelValue'],
            template:
              '<input class="field-input-stub" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
          },
          FieldSwitch: {
            props: ['modelValue'],
            template:
              '<input type="checkbox" class="field-switch-stub" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" />',
          },
          FieldPromptTextArea: {
            props: ['modelValue'],
            template:
              '<textarea class="field-textarea-stub" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
          },
          SettingsTaskModel: {
            props: ['task'],
            template: '<div class="task-model-stub" :data-task="task" />',
          },
          Button: {
            props: ['icon', 'variant', 'size', 'disabled', 'loading'],
            emits: ['click'],
            template:
              '<button class="btn-stub" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
          },
        },
      },
    })
  }

  it('renders sherpa-onnx fields and hides Billing model fields', () => {
    const config = createConfig()
    const wrapper = mountTab(config)

    const sections = wrapper.findAll('.section-stub')
    expect(sections).toHaveLength(2)
    expect(sections[0].attributes('data-title')).toBe('settings.sttTab')
    expect(sections[0].attributes('data-info')).toBe('settings.sttTabInfo')
    expect(sections[1].attributes('data-title')).toBe(
      'settings.sttDictationSection'
    )

    const labels = wrapper
      .findAll('.field-row-stub')
      .map((f) => f.attributes('data-label'))
    expect(labels).toContain('settings.sttProvider')
    expect(labels).toContain('settings.sttServerUrl')
    expect(labels).toContain('settings.microphoneLabel')
    expect(labels).not.toContain('settings.apiKey')
    expect(labels).not.toContain('settings.model')
  })

  it('renders Billing model picker and language field for Deepgram models', async () => {
    const secretsStore = useSecretsStore()
    secretsStore.secrets = {
      'llm.billing': { origins: ['http://localhost:3011'], available: true },
    }
    const config = createConfig()
    config.stt.provider = 'billing'
    const wrapper = mountTab(config)

    const labels = wrapper
      .findAll('.field-row-stub')
      .map((f) => f.attributes('data-label'))
    expect(labels).not.toContain('settings.apiKey')
    expect(labels).toContain('settings.model')
    expect(labels).toContain('settings.sttLanguage')
    expect(labels).not.toContain('settings.sttServerUrl')
  })

  it('shows sign-in and account actions when Billing auth is missing', () => {
    const config = createConfig()
    config.stt.provider = 'billing'
    const wrapper = mountTab(config)

    const labels = wrapper
      .findAll('.field-row-stub')
      .map((f) => f.attributes('data-label'))
    expect(labels).toContain('settings.billingAccount')
    expect(wrapper.text()).toContain('settings.billingSignIn')
    expect(wrapper.text()).toContain('settings.accountTab')
  })

  it('hides language field for Gemini Live models and updates model hint', async () => {
    const secretsStore = useSecretsStore()
    secretsStore.secrets = {
      'llm.billing': { origins: ['http://localhost:3011'], available: true },
    }
    const config = createConfig()
    config.stt.provider = 'billing'
    const wrapper = mountTab(config)
    const modelRow = wrapper.get('[data-label="settings.model"]')
    expect(modelRow.attributes('data-hint')).toBe('settings.sttLanguageHint')

    config.stt.providers.billing.modelId = 'deepgram/nova-2-phonecall'
    await wrapper.vm.$nextTick()
    expect(modelRow.attributes('data-hint')).toBe(
      'settings.sttLanguageExplicitHint'
    )

    config.stt.providers.billing.modelId = 'google/gemini-3.5-transcribe-live'
    await wrapper.vm.$nextTick()
    expect(modelRow.attributes('data-hint')).toBe('settings.sttGeminiLiveHint')
    const labels = wrapper
      .findAll('.field-row-stub')
      .map((f) => f.attributes('data-label'))
    expect(labels).not.toContain('settings.sttLanguage')

    const provider = wrapper.get('[data-label="settings.sttProvider"]')
    await provider.get('input[value="sherpaOnnx"]').setValue(true)
    const serverRow = wrapper.get('[data-label="settings.sttServerUrl"]')
    expect(serverRow.attributes('data-hint')).toBe('settings.sttServerUrlHint')
  })

  it('switches voice correction mode to reveal the model and rules fields for any provider', async () => {
    const config = createConfig()
    const wrapper = mountTab(config)

    expect(wrapper.find('.field-textarea-stub').exists()).toBe(false)

    const selects = wrapper.findAll('.field-select-stub')
    const correctionSelect = selects.at(-1)!
    await correctionSelect.setValue('live')

    expect(wrapper.find('.field-textarea-stub').exists()).toBe(true)
    expect(config.stt.correctionMode).toBe('live')

    config.stt.provider = 'billing'
    await wrapper.vm.$nextTick()
    const labels = wrapper
      .findAll('.field-row-stub')
      .map((field) => field.attributes('data-label'))
    expect(labels).toContain('settings.voiceTextCorrection')
    expect(labels).toContain('settings.sttLlmRules')
  })

  it('toggles the styling bar setting and shows direct insert toggle', async () => {
    const config = createConfig()
    const wrapper = mountTab(config)

    const switches = wrapper.findAll('.field-switch-stub')
    const stylingSwitch = switches.at(0)
    expect(stylingSwitch).toBeDefined()
    expect(wrapper.findAll('.field-switch-stub')).toHaveLength(1)

    await stylingSwitch!.setValue(true)
    expect(config.stt.isStylingBarEnabled).toBe(true)

    const updatedSwitches = wrapper.findAll('.field-switch-stub')
    expect(updatedSwitches).toHaveLength(2)
    const directInsertSwitch = updatedSwitches.at(1)
    expect(directInsertSwitch).toBeDefined()

    await directInsertSwitch!.setValue(true)
    expect(config.stt.isStylingBarDirectInsertEnabled).toBe(true)
  })

  it('selects a microphone and toggles the microphone level test meter', async () => {
    const config = createConfig()
    const wrapper = mountTab(config)
    await flushPromises()

    const micRow = wrapper
      .findAll('.field-row-stub')
      .find(
        (row) => row.attributes('data-label') === 'settings.microphoneLabel'
      )
    expect(micRow).toBeDefined()
    const micSelect = micRow!.find('.field-select-stub')
    await micSelect.setValue('USB Mic')
    expect(config.stt.microphoneId).toBe('USB Mic')

    const testButton = micRow!.find('.btn-stub')
    expect(wrapper.find('[role="meter"]').exists()).toBe(false)
    await testButton.trigger('click')
    await flushPromises()

    expect(micMocks.startTest).toHaveBeenCalledWith('USB Mic')
    expect(wrapper.find('[role="meter"]').exists()).toBe(true)

    await testButton.trigger('click')
    await flushPromises()
    expect(micMocks.stopTest).toHaveBeenCalled()
    expect(wrapper.find('[role="meter"]').exists()).toBe(false)

    await micSelect.setValue('')
    expect(config.stt.microphoneId).toBeUndefined()
  })

  it('shows an error when refreshing Billing STT models with an empty base URL', async () => {
    const secretsStore = useSecretsStore()
    vi.spyOn(secretsStore, 'refreshSecrets').mockResolvedValue(undefined)
    secretsStore.secrets = {
      'llm.billing': { origins: ['http://localhost:3011'], available: true },
    }
    const config = createConfig()
    config.stt.provider = 'billing'
    const billing = config.llm.providers.find((item) => item.id === 'billing')!
    billing.baseUrl = ''
    const wrapper = mountTab(config)
    await flushPromises()

    const modelRow = wrapper.get('[data-label="settings.model"]')
    expect(modelRow.attributes('data-error')).toContain(
      'settings.invalidBaseUrl'
    )
  })

  it('hides unselected deprecated Billing STT models and labels the selected one', async () => {
    const config = createConfig()
    config.stt.provider = 'billing'
    config.stt.providers.billing.modelId = 'deepgram/nova-2-old'
    config.stt.providers.billing.models = [
      { id: 'deepgram/nova-3', protocol: 'deepgram', name: 'Nova 3' },
      {
        id: 'deepgram/nova-2-old',
        protocol: 'deepgram',
        name: 'Nova 2 Old',
        isDeprecated: true,
      },
      {
        id: 'deepgram/nova-1-unused',
        protocol: 'deepgram',
        name: 'Nova 1 Unused',
        isDeprecated: true,
      },
    ]
    const wrapper = mountTab(config)
    await flushPromises()

    const modelRow = wrapper.get('[data-label="settings.model"]')
    const options = modelRow
      .findAll('option')
      .map((option) => ({
        id: option.attributes('value'),
        text: option.text(),
      }))
    expect(options).toEqual([
      { id: 'deepgram/nova-3', text: 'Nova 3' },
      {
        id: 'deepgram/nova-2-old',
        text: 'Nova 2 Old · settings.modelDeprecated',
      },
    ])
  })
})
