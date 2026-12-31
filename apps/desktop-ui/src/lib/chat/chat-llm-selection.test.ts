import { DEFAULT_LLM_CONFIG, type LlmConfig } from '@tyco/shared'
import { describe, expect, it } from 'vitest'

import {
  chatModelOptions,
  chatRequestBudgetCharacters,
  contextBudgetCharacters,
  pickChatModel,
  pickScopedChatModel,
} from './chat-llm-selection'

function config(): LlmConfig {
  const base = structuredClone(DEFAULT_LLM_CONFIG)
  return {
    ...base,
    models: [
      ...base.models,
      {
        id: 'billing-gemini',
        providerId: 'billing',
        providerModelId: 'google/gemini-2.5-flash',
        name: 'Gemini 2.5 Flash',
        contextWindowTokens: 128_000,
        canUseImages: true,
        canUseTools: true,
      },
      {
        id: 'billing-deepseek',
        providerId: 'billing',
        providerModelId: 'deepseek/deepseek-chat',
        name: 'DeepSeek Chat',
        contextWindowTokens: 128_000,
        canUseImages: false,
        canUseTools: true,
      },
    ],
  }
}

describe('chat-llm-selection', () => {
  it('offers billing models only with a key, and keyless ollama ones', () => {
    const withoutKey = chatModelOptions(config(), () => false)
    expect(withoutKey.map((option) => option.id)).toEqual(['ollama-qwen'])

    const withKey = chatModelOptions(config(), (id) => id === 'billing')
    expect(withKey.map((option) => option.id)).toEqual([
      'ollama-qwen',
      'billing-gemini',
      'billing-deepseek',
    ])
    expect(withKey[1]).toMatchObject({
      name: 'Gemini 2.5 Flash',
      providerLabel: 'Billing',
    })
  })

  it('leaves out unfinished models', () => {
    const llm = config()
    llm.models.push({
      id: 'blank',
      providerId: 'billing',
      providerModelId: ' ',
      canUseImages: false,
      canUseTools: false,
    })

    const options = chatModelOptions(llm, () => true)

    expect(options.map((option) => option.id)).not.toContain('blank')
  })

  it('picks the last used model while it is available', () => {
    const options = chatModelOptions(config(), () => true)

    expect(pickChatModel(options, 'billing-deepseek')?.id).toBe(
      'billing-deepseek'
    )
    expect(pickChatModel(options, 'gone')?.id).toBe('ollama-qwen')
    expect(pickChatModel([], 'gone')).toBeNull()
  })

  it('picks scoped model for Ask AI and clamps maxOutputTokens for profiles', () => {
    const llm = config()
    llm.models[0].maxOutputTokens = 2000
    const options = chatModelOptions(llm, () => true)

    expect(
      pickScopedChatModel(options, {
        profileId: null,
        chatModelId: 'billing-deepseek',
      })?.id
    ).toBe('billing-deepseek')

    const capped = pickScopedChatModel(options, {
      profileId: 'writer',
      profileModelId: 'ollama-qwen',
      profileMaxOutputTokens: 500,
    })
    expect(capped?.id).toBe('ollama-qwen')
    expect(capped?.maxOutputTokens).toBe(500)

    const uncapped = pickScopedChatModel(options, {
      profileId: 'writer',
      profileModelId: 'ollama-qwen',
      profileMaxOutputTokens: 4000,
    })
    expect(uncapped?.maxOutputTokens).toBe(2000)
  })

  it('keeps a floor for the context budget', () => {
    expect(contextBudgetCharacters(128_000)).toBe(288_000)
    expect(contextBudgetCharacters(100)).toBe(225)
  })

  it('propagates isDeprecated, keeps selected deprecated model, and falls back to active', () => {
    const llm = config()
    llm.models = [
      {
        id: 'billing-old',
        providerId: 'billing',
        providerModelId: 'openai/old',
        name: 'Old Model',
        canUseImages: false,
        canUseTools: true,
        isDeprecated: true,
      },
      {
        id: 'billing-new',
        providerId: 'billing',
        providerModelId: 'openai/new',
        name: 'New Model',
        canUseImages: false,
        canUseTools: true,
      },
    ]

    const options = chatModelOptions(llm, () => true)
    expect(options[0].isDeprecated).toBe(true)
    expect('isDeprecated' in options[1]).toBe(false)
    expect(pickChatModel(options, 'billing-old')?.id).toBe('billing-old')
    expect(pickChatModel(options, undefined)?.id).toBe('billing-new')
    expect(pickChatModel(options, 'gone')?.id).toBe('billing-new')
  })
})

describe('vision model options', () => {
  it('honors canUseImages flags from billing and ollama models', () => {
    const llm = config()
    let options = chatModelOptions(llm, () => true)
    expect(
      options.filter((model) => model.canUseImages).map((model) => model.id)
    ).toEqual(['billing-gemini'])
    llm.models[0].canUseImages = true
    llm.models[1].canUseImages = false
    options = chatModelOptions(llm, () => true)
    expect(
      options.find((model) => model.id === 'ollama-qwen')?.canUseImages
    ).toBe(true)
    expect(
      options.find((model) => model.id === 'billing-gemini')?.canUseImages
    ).toBe(false)
  })
})

it('reserves configured output and system text before admitting input', () => {
  expect(contextBudgetCharacters(4096, 3000, 600)).toBe(2688)
  expect(contextBudgetCharacters(4096, 4096, 600)).toBe(0)
  expect(contextBudgetCharacters(4096, 1024, 10000)).toBe(0)
})

it('exposes the same output reservation used by LLM requests', () => {
  const llm = config()
  llm.models[0].maxOutputTokens = 3000
  const options = chatModelOptions(llm, () => true)
  expect(options[0].maxOutputTokens).toBe(3000)
})

it('subtracts assembled instructions and rules from the chat input budget', () => {
  const model = {
    id: 'model',
    name: 'Model',
    providerLabel: 'Provider',
    canUseImages: false,
    canUseTools: false,
    contextWindowTokens: 4096,
    maxOutputTokens: 3000,
  }
  expect(
    chatRequestBudgetCharacters(model, {
      instructions: ' Instructions ',
      rules: ' Rules ',
      rulePrefix: 'Policy',
    })
  ).toBe(3288 - 'Instructions\n\nPolicy:\n\nRules'.length)
})
