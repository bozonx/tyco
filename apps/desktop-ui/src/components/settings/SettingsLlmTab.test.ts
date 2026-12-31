import { DEFAULT_LLM_CONFIG, type UserConfig } from '@tyco/shared'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import ConfirmModal from '../common/ConfirmModal.vue'
import FieldRow from '../common/FieldRow.vue'
import FieldSelect from '../common/FieldSelect.vue'
import InfoTooltip from '../common/InfoTooltip.vue'
import { createTestSettingsContext } from '../../test/settings-context'
import SettingsLlmTab from './SettingsLlmTab.vue'

vi.mock('../../composables/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))
const mocks = vi.hoisted(() => ({
  setSecret: vi.fn().mockResolvedValue(undefined),
  removeSecret: vi.fn().mockResolvedValue(undefined),
  refreshSecrets: vi.fn().mockResolvedValue(undefined),
  toastKey: vi.fn(),
  toastText: vi.fn(),
  billingRefreshStatus: vi
    .fn()
    .mockResolvedValue({
      state: 'signedOut',
      account: null,
      isConfigured: true,
    }),
  billingSignIn: vi
    .fn()
    .mockResolvedValue({
      state: 'signedIn',
      account: {
        accountId: 'acc-1',
        email: 'alice@example.com',
        displayName: 'Alice',
        status: 'active',
        products: [
          {
            productId: 'p-1',
            productCode: 'tyco',
            productName: 'TyCo',
            balanceMilli: 12_500,
            heldMilli: 0,
            debtMilli: 0,
            planQuotaMilli: 12_500,
            planRemainingMilli: 12_500,
            extraRemainingMilli: 0,
            extraGrantedMilli: 0,
            activePlanName: null,
          },
        ],
      },
      isConfigured: true,
    }),
  billingCancelSignIn: vi.fn().mockResolvedValue(undefined),
  billingSignOut: vi
    .fn()
    .mockResolvedValue({
      state: 'signedOut',
      account: null,
      isConfigured: true,
    }),
  billingRefreshAccount: vi.fn().mockResolvedValue(null),
  billingAuthState: {
    status: {
      state: 'signedOut' as
        'signedOut' | 'signingIn' | 'signedIn' | 'vaultUnavailable',
      account: null as null | {
        accountId: string
        email: string | null
        displayName: string | null
        status: string
        products: Array<{
          productId: string
          productCode: string
          productName: string
          balanceMilli: number
          heldMilli: number
          debtMilli: number
          planQuotaMilli: number
          planRemainingMilli: number
          extraRemainingMilli: number
          extraGrantedMilli: number
          activePlanName: string | null
        }>
      },
      isConfigured: true,
    },
    isBusy: false,
    error: null as string | null,
    isSignedIn: false,
  },
}))
vi.mock('../../stores/secrets', () => ({
  useSecretsStore: () => ({ ...mocks, secrets: {}, vaultState: 'available' }),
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
    refreshStatus: mocks.billingRefreshStatus,
    signIn: mocks.billingSignIn,
    cancelSignIn: mocks.billingCancelSignIn,
    signOut: mocks.billingSignOut,
    refreshAccount: mocks.billingRefreshAccount,
  }),
}))
vi.mock('../../composables/use-toast', () => ({
  default: () => ({ toastKey: mocks.toastKey, toastText: mocks.toastText }),
}))

function createLlmWithBillingModel() {
  const llm = structuredClone(DEFAULT_LLM_CONFIG)
  llm.models.push(
    {
      id: 'billing-gemini-flash',
      providerId: 'billing',
      providerModelId: 'google/gemini-2.5-flash',
      name: 'Gemini 2.5 Flash',
      contextWindowTokens: 128_000,
      canUseImages: true,
      canUseTools: true,
    },
    {
      id: 'billing-deepseek-chat',
      providerId: 'billing',
      providerModelId: 'deepseek/deepseek-chat',
      name: 'DeepSeek Chat',
      contextWindowTokens: 128_000,
      canUseImages: false,
      canUseTools: true,
    }
  )
  return llm
}

function setup(isInDevelopment = true) {
  const context = createTestSettingsContext({
    llm: createLlmWithBillingModel(),
    isInDevelopment,
  })
  const llm = context.draft.value.llm
  const wrapper = mount(SettingsLlmTab, {
    global: { provide: context.provide, stubs: { BaseDialog: true } },
  })
  const billingCard = () =>
    wrapper
      .findAll('.connection-card')
      .find((card) => !card.text().includes('Ollama'))!
  const localCard = () =>
    wrapper
      .findAll('.connection-card')
      .find((card) => card.text().includes('Ollama'))!
  return { context, llm, wrapper, billingCard, localCard }
}

