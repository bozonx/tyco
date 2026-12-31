import { describe, expect, it, vi } from 'vitest'

import { DEFAULT_LLM_CONFIG, type LlmConfig } from '@tyco/shared'
import {
  billingModelId,
  fetchBillingModels,
  mergeBillingModels,
} from './billing-models'

describe('billing-models', () => {
  it('generates schema-safe deterministic model ids', () => {
    expect(billingModelId('google/gemini-2.5-flash')).toBe(
      'billing-google-gemini-2.5-flash'
    )
    expect(billingModelId('deepseek/deepseek-reasoner:reasoning')).toBe(
      'billing-deepseek-deepseek-reasoner-reasoning'
    )
    const longId = billingModelId(
      'openrouter/some-very-long-organization/some-extraordinarily-long-model-name-v99'
    )
    expect(longId.length).toBeLessThanOrEqual(64)
    expect(longId).toMatch(/^[a-z0-9][a-z0-9._-]{0,63}$/)
  })

  it('fetches, filters unconfigured/disabled models, and maps metadata', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'google/gemini-2.5-flash',
              display_name: 'Gemini 2.5 Flash',
              configured: true,
              status: 'active',
              context_window_tokens: 1048576,
              max_output_tokens: 65536,
              capabilities: { images: true, tools: true, reasoning: true },
            },
            { id: 'openai/gpt-4o-mini', configured: false, status: 'active' },
            {
              id: 'deepseek/deepseek-chat',
              configured: true,
              status: 'disabled',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )

    const models = await fetchBillingModels({
      fetch,
      baseUrl: 'http://localhost:3011/api/v1/',
      hasKey: true,
    })

    expect(fetch).toHaveBeenCalledWith(
      'http://localhost:3011/api/v1/models',
      expect.objectContaining({
        headers: { Authorization: 'Bearer tyco-secret:llm.billing' },
      })
    )
    expect(models).toEqual([
      {
        id: 'billing-google-gemini-2.5-flash',
        providerId: 'billing',
        providerModelId: 'google/gemini-2.5-flash',
        name: 'Gemini 2.5 Flash',
        canUseImages: true,
        canUseTools: true,
        contextWindowTokens: 1048576,
        maxOutputTokens: 65536,
        isThinkingEnabled: true,
      },
    ])
  })

  it('merges synced billing models while keeping local ollama models', () => {
    const config: LlmConfig = {
      ...DEFAULT_LLM_CONFIG,
      models: [
        {
          id: 'billing-old-model',
          providerId: 'billing',
          providerModelId: 'old/model',
          name: 'Old',
          canUseImages: false,
          canUseTools: false,
        },
        {
          id: 'ollama-qwen',
          providerId: 'ollama',
          providerModelId: 'qwen2.5:7b',
          name: 'Qwen 2.5 7B',
          canUseImages: false,
          canUseTools: false,
        },
      ],
      tasks: {
        ...DEFAULT_LLM_CONFIG.tasks,
        translation: {
          ...DEFAULT_LLM_CONFIG.tasks.translation,
          modelId: 'billing-old-model',
        },
        correction: { modelId: 'ollama-qwen', rule: '' },
      },
    }

    const merged = mergeBillingModels(config, [
      {
        id: 'billing-google-gemini-2.5-flash',
        providerId: 'billing',
        providerModelId: 'google/gemini-2.5-flash',
        name: 'Gemini 2.5 Flash',
        canUseImages: true,
        canUseTools: true,
      },
    ])

    expect(merged.models.map((m) => m.id)).toEqual([
      'billing-google-gemini-2.5-flash',
      'ollama-qwen',
    ])
    expect(merged.tasks.translation.modelId).toBe('')
    expect(merged.tasks.correction.modelId).toBe('ollama-qwen')
  })

  it('sets isDeprecated only for deprecated models and preserves references on merge', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'openai/gpt-4.1',
              display_name: 'GPT-4.1',
              configured: true,
              status: 'active',
            },
            {
              id: 'openai/gpt-4-turbo',
              display_name: 'GPT-4 Turbo',
              configured: true,
              status: 'deprecated',
            },
            {
              id: 'openai/gpt-3.5-turbo',
              configured: true,
              status: 'disabled',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )

    const synced = await fetchBillingModels({
      fetch,
      baseUrl: 'http://localhost:3011/api/v1',
      hasKey: true,
    })

    expect(synced).toEqual([
      {
        id: 'billing-openai-gpt-4.1',
        providerId: 'billing',
        providerModelId: 'openai/gpt-4.1',
        name: 'GPT-4.1',
        canUseImages: false,
        canUseTools: false,
      },
      {
        id: 'billing-openai-gpt-4-turbo',
        providerId: 'billing',
        providerModelId: 'openai/gpt-4-turbo',
        name: 'GPT-4 Turbo',
        canUseImages: false,
        canUseTools: false,
        isDeprecated: true,
      },
    ])
    expect('isDeprecated' in synced[0]).toBe(false)

    const config: LlmConfig = {
      ...DEFAULT_LLM_CONFIG,
      tasks: {
        ...DEFAULT_LLM_CONFIG.tasks,
        translation: {
          ...DEFAULT_LLM_CONFIG.tasks.translation,
          modelId: 'billing-openai-gpt-4-turbo',
        },
      },
    }
    const merged = mergeBillingModels(config, synced)
    expect(merged.tasks.translation.modelId).toBe('billing-openai-gpt-4-turbo')
    expect(
      merged.models.find((m) => m.id === 'billing-openai-gpt-4-turbo')
        ?.isDeprecated
    ).toBe(true)
  })
})
