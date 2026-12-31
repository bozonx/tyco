import {
  DEFAULT_USER_CONFIG,
  type BillingAuthStatus,
  type UserConfig,
} from '@tyco/shared'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { createTestSettingsContext } from '../../test/settings-context'
import SettingsTranslationsTab from './SettingsTranslationsTab.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

const mocks = vi.hoisted(() => ({
  billingAuthState: {
    status: {
      state: 'signedOut',
      account: null,
      isConfigured: true,
    } as BillingAuthStatus,
    isBusy: false,
    error: null as string | null,
  },
  secrets: {} as Record<string, { origins: string[]; available: boolean }>,
  refreshStatus: vi.fn().mockResolvedValue(undefined),
  signIn: vi.fn().mockResolvedValue(null),
  translationState: {
    billingModels: [] as Array<{
      id: string
      provider: 'deepl' | 'google'
      name: string
    }>,
    hasSyncedBillingModels: false,
  },
  syncBillingModels: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../stores/translation', () => ({
  useTranslationStore: () => ({
    get billingModels() {
      return mocks.translationState.billingModels
    },
    get hasSyncedBillingModels() {
      return mocks.translationState.hasSyncedBillingModels
    },
    syncBillingModels: mocks.syncBillingModels,
  }),
}))

vi.mock('../../stores/billing-auth', () => ({
  useBillingAuthStore: () => ({
    get status() {
      return mocks.billingAuthState.status
    },
    get isBusy() {
      return mocks.billingAuthState.isBusy
    },
    get error() {
      return mocks.billingAuthState.error
    },
    get isSignedIn() {
      return mocks.billingAuthState.status.state === 'signedIn'
    },
    refreshStatus: mocks.refreshStatus,
    signIn: mocks.signIn,
  }),
}))

vi.mock('../../stores/secrets', () => ({
  useSecretsStore: () => ({
    get secrets() {
      return mocks.secrets
    },
  }),
}))