describe('LLM settings cards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.billingAuthState.status = {
      state: 'signedOut',
      account: null,
      isConfigured: true,
    }
    mocks.billingAuthState.isBusy = false
    mocks.billingAuthState.error = null
  })

  it('hides automation controls outside development mode', () => {
    const { wrapper } = setup(false)
    expect(wrapper.text()).not.toContain('settings.maxToolSteps')
    expect(wrapper.text()).not.toContain('settings.sectionWebSearch')
  })

  it('sets the tool step limit of every answer and clears it back to the default', async () => {
    const { llm, wrapper } = setup()
    const field = wrapper
      .findAllComponents(FieldRow)
      .find((row) => row.props('label') === 'settings.maxToolSteps')!
    const input = field.get('input')
    expect(input.attributes('placeholder')).toBe('8')

    await input.setValue('12')
    expect(llm.maxToolSteps).toBe(12)
    await input.setValue('51')
    expect(llm.maxToolSteps).toBe(12)
    expect(field.props('error')).toBe('settings.maxToolStepsInvalid')
    await input.setValue('')
    expect(llm.maxToolSteps).toBeUndefined()
    expect(field.props('error')).toBeUndefined()
  })

  it('shows a sign-in prompt when signed out and a collapsed account card with models when signed in', async () => {
    const { wrapper, billingCard } = setup()
    expect(billingCard()).toBeUndefined()
    const signInCard = wrapper.get('.billing-sign-in-card')
    expect(signInCard.text()).toContain('settings.llmBuiltinSignInPrompt')
    expect(
      signInCard
        .findAll('button')
        .some((button) => button.text().includes('settings.manageAccount'))
    ).toBe(true)

    mocks.billingAuthState.status = {
      state: 'signedIn',
      account: {
        accountId: 'acc-1',
        email: 'alice@example.com',
        displayName: 'Alice',
        status: 'active',
        products: [
          {
            productId: 'p-1',
            productCode: 'tyco',
            productName: 'TyCo',
            balanceMilli: 12_500,
            heldMilli: 0,
            debtMilli: 0,
            planQuotaMilli: 12_500,
            planRemainingMilli: 12_500,
            extraRemainingMilli: 0,
            extraGrantedMilli: 0,
            activePlanName: null,
          },
        ],
      },
      isConfigured: true,
    }
    const signedIn = setup()
    expect(signedIn.wrapper.find('.billing-sign-in-card').exists()).toBe(false)
    const signedInCard = signedIn.billingCard()
    expect(signedInCard.get('.disclosure-header').text()).toContain(
      'Alice · alice@example.com'
    )
    expect(signedInCard.get('.disclosure-header').text()).toContain(
      'settings.modelsCount'
    )
    expect(signedInCard.find('.disclosure-panel-body').exists()).toBe(false)

    await signedInCard.get('.disclosure-header').trigger('click')
    expect(signedInCard.findAll('.billing-model-row')).toHaveLength(2)
    expect(signedInCard.findAll('.model-row')).toHaveLength(0)
    expect(signedInCard.find('.secret-key-field').exists()).toBe(false)
    expect(signedInCard.find('.connection-actions').exists()).toBe(false)
    expect(signedInCard.find('input[type="checkbox"]').exists()).toBe(false)
    expect(signedInCard.text()).not.toContain('settings.baseUrl')
    expect(signedInCard.text()).not.toContain('settings.billingAccount')
    expect(signedInCard.text()).not.toContain('settings.billingSignOut')
  })

  it('edits ollama baseUrl draft and updates the card summary', async () => {
    const { llm, localCard } = setup()
    const card = localCard()
    await card.get('.disclosure-header').trigger('click')
    await card
      .get('input[placeholder="http://localhost:11434/v1"]')
      .setValue('http://models.lan/v1')
    expect(
      llm.providers.find((provider) => provider.id === 'ollama')
    ).toMatchObject({ baseUrl: 'http://models.lan/v1' })
    expect(card.get('.disclosure-description').text()).toContain(
      'http://models.lan/v1'
    )
  })

  it('updates ollama model fields through the model editor and preserves invalid numeric drafts', async () => {
    const { llm, localCard, wrapper } = setup()
    const model = llm.models.find((item) => item.providerId === 'ollama')!
    model.name = ''
    const card = localCard()
    await card.get('.disclosure-header').trigger('click')
    const row = card.get('.model-row')
    await row.get('input').setValue('custom-model')
    expect(model.providerModelId).toBe('custom-model')
    expect(row.get('.model-row-header').text()).toBe('custom-model')
    await row.get('.advanced-toggle button').trigger('click')
    const name = row.get('input[placeholder="custom-model"]')
    await name.setValue('Local chat model')
    expect(model.name).toBe('Local chat model')
    expect(row.get('.model-row-header').text()).toBe('Local chat model')
    await row.get('input[type="checkbox"]').setValue(true)
    expect(model.canUseImages).toBe(true)
    const toolUseRow = wrapper
      .findAllComponents(FieldRow)
      .find((field) => field.props('label') === 'settings.toolUse')!
    expect(toolUseRow.props('info')).toBe('settings.toolUseHint')
    expect(toolUseRow.props('hint')).toBeUndefined()
    const temperature = row.get('input[type="number"]')
    const previousTemperature = model.temperature
    await temperature.setValue('3')
    expect(temperature.attributes('aria-invalid')).toBe('true')
    expect(model.temperature).toBe(previousTemperature)
    await temperature.setValue('0.7')
    expect(model.temperature).toBe(0.7)
    expect(temperature.attributes('aria-invalid')).toBeUndefined()
    await temperature.setValue('')
    expect(model.temperature).toBeUndefined()
    wrapper.unmount()
  })

  it('adds an ollama model through the card', async () => {
    const { llm, localCard } = setup()
    const card = localCard()
    await card.get('.disclosure-header').trigger('click')
    const headerTooltip = card.get('.models-header').findComponent(InfoTooltip)
    expect(headerTooltip.props('text')).toBe('settings.connectionModelsHint')
    const count = llm.models.length
    const addButton = card
      .findAll('.models-header button')
      .find((button) => button.text().includes('settings.addModel'))!
    await addButton.trigger('click')
    expect(llm.models).toHaveLength(count)
    expect(card.findAll('.model-row')).toHaveLength(2)
    const draftRow = card.findAll('.model-row')[0]
    expect(draftRow.get('.model-row-header').text()).toBe('')
    await draftRow.get('input').setValue('q')
    expect(llm.models).toHaveLength(count + 1)
    expect(llm.models[0]).toMatchObject({
      providerId: 'ollama',
      providerModelId: 'q',
    })
  })

  it('discards an unsaved model without a confirmation', async () => {
    const { llm, localCard } = setup()
    const card = localCard()
    await card.get('.disclosure-header').trigger('click')
    const count = llm.models.length
    await card
      .findAll('.models-header button')
      .find((button) => button.text().includes('settings.addModel'))!
      .trigger('click')
    const draftRow = card.findAll('.model-row')[0]
    await draftRow.get('input').setValue(' ')
    expect(llm.models).toHaveLength(count)
    await draftRow
      .get('button[aria-label="settings.removeModel"]')
      .trigger('click')
    expect(card.getComponent(ConfirmModal).props('open')).toBe(false)
    expect(card.findAll('.model-row')).toHaveLength(1)
    expect(llm.models).toHaveLength(count)
  })

  it('confirms model removal before deleting it from the card', async () => {
    const { llm, localCard } = setup()
    const card = localCard()
    await card.get('.disclosure-header').trigger('click')
    const initialModelsCount = card.findAll('.model-row').length
    expect(initialModelsCount).toBeGreaterThan(0)

    const modelRow = card.get('.model-row')
    const trashButton = modelRow.get(
      'button[aria-label="settings.removeModel"]'
    )
    expect(trashButton.classes()).toContain('btn-ghost')
    expect(trashButton.classes()).not.toContain('btn-danger-ghost')

    await trashButton.trigger('click')

    const modelConfirm = card.getComponent(ConfirmModal)
    expect(modelConfirm.props('open')).toBe(true)
    expect(modelConfirm.props('title')).toBe('settings.removeModel')
    expect(modelConfirm.props('message')).toBe('settings.removeModelConfirm')

    modelConfirm.vm.$emit('cancel')
    await flushPromises()
    expect(card.findAll('.model-row')).toHaveLength(initialModelsCount)

    await trashButton.trigger('click')
    expect(modelConfirm.props('open')).toBe(true)

    modelConfirm.vm.$emit('confirm')
    await flushPromises()
    expect(card.findAll('.model-row')).toHaveLength(initialModelsCount - 1)
    expect(llm.models.some((model) => model.id === 'ollama-qwen')).toBe(false)
  })
})

