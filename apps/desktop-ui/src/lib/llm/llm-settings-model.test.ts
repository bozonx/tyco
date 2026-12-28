import { describe, expect, it, vi } from 'vitest'

import { normalizeLlmConfig } from './llm-config'
import { createLlmSettingsModel } from './llm-settings-model'

describe('LLM settings model', () => {
  function fixture(checkConnection = vi.fn().mockResolvedValue(undefined)) {
    const config = normalizeLlmConfig({
      providers: [
        {
          id: 'billing',
          type: 'billing',
          baseUrl: 'http://localhost:3011/api/v1',
        },
        { id: 'ollama', type: 'ollama', baseUrl: 'http://localhost:11434/v1' },
      ],
      models: [{ id: 'model', providerModelId: 'test', providerId: 'ollama' }],
    })
    const setSecret = vi.fn().mockResolvedValue(undefined)
    const notifyInvalidUrl = vi.fn()
    const fetchBillingModels = vi
      .fn()
      .mockResolvedValue([
        {
          id: 'billing-google-gemini-2.5-flash',
          providerId: 'billing',
          providerModelId: 'google/gemini-2.5-flash',
          name: 'Gemini 2.5 Flash',
          canUseImages: true,
          canUseTools: true,
        },
      ])
    const model = createLlmSettingsModel({
      getConfig: () => config,
      setSecret,
      removeSecret: vi.fn().mockResolvedValue(undefined),
      checkConnection,
      fetchBillingModels,
      notifyKeyError: vi.fn(),
      notifyInvalidUrl,
      formatConnectionError: (error) => String(error),
    })
    return {
      model,
      config,
      setSecret,
      notifyInvalidUrl,
      fetchBillingModels,
      billing: config.providers.find((provider) => provider.id === 'billing')!,
      ollama: config.providers.find((provider) => provider.id === 'ollama')!,
    }
  }

  it('binds keys to the billing origin and rejects invalid base URLs before saving', async () => {
    const f = fixture()
    f.model.keyDrafts.billing = ' key '
    await f.model.saveKey(f.billing)
    expect(f.setSecret).toHaveBeenCalledWith('llm.billing', 'key', [
      'http://localhost:3011',
    ])
    expect(f.model.keyDrafts.billing).toBe('')
    f.billing.baseUrl = 'invalid'
    f.model.keyDrafts.billing = 'another'
    await f.model.saveKey(f.billing)
    expect(f.notifyInvalidUrl).toHaveBeenCalledOnce()
    expect(f.setSecret).toHaveBeenCalledOnce()
  })

  it('keeps a newer key draft when saving finishes later', async () => {
    const f = fixture()
    let finish!: () => void
    f.setSecret.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        })
    )
    f.model.keyDrafts.billing = 'old'
    const pending = f.model.saveKey(f.billing)
    f.model.keyDrafts.billing = 'new'
    finish()
    await pending
    expect(f.model.keyDrafts.billing).toBe('new')
  })

  it('syncs billing models while keeping local ollama models', async () => {
    const f = fixture()
    await f.model.syncBillingModels(f.billing)
    expect(f.fetchBillingModels).toHaveBeenCalledWith(f.billing)
    expect(f.config.models.map((item) => item.id)).toEqual([
      'billing-google-gemini-2.5-flash',
      'model',
    ])
    expect(f.model.isSyncingBillingModels.value).toBe(false)
    expect(f.model.billingSyncError.value).toBeNull()
  })

  it('reports sync errors without removing local ollama models', async () => {
    const f = fixture()
    f.fetchBillingModels.mockRejectedValueOnce(new Error('HTTP 401'))
    await f.model.syncBillingModels(f.billing)
    expect(f.model.billingSyncError.value).toContain('HTTP 401')
    expect(f.config.models.map((item) => item.id)).toEqual(['model'])
  })

  it('validates numeric settings and never adds duplicate fallback models', () => {
    const f = fixture()
    const model = f.config.models[0]
    model.temperature = 0.5
    f.model.setNumber(model, 'temperature', '3')
    expect(model.temperature).toBe(0.5)
    expect(f.model.numberErrors['model:temperature']).toBe(true)
    expect(f.model.numberDrafts['model:temperature']).toBe('3')
    f.model.setNumber(model, 'temperature', '0.25')
    expect(model.temperature).toBe(0.25)
    f.model.setNumber(model, 'contextWindowTokens', '10.8')
    expect(model.contextWindowTokens).toBeUndefined()
    expect(f.model.numberErrors['model:contextWindowTokens']).toBe(true)
    f.model.setNumber(model, 'contextWindowTokens', '11')
    expect(model.contextWindowTokens).toBe(11)
    f.model.setNumber(model, 'contextWindowTokens', '')
    expect(model.contextWindowTokens).toBeUndefined()
  })

  it('keeps a new ollama model out of the config until its id has a character', () => {
    const f = fixture()
    f.model.addModelToProvider('ollama')
    expect(f.config.models).toHaveLength(1)
    const [draft, saved] = f.model.modelsOf('ollama')
    expect(saved.id).toBe('model')
    expect(f.model.isDraftModel(draft.id)).toBe(true)

    f.model.setNumber(draft, 'temperature', '0.4')
    f.model.updateModel(draft, { name: 'Draft', providerModelId: '  ' })
    expect(f.config.models).toHaveLength(1)

    f.model.updateModel(draft, { providerModelId: 'q' })
    expect(f.model.isDraftModel(draft.id)).toBe(false)
    expect(f.config.models[0]).toMatchObject({
      id: draft.id,
      name: 'Draft',
      providerModelId: 'q',
      temperature: 0.4,
    })
  })

  it('discards drafts on removal and on disposal', () => {
    const f = fixture()
    f.model.addModelToProvider('ollama')
    f.model.addModelToProvider('ollama')
    const [first, second] = f.model.modelsOf('ollama')
    expect(first.id).not.toBe(second.id)
    f.model.discardDraftModel(first.id)
    expect(f.model.modelsOf('ollama')).toHaveLength(2)
    f.model.dispose()
    expect(f.model.modelsOf('ollama')).toHaveLength(1)
  })
})