describe('SettingsTranslationsTab.vue', () => {
  beforeEach(() => {
    mocks.billingAuthState.status = {
      state: 'signedOut',
      account: null,
      isConfigured: true,
    }
    mocks.billingAuthState.isBusy = false
    mocks.billingAuthState.error = null
    mocks.secrets = {}
    mocks.refreshStatus.mockClear()
    mocks.signIn.mockClear()
    mocks.translationState.billingModels = []
    mocks.translationState.hasSyncedBillingModels = false
    mocks.syncBillingModels.mockClear()
  })

  const createConfig = (
    overrides = {}
  ): Pick<UserConfig, 'translation' | 'llm'> => ({
    llm: structuredClone(DEFAULT_USER_CONFIG.llm),
    translation: {
      viewMode: 'split',
      provider: 'deepl',
      qualityGate: 'off',
      glossary: [
        { term: 'foo', translation: 'bar' },
        { term: 'baz', translation: 'baz' },
      ],
      ...overrides,
      targetLanguages: { q: 'en', w: 'es' },
    },
  })

  it('shows billing account prompt when signed out and machine provider is selected', () => {
    const userConfig = createConfig({ provider: 'deepl' })
    const wrapper = mount(SettingsTranslationsTab, {
      global: {
        provide: createTestSettingsContext(userConfig).provide,
        stubs: {
          SettingsSection: {
            props: ['title', 'description'],
            template: '<section class="section-stub"><slot /></section>',
          },
          FieldRow: {
            props: ['label', 'info', 'hint'],
            template:
              '<div class="field-row-stub" :data-label="label" :data-info="info" :data-hint="hint"><slot /></div>',
          },
          FieldSelect: {
            props: ['modelValue', 'options'],
            template:
              '<select class="field-select-stub" :data-val="modelValue" />',
          },
          FieldTextArea: true,
        },
      },
    })

    const rows = wrapper
      .findAll('.field-row-stub')
      .map((r) => r.attributes('data-label'))
    expect(rows).toContain('settings.translationProvider')
    expect(rows).toContain('settings.translationCorrection')
    expect(rows).not.toContain('settings.deeplPlan')
    expect(rows).not.toContain('settings.apiKey')
    expect(rows).toContain('settings.billingAccount')
    expect(mocks.refreshStatus).toHaveBeenCalledOnce()

    const billingRow = wrapper.find('[data-label="settings.billingAccount"]')
    expect(billingRow.attributes('data-hint')).toBe(
      'settings.translationBillingKeyMissing'
    )
  })

  it('hides billing account prompt when signed in to billing', () => {
    mocks.billingAuthState.status = {
      state: 'signedIn',
      account: null,
      isConfigured: true,
    }
    mocks.secrets = {
      'llm.billing': { origins: ['http://localhost:3011'], available: true },
    }
    const userConfig = createConfig({ provider: 'google' })
    const wrapper = mount(SettingsTranslationsTab, {
      global: {
        provide: createTestSettingsContext(userConfig).provide,
        stubs: {
          SettingsSection: { template: '<section><slot /></section>' },
          FieldRow: {
            props: ['label'],
            template:
              '<div class="field-row-stub" :data-label="label"><slot /></div>',
          },
          FieldSelect: true,
          FieldTextArea: true,
        },
      },
    })

    const rows = wrapper
      .findAll('.field-row-stub')
      .map((r) => r.attributes('data-label'))
    expect(rows).not.toContain('settings.billingAccount')
    expect(rows).not.toContain('settings.apiKey')
  })

  it('shows the correction prompt only in the always mode', async () => {
    const userConfig = createConfig({ qualityGate: 'always' })
    userConfig.llm.tasks.translation.qualityGateRule = 'Keep it short'
    const wrapper = mount(SettingsTranslationsTab, {
      global: {
        provide: createTestSettingsContext(userConfig).provide,
        stubs: {
          SettingsSection: { template: '<section><slot /></section>' },
          FieldRow: {
            props: ['label'],
            template:
              '<div class="field-row-stub" :data-label="label"><slot /></div>',
          },
          FieldSelect: true,
          FieldTextArea: {
            props: ['modelValue'],
            emits: ['update:modelValue'],
            template:
              '<textarea class="text-area-stub" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
          },
        },
      },
    })

    const promptRow = wrapper.find(
      '[data-label="settings.translationCorrectionPrompt"]'
    )
    expect(promptRow.exists()).toBe(true)
    await promptRow.find('textarea').setValue('Be formal')
    expect(userConfig.llm.tasks.translation.qualityGateRule).toBe('Be formal')
  })

  it('keeps an empty correction prompt collapsed behind a button', async () => {
    const userConfig = createConfig({ qualityGate: 'always' })
    const wrapper = mount(SettingsTranslationsTab, {
      global: {
        provide: createTestSettingsContext(userConfig).provide,
        stubs: {
          SettingsSection: { template: '<section><slot /></section>' },
          FieldRow: {
            props: ['label'],
            template:
              '<div class="field-row-stub" :data-label="label"><slot /></div>',
          },
          FieldSelect: true,
          FieldTextArea: true,
        },
      },
    })
    const promptRow = () =>
      wrapper.find('[data-label="settings.translationCorrectionPrompt"]')

    expect(promptRow().exists()).toBe(false)
    await wrapper
      .find('[data-label="settings.translationCorrection"]')
      .findComponent({ name: 'Button' })
      .trigger('click')
    expect(promptRow().exists()).toBe(true)
    expect(
      wrapper
        .find('[data-label="settings.translationCorrection"]')
        .findComponent({ name: 'Button' })
        .exists()
    ).toBe(false)
  })

  it('links to the languages page from the page description', async () => {
    const context = createTestSettingsContext(createConfig())
    const wrapper = mount(SettingsTranslationsTab, {
      global: {
        provide: context.provide,
        stubs: {
          FieldRow: { template: '<div><slot /></div>' },
          FieldSelect: true,
          FieldTextArea: true,
        },
      },
    })

    await wrapper.find('.inline-action').trigger('click')

    expect(context.navigate).toHaveBeenCalledWith('languages')
  })

  it('shows rules only when an AI model translates and hints glossary limits', async () => {
    const context = createTestSettingsContext(createConfig())
    const wrapper = mount(SettingsTranslationsTab, {
      global: {
        provide: context.provide,
        stubs: {
          SettingsSection: {
            props: ['title', 'description', 'info'],
            template:
              '<section class="section-stub" :data-title="title" :data-info="info" :data-desc="description"><slot /></section>',
          },
          FieldRow: {
            props: ['label', 'info'],
            template:
              '<div class="field-row-stub" :data-label="label" :data-info="info"><slot /></div>',
          },
          FieldSelect: true,
          FieldTextArea: true,
        },
      },
    })

    const section = (title: string) =>
      wrapper
        .findAll('.section-stub')
        .find((s) => s.attributes('data-title') === title)
    const rulesRow = () =>
      wrapper.find('[data-label="settings.translationRules"]')

    // DeepL without correction never reads translation instructions.
    expect(rulesRow().exists()).toBe(false)
    const glossarySection = section('settings.translationGlossary')
    expect(glossarySection?.attributes('data-info')).toBe(
      'settings.translationGlossaryInfo'
    )
    expect(glossarySection?.attributes('data-desc')).toBe(
      'settings.translationGlossaryMachineHint'
    )

    // DeepL with correction still does not show translation rules (rules are for LLM translation).
    context.draft.value.translation = createConfig({
      qualityGate: 'onProblems',
    }).translation
    await nextTick()
    expect(rulesRow().exists()).toBe(false)
    expect(
      section('settings.translationGlossary')?.attributes('data-desc')
    ).toBeFalsy()

    context.draft.value.translation = createConfig({
      provider: 'llm',
    }).translation
    await nextTick()
    expect(rulesRow().exists()).toBe(true)
    expect(rulesRow().attributes('data-info')).toBe(
      'settings.translationRulesInfo'
    )
  })

  it('hides billing account and api key rows when llm provider is selected', () => {
    const userConfig = createConfig({ provider: 'llm' })
    const wrapper = mount(SettingsTranslationsTab, {
      global: {
        provide: createTestSettingsContext(userConfig).provide,
        stubs: {
          SettingsSection: {
            props: ['title', 'description', 'info'],
            template: '<section class="section-stub"><slot /></section>',
          },
          FieldRow: {
            props: ['label', 'info'],
            template:
              '<div class="field-row-stub" :data-label="label"><slot /></div>',
          },
          FieldSelect: {
            props: ['modelValue', 'options'],
            template:
              '<select class="field-select-stub" :data-val="modelValue" />',
          },
          FieldTextArea: true,
        },
      },
    })

    const rows = wrapper
      .findAll('.field-row-stub')
      .map((r) => r.attributes('data-label'))
    expect(rows).toContain('settings.translationProvider')
    expect(rows).toContain('settings.translationCorrection')
    expect(rows).not.toContain('settings.deeplPlan')
    expect(rows).not.toContain('settings.apiKey')
    expect(rows).not.toContain('settings.billingAccount')
  })

  it('updates glossary entries when glossary text changes', async () => {
    const userConfig = createConfig()
    const wrapper = mount(SettingsTranslationsTab, {
      global: {
        provide: createTestSettingsContext(userConfig).provide,
        stubs: {
          SettingsSection: { template: '<section><slot /></section>' },
          FieldRow: { template: '<div><slot /></div>' },
          FieldSelect: true,
          FieldTextArea: {
            props: ['modelValue'],
            emits: ['update:modelValue'],
            template:
              '<textarea class="text-area-stub" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
          },
        },
      },
    })

    const textarea = wrapper.findAll('.text-area-stub').at(-1)!
    await textarea.setValue('hello = privet\n!KeepThis')

    expect(userConfig.translation.glossary).toEqual([
      { term: 'hello', translation: 'privet' },
      { term: 'KeepThis', translation: 'KeepThis' },
    ])
  })

  it('shows the translation model only when an AI model translates or reviews', async () => {
    const context = createTestSettingsContext(createConfig())
    const { translation } = context.draft.value
    const wrapper = mount(SettingsTranslationsTab, {
      global: {
        provide: context.provide,
        stubs: {
          SettingsTaskModel: {
            props: ['task'],
            template: '<div class="task-model-stub" :data-task="task" />',
          },
        },
      },
    })
    expect(wrapper.find('.task-model-stub').exists()).toBe(false)

    translation.qualityGate = 'onProblems'
    await nextTick()
    expect(wrapper.get('.task-model-stub').attributes('data-task')).toBe(
      'translation'
    )

    translation.qualityGate = 'off'
    translation.provider = 'llm'
    await nextTick()
    expect(wrapper.find('.task-model-stub').exists()).toBe(true)
  })

  it('toggles whether voice command is enabled for translation', async () => {
    const context = createTestSettingsContext({
      ...createConfig(),
      isInDevelopment: true,
    })
    const wrapper = mount(SettingsTranslationsTab, {
      global: { provide: context.provide },
    })
    const voiceRow = wrapper
      .findAllComponents({ name: 'FieldRow' })
      .find((r) => r.props('label') === 'settings.translationVoiceCommand')
    expect(voiceRow).toBeDefined()

    const switchComponent = voiceRow!.findComponent({ name: 'FieldSwitch' })
    expect(switchComponent.exists()).toBe(true)
    expect(switchComponent.props('modelValue')).toBe(true)

    await switchComponent.vm.$emit('update:modelValue', false)
    expect(context.draft.value.translation.isVoiceCommandEnabled).toBe(false)
  })

  it('shows billing prompt when stored billing key is unavailable', () => {
    mocks.secrets = {
      'llm.billing': { origins: ['http://localhost:3011'], available: false },
    }
    const wrapper = mount(SettingsTranslationsTab, {
      global: {
        provide: createTestSettingsContext(createConfig({ provider: 'deepl' }))
          .provide,
        stubs: {
          SettingsSection: { template: '<section><slot /></section>' },
          FieldRow: {
            props: ['label'],
            template:
              '<div class="field-row-stub" :data-label="label"><slot /></div>',
          },
          FieldSelect: true,
          FieldTextArea: true,
        },
      },
    })

    const rows = wrapper
      .findAll('.field-row-stub')
      .map((r) => r.attributes('data-label'))
    expect(rows).toContain('settings.billingAccount')
    expect(mocks.syncBillingModels).not.toHaveBeenCalled()
  })

  it('shows warning when synced server models do not include selected machine provider', () => {
    mocks.billingAuthState.status = {
      state: 'signedIn',
      account: null,
      isConfigured: true,
    }
    mocks.secrets = {
      'llm.billing': { origins: ['http://localhost:3011'], available: true },
    }
    mocks.translationState.hasSyncedBillingModels = true
    mocks.translationState.billingModels = [
      { id: 'google_translate/nmt', provider: 'google', name: 'Google' },
    ]
    const wrapper = mount(SettingsTranslationsTab, {
      global: {
        provide: createTestSettingsContext(createConfig({ provider: 'deepl' }))
          .provide,
        stubs: {
          InlineNotice: {
            props: ['kind', 'message'],
            template:
              '<div class="notice-stub" :data-kind="kind">{{ message }}</div>',
          },
          SettingsSection: { template: '<section><slot /></section>' },
          FieldRow: { template: '<div><slot /></div>' },
          FieldSelect: true,
          FieldTextArea: true,
        },
      },
    })

    const notice = wrapper.find('.notice-stub')
    expect(notice.exists()).toBe(true)
    expect(notice.attributes('data-kind')).toBe('warning')
    expect(notice.text()).toBe(
      'settings.translationProviderUnavailableOnServer'
    )
    expect(mocks.syncBillingModels).toHaveBeenCalledOnce()
  })
})