describe('feature models', () => {
  it('sets one model for all features', async () => {
    const { llm, wrapper } = setup()
    const allSelect = wrapper.findAllComponents(FieldSelect).at(-2)!
    expect(allSelect.props('modelValue')).toBe('ollama-qwen')

    allSelect.vm.$emit('update:modelValue', 'billing-gemini-flash')
    await flushPromises()
    expect(llm.tasks.translation.modelId).toBe('billing-gemini-flash')
    expect(llm.tasks.correction.modelId).toBe('billing-gemini-flash')
    expect(llm.tasks.aiTask.modelId).toBe('billing-gemini-flash')
    expect(llm.commonModelId).toBe('billing-gemini-flash')
  })

  it('switches between all and per-feature mode while preserving choices', async () => {
    const { llm, wrapper } = setup()
    const modeControl = wrapper.findComponent({ name: 'SegmentedControl' })
    expect(modeControl.props()['modelValue']).toBe('all')

    modeControl.vm.$emit('update:modelValue', 'perTask')
    await flushPromises()

    const translation = wrapper
      .findAllComponents(FieldRow)
      .find((row) => row.props('label') === 'action.translationMenu')!
      .findComponent(FieldSelect)
    const options = translation.props('options') as { id: string }[]
    expect(options[0]).toEqual({ id: '', name: 'settings.taskModelNone' })
    expect(options.map((option) => option.id)).toContain('billing-gemini-flash')
    expect(translation.props('modelValue')).toBe('ollama-qwen')

    translation.vm.$emit('update:modelValue', 'billing-gemini-flash')
    await flushPromises()
    expect(llm.tasks.translation.modelId).toBe('billing-gemini-flash')
    expect(llm.tasks.correction.modelId).toBe('ollama-qwen')
    expect(llm.customTaskModels?.translation).toBe('billing-gemini-flash')

    modeControl.vm.$emit('update:modelValue', 'all')
    await flushPromises()
    expect(llm.tasks.translation.modelId).toBe('ollama-qwen')
    expect(llm.tasks.correction.modelId).toBe('ollama-qwen')
    expect(llm.commonModelId).toBe('ollama-qwen')

    const allSelect = wrapper.findAllComponents(FieldSelect).at(-2)!
    allSelect.vm.$emit('update:modelValue', 'billing-deepseek-chat')
    await flushPromises()
    expect(llm.tasks.translation.modelId).toBe('billing-deepseek-chat')
    expect(llm.tasks.correction.modelId).toBe('billing-deepseek-chat')
    expect(llm.commonModelId).toBe('billing-deepseek-chat')
    expect(llm.customTaskModels?.translation).toBe('billing-gemini-flash')

    modeControl.vm.$emit('update:modelValue', 'perTask')
    await flushPromises()
    expect(llm.tasks.translation.modelId).toBe('billing-gemini-flash')
    expect(llm.tasks.correction.modelId).toBe('ollama-qwen')
  })
})

