import { DEFAULT_LLM_CONFIG, type LlmConfig } from '@tyco/shared'
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  OUTPUT_TOKENS_CEILING,
  buildLlmCatalog,
  buildProviderFactories,
} from './llm-catalog'

const names = (models: readonly { name: string }[]) =>
  models.map((model) => model.name)

function config(overrides: Partial<LlmConfig> = {}): LlmConfig {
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
        canUseImages: true,
        canUseTools: true,
      },
    ],
    ...overrides,
  }
}

describe('llm-catalog', () => {
  it('maps every model to a catalog entry', () => {
    const catalog = buildLlmCatalog(config())!

    const gemini = catalog.require('billing-gemini')
    expect(gemini.provider).toBe('billing')
    expect(gemini.model).toBe('google/gemini-2.5-flash')
    expect(gemini.baseUrl).toBe('http://localhost:3011/api/v1')
    expect(gemini.contextSize).toBe(128_000)
    expect(gemini.maxOutputTokens).toBe(OUTPUT_TOKENS_CEILING)

    const local = catalog.require('ollama-qwen')
    expect(local.contextSize).toBe(DEFAULT_CONTEXT_WINDOW_TOKENS)
    expect(local.provider).toBe('ollama')
    expect(local.baseUrl).toBe('http://localhost:11434/v1')
  })

  it('offers tools to the models that can use them', () => {
    const catalog = buildLlmCatalog(config())!
    expect(catalog.require('billing-gemini').capabilities.tools).toBe(true)
    expect(catalog.require('ollama-qwen').capabilities.tools).toBe(false)
  })

  it('turns task models into task classes', () => {
    const catalog = buildLlmCatalog(
      config({
        tasks: {
          ...DEFAULT_LLM_CONFIG.tasks,
          aiTask: { modelId: 'billing-gemini' },
        },
      })
    )!

    expect(names(catalog.candidatesFor('aiTask'))).toEqual(['billing-gemini'])
    expect(names(catalog.candidatesFor('translation'))).toEqual(['ollama-qwen'])
  })

  it('leaves out unfinished models and the tasks left without any', () => {
    const base = config()
    const catalog = buildLlmCatalog({
      ...base,
      providers: base.providers.map((provider) =>
        provider.type === 'ollama'
          ? { ...provider, baseUrl: 'not a url' }
          : provider
      ),
      models: [
        ...base.models,
        {
          id: 'blank',
          providerId: 'billing',
          providerModelId: '  ',
          canUseImages: false,
          canUseTools: false,
        },
      ],
      tasks: { ...base.tasks, aiTask: { modelId: 'blank' } },
    })!

    expect(catalog.find('ollama-qwen')).toBeUndefined()
    expect(catalog.find('blank')).toBeUndefined()
    expect(catalog.taskClasses).not.toContain('aiTask')
    expect(catalog.taskClasses).not.toContain('translation')
  })

  it('caps a configured output limit at the ceiling', () => {
    const base = config()
    const catalog = buildLlmCatalog({
      ...base,
      models: [
        {
          id: 'a',
          providerId: 'billing',
          providerModelId: 'google/gemini-2.5-flash',
          maxOutputTokens: 1024,
          canUseImages: false,
          canUseTools: false,
        },
        {
          id: 'b',
          providerId: 'billing',
          providerModelId: 'google/gemini-2.5-flash',
          maxOutputTokens: 10_000_000,
          canUseImages: false,
          canUseTools: false,
        },
      ],
      tasks: { ...base.tasks, aiTask: { modelId: 'a' } },
    })!

    expect(catalog.require('a').maxOutputTokens).toBe(1024)
    expect(catalog.require('b').maxOutputTokens).toBe(OUTPUT_TOKENS_CEILING)
  })

  it('excludes models of a disabled provider', () => {
    const base = config()
    const catalog = buildLlmCatalog({
      ...base,
      providers: base.providers.map((provider) =>
        provider.id === 'billing' ? { ...provider, isEnabled: false } : provider
      ),
    })!

    expect(catalog.find('billing-flash')).toBeUndefined()
    expect(catalog.find('ollama-qwen')).toBeDefined()
  })

  it('has no catalog when no model is usable', () => {
    const base = config()

    expect(
      buildLlmCatalog({
        ...base,
        models: base.models.map((model) => ({ ...model, providerModelId: '' })),
      })
    ).toBeNull()
  })

  it('registers an adapter for billing and ollama', () => {
    const factories = buildProviderFactories(config())

    expect(Object.keys(factories)).toEqual(['billing', 'ollama'])
  })
})
