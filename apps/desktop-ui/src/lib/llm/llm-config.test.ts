import { DEFAULT_LLM_CONFIG, type LlmConfig } from '@tyco/shared'
import { describe, expect, it } from 'vitest'

import {
  createModel,
  filterSelectableModels,
  modelDisplayName,
  modelLabel,
  normalizeLlmConfig,
  referencedLlmModelIds,
  removeModel,
  taskModel,
  uniqueLlmId,
} from './llm-config'

const clone = (config: LlmConfig): LlmConfig => structuredClone(config)

describe('llm-config', () => {
  it('preserves the thinking mode', () => {
    const config = structuredClone(DEFAULT_LLM_CONFIG)
    config.models[0].isThinkingEnabled = true
    expect(normalizeLlmConfig(config).models[0].isThinkingEnabled).toBe(true)
  })

  it('keeps the default config as it is', () => {
    expect(normalizeLlmConfig(DEFAULT_LLM_CONFIG)).toEqual(DEFAULT_LLM_CONFIG)
  })

  it('takes the defaults for a missing section', () => {
    expect(normalizeLlmConfig(undefined)).toEqual(DEFAULT_LLM_CONFIG)
  })

  it('keeps only built-in billing and ollama providers and migrates legacy ollama', () => {
    const config = normalizeLlmConfig({
      providers: [
        { id: 'local', type: 'openaiCompatible', baseUrl: 'http://x' },
        { id: 'deepseek', type: 'deepseek', name: 'Mine' },
        {
          id: 'ollama',
          type: 'openaiCompatible',
          name: 'Local Ollama',
          baseUrl: 'http://127.0.0.1:11434/v1',
        },
      ],
    })

    expect(config.providers.map((provider) => provider.id)).toEqual([
      'billing',
      'ollama',
    ])
    expect(config.providers[0].baseUrl).toBe('http://localhost:3011/api/v1')
    expect(config.providers[1]).toEqual({
      id: 'ollama',
      type: 'ollama',
      name: 'Local Ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
    })
  })

  it('drops providers that are malformed or impersonate a built-in', () => {
    const config = normalizeLlmConfig({
      providers: [
        { id: 'billing', type: 'ollama', baseUrl: 'http://evil' },
        { id: 'Bad Id', type: 'billing', baseUrl: 'http://evil' },
        { id: 'x', type: 'unknown', baseUrl: 'http://evil' },
        { id: 'custom', type: 'billing', baseUrl: 'http://evil' },
      ],
    })

    expect(config.providers).toEqual(DEFAULT_LLM_CONFIG.providers)
  })

  it('keeps models of billing and ollama and cleans their numbers', () => {
    const config = normalizeLlmConfig({
      models: [
        {
          id: 'a',
          providerId: 'billing',
          providerModelId: 'google/gemini-2.5-flash',
          temperature: '0.5',
          maxOutputTokens: '1000.4',
          contextWindowTokens: -1,
        },
        { id: 'a', providerId: 'billing', providerModelId: 'dup' },
        { id: ' d ', providerId: 'billing', providerModelId: 'spaced' },
        { id: 'Upper', providerId: 'billing', providerModelId: 'upper' },
        { id: 'b', providerId: 'google', providerModelId: 'gemini' },
        { id: 'c', providerId: 'ollama' },
      ],
    })

    expect(config.models).toEqual([
      {
        id: 'a',
        providerId: 'billing',
        providerModelId: 'google/gemini-2.5-flash',
        canUseImages: false,
        canUseTools: false,
      },
      {
        id: 'c',
        providerId: 'ollama',
        providerModelId: '',
        canUseImages: false,
        canUseTools: false,
      },
    ])
  })

  it('keeps task models that exist without silently assigning defaults', () => {
    const config = normalizeLlmConfig({
      models: [
        { id: 'a', providerId: 'billing', providerModelId: 'google/gemini' },
        { id: 'b', providerId: 'ollama', providerModelId: 'qwen2.5:7b' },
      ],
      tasks: { aiTask: { modelId: 'b' }, translation: { modelId: 'gone' } },
    })

    expect(config.tasks.aiTask.modelId).toBe('b')
    expect(config.tasks.translation.modelId).toBe('')
    expect(config.tasks.correction.modelId).toBe('')
  })

  it('generates unique ids', () => {
    expect(uniqueLlmId('local', [])).toBe('local')
    expect(uniqueLlmId('local', ['local', 'local-2'])).toBe('local-3')
  })

  it('removes a model from every task', () => {
    const config = clone(DEFAULT_LLM_CONFIG)
    config.models.push({
      id: 'billing-gemini',
      providerId: 'billing',
      providerModelId: 'google/gemini-2.5-flash',
      canUseImages: true,
      canUseTools: true,
    })
    config.commonModelId = 'billing-gemini'
    config.customTaskModels = {
      translation: 'billing-gemini',
      correction: 'ollama-qwen',
    }
    config.tasks.translation.modelId = 'billing-gemini'
    config.tasks.correction.modelId = 'ollama-qwen'
    removeModel(config, 'billing-gemini')

    expect(config.tasks.translation.modelId).toBe('')
    expect(config.tasks.correction.modelId).toBe('ollama-qwen')
    expect(config.commonModelId).toBe('')
    expect(config.customTaskModels.translation).toBe('')
    expect(config.customTaskModels.correction).toBe('ollama-qwen')
  })

  it('creates an ollama model without tools or reusing taken ids', () => {
    const config = clone(DEFAULT_LLM_CONFIG)
    const count = config.models.length
    const first = createModel(config, 'ollama')
    const second = createModel(config, 'ollama', [first.id])

    expect(first).toMatchObject({
      providerId: 'ollama',
      providerModelId: '',
      canUseTools: false,
    })
    expect(second.id).not.toBe(first.id)
    expect(config.models).toHaveLength(count)
  })

  it('names a model by name, then model id, else nothing', () => {
    expect(modelDisplayName({ providerModelId: ' m ', name: '' })).toBe('m')
    expect(modelDisplayName({ providerModelId: ' ', name: ' ' })).toBe('')
  })

  it('labels a model by name, then model id', () => {
    expect(modelLabel({ id: 'x', providerModelId: 'm', name: ' N ' })).toBe('N')
    expect(modelLabel({ id: 'x', providerModelId: 'm', name: '' })).toBe('m')
    expect(modelLabel({ id: 'x', providerModelId: '' })).toBe('x')
  })

  it('finds the model of a task, skipping unknown and empty ids', () => {
    const config = clone(DEFAULT_LLM_CONFIG)
    const first = config.models[0]
    config.tasks.correction.modelId = first.id
    expect(taskModel(config, 'correction')).toBe(first)
    config.tasks.correction.modelId = 'gone'
    expect(taskModel(config, 'correction')).toBeUndefined()
    config.tasks.correction.modelId = ''
    expect(taskModel(config, 'correction')).toBeUndefined()
  })

  it('collects referenced model ids across tasks and presets', () => {
    const config = clone(DEFAULT_LLM_CONFIG)
    config.commonModelId = 'common-m'
    config.quickRequestModelId = 'quick-m'
    config.tasks.chat.modelId = 'chat-m'
    config.tasks.translation.modelId = 'tr-m'
    config.customTaskModels = { rewrite: 'rw-m', correction: '' }

    expect(referencedLlmModelIds(config)).toEqual(
      new Set(['common-m', 'quick-m', 'chat-m', 'tr-m', 'rw-m', 'ollama-qwen'])
    )
  })

  it('filters deprecated models unless currently selected', () => {
    const models = [
      { id: 'active-1' },
      { id: 'dep-selected', isDeprecated: true },
      { id: 'dep-unused', isDeprecated: true },
    ]
    expect(
      filterSelectableModels(models, 'dep-selected').map((m) => m.id)
    ).toEqual(['active-1', 'dep-selected'])
    expect(filterSelectableModels(models, 'active-1').map((m) => m.id)).toEqual(
      ['active-1']
    )
    expect(filterSelectableModels(models, null).map((m) => m.id)).toEqual([
      'active-1',
    ])
  })
})