describe('SettingsLlmTab.vue', () => {
  const baseLlmConfig = {
    providers: [],
    models: [],
    tasks: {
      chat: { rule: '' },
      correction: { modelId: '', rule: '' },
      translation: { modelId: '', rule: '', qualityGateRule: '' },
      voiceCorrection: { rule: '' },
      aiTask: { modelId: '' },
      rewrite: { modelId: '' },
    },
    imageQuality: 'balanced',
  }

  it('leaves prompts and chat settings to their feature pages', async () => {
    const llm = {
      ...baseLlmConfig,
      tasks: {
        ...baseLlmConfig.tasks,
        chat: { rule: 'Chat rule text' },
        correction: { modelId: '', rule: 'Correction rule text' },
      },
    }

    const wrapper = mount(SettingsLlmTab, {
      global: {
        provide: createTestSettingsContext({
          isInDevelopment: true,
          llm: llm as unknown as UserConfig['llm'],
        }).provide,
        stubs: {
          SettingsSection: {
            props: ['title'],
            template:
              '<section class="section-stub" :data-title="title"><slot /></section>',
          },
          FieldRow: {
            props: ['label', 'hint', 'info', 'vertical'],
            template: `
              <div class="field-row-stub" :data-label="label" :data-info="info" :data-hint="hint">
                <slot />
              </div>
            `,
          },
          FieldTextArea: {
            props: ['modelValue'],
            template: '<textarea class="textarea-stub" :value="modelValue" />',
          },
          FieldInput: true,
          FieldSelect: true,
          SegmentedControl: {
            name: 'SegmentedControl',
            props: ['modelValue'],
            template:
              '<div class="segmented-control-stub" :data-value="modelValue" />',
          },
          Button: true,
          Icon: true,
        },
      },
    })

    expect(wrapper.find('[data-title="settings.chat"]').exists()).toBe(false)
    expect(wrapper.findAll('.textarea-stub')).toHaveLength(0)
    const chatLimits = wrapper.get(
      '[data-title="settings.sectionLlmChatLimits"]'
    )
    expect(
      chatLimits
        .findAll('.field-row-stub')
        .map((row) => row.attributes('data-label'))
    ).toEqual(['settings.chatImageQuality', 'settings.maxToolSteps'])
    expect(
      wrapper
        .findAll('.field-row-stub')
        .map((row) => row.attributes('data-label'))
    ).toEqual([
      'settings.taskModel',
      'settings.chatImageQuality',
      'settings.maxToolSteps',
      'settings.webJinaApiKey',
    ])
    expect(
      wrapper.get('[data-label="settings.taskModel"]').attributes('data-info')
    ).toBe('settings.taskInfoAiTask')

    const modeControl = wrapper.findComponent({ name: 'SegmentedControl' })
    modeControl.vm.$emit('update:modelValue', 'perTask')
    await flushPromises()

    expect(
      wrapper
        .findAll('.field-row-stub')
        .map((row) => row.attributes('data-label'))
    ).toEqual([
      'action.translationMenu',
      'settings.dialogTranslationTask',
      'settings.textCorrection',
      'settings.textRewrite',
      'commands.aiTaskModel',
      'settings.chatImageQuality',
      'settings.maxToolSteps',
      'settings.webJinaApiKey',
    ])
  })
})

