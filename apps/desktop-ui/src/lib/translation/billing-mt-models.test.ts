import { describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_BILLING_MT_MODELS,
  fetchBillingMtModels,
  resolveBillingMtModelId,
} from './billing-mt-models'

describe('billing-mt-models', () => {
  it('fetches MT models, skips unconfigured/disabled/unknown entries, and deduplicates', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'deepl/quality_optimized',
                owned_by: 'deepl',
                kind: 'mt',
                status: 'active',
                configured: true,
                display_name: 'DeepL Quality',
              },
              {
                id: 'deepl/quality_optimized',
                owned_by: 'deepl',
                kind: 'mt',
                status: 'active',
                configured: true,
              },
              {
                id: 'google_translate/nmt',
                owned_by: 'google_translate',
                kind: 'mt',
                status: 'active',
                configured: false,
              },
              {
                id: 'deepl/latency_optimized',
                owned_by: 'deepl',
                kind: 'mt',
                status: 'disabled',
                configured: true,
              },
              {
                id: 'google_translate/nmt-v2',
                owned_by: 'google_translate',
                kind: 'mt',
                status: 'deprecated',
                configured: true,
              },
              {
                id: 'other/model',
                owned_by: 'other',
                kind: 'mt',
                status: 'active',
                configured: true,
              },
            ],
          })
        )
    )

    const models = await fetchBillingMtModels({
      fetch,
      baseUrl: 'http://localhost:3011/api/v1/',
      hasKey: true,
    })

    expect(fetch).toHaveBeenCalledWith(
      'http://localhost:3011/api/v1/models?kind=mt',
      expect.objectContaining({
        headers: { Authorization: 'Bearer tyco-secret:llm.billing' },
      })
    )
    expect(models).toEqual([
      {
        id: 'deepl/quality_optimized',
        provider: 'deepl',
        name: 'DeepL Quality',
      },
      {
        id: 'google_translate/nmt-v2',
        provider: 'google',
        name: 'google_translate/nmt-v2',
        isDeprecated: true,
      },
    ])
  })

  it('prefers non-deprecated synced model and falls back to defaults', () => {
    const models = [
      {
        id: 'deepl/old',
        provider: 'deepl' as const,
        name: 'Old',
        isDeprecated: true,
      },
      {
        id: 'deepl/latency_optimized',
        provider: 'deepl' as const,
        name: 'Fast',
      },
    ]
    expect(resolveBillingMtModelId('deepl', models)).toBe(
      'deepl/latency_optimized'
    )
    expect(resolveBillingMtModelId('google', models)).toBe(
      DEFAULT_BILLING_MT_MODELS.google
    )
  })
})