describe('image quality', () => {
  it('is set once for every chat', async () => {
    const { llm, wrapper } = setup()
    const quality = wrapper.findAllComponents(FieldSelect).at(-1)!
    expect(quality.props('modelValue')).toBe('balanced')
    expect(
      (quality.props('options') as { id: string }[]).map(({ id }) => id)
    ).toEqual(['economy', 'balanced', 'original'])

    const qualityRow = wrapper
      .findAllComponents(FieldRow)
      .find((row) => row.props('label') === 'settings.chatImageQuality')
    expect(qualityRow?.props('info')).toBe('settings.chatImageQualityHint')

    quality.vm.$emit('update:modelValue', 'original')
    await flushPromises()
    expect(llm.imageQuality).toBe('original')
  })
})

describe('deprecated billing models', () => {
  it('hides unselected deprecated models and labels selected deprecated models', async () => {
    mocks.billingAuthState.status = {
      state: 'signedIn',
      account: {
        accountId: 'acc-1',
        email: 'alice@example.com',
        displayName: 'Alice',
        status: 'active',
        products: [],
      },
      isConfigured: true,
    }
    const llm = structuredClone(DEFAULT_LLM_CONFIG)
    llm.modelMode = 'all'
    llm.commonModelId = 'billing-dep-selected'
    llm.models.push(
      {
        id: 'billing-active',
        providerId: 'billing',
        providerModelId: 'openai/gpt-4.1',
        name: 'GPT-4.1',
        canUseImages: false,
        canUseTools: true,
      },
      {
        id: 'billing-dep-selected',
        providerId: 'billing',
        providerModelId: 'openai/gpt-4-turbo',
        name: 'GPT-4 Turbo',
        canUseImages: false,
        canUseTools: true,
        isDeprecated: true,
      },
      {
        id: 'billing-dep-unused',
        providerId: 'billing',
        providerModelId: 'openai/gpt-3.5-turbo',
        name: 'GPT-3.5 Turbo',
        canUseImages: false,
        canUseTools: true,
        isDeprecated: true,
      }
    )

    const context = createTestSettingsContext({ llm, isInDevelopment: true })
    const wrapper = mount(SettingsLlmTab, {
      global: { provide: context.provide, stubs: { BaseDialog: true } },
    })
    await flushPromises()

    const commonSelect = wrapper.findAllComponents(FieldSelect)[0]!
    const options = commonSelect.props('options') as Array<{
      id: string
      name: string
    }>
    expect(options.map((o) => o.id)).toEqual([
      '',
      'ollama-qwen',
      'billing-active',
      'billing-dep-selected',
    ])
    expect(
      options.find((o) => o.id === 'billing-dep-selected')?.name
    ).toContain('settings.modelDeprecated')

    // Expand the billing card to verify visible models
    await wrapper.get('.connection-card button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('GPT-4.1')
    expect(wrapper.text()).toContain('GPT-4 Turbo')
    expect(wrapper.text()).not.toContain('GPT-3.5 Turbo')
    expect(wrapper.text()).toContain('settings.modelDeprecated')
  })
})
