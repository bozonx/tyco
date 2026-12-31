import { DEFAULT_USER_CONFIG } from '@tyco/shared'
import { describe, expect, it, vi } from 'vitest'

import {
  areBillingSttModelsEqual,
  billingSttEndpointUrl,
  fetchBillingSttModels,
  mergeBillingSttModels,
  toBillingWsBaseUrl,
} from './billing-stt-models'

describe('billing-stt-models', () => {
  it('converts billing HTTP base URLs to WebSocket endpoints', () => {
    expect(toBillingWsBaseUrl('http://localhost:3011/api/v1/')).toBe(
      'ws://localhost:3011/api/v1'
    )
    expect(toBillingWsBaseUrl('https://billing.example.com/api/v1')).toBe(
      'wss://billing.example.com/api/v1'
    )
    expect(toBillingWsBaseUrl('ftp://invalid')).toBeUndefined()
    expect(
      billingSttEndpointUrl('http://localhost:3011/api/v1', 'deepgram')
    ).toBe('ws://localhost:3011/api/v1/stt/deepgram')
    expect(
      billingSttEndpointUrl('https://billing.example.com/api/v1', 'google')
    ).toBe('wss://billing.example.com/api/v1/live/google')
  })

  it('fetches and filters STT models from the Billing gateway', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            {
              id: 'deepgram/nova-3',
              owned_by: 'deepgram',
              kind: 'stt',
              configured: true,
              display_name: 'Deepgram Nova-3',
            },
            {
              id: 'google/gemini-3.5-transcribe-live',
              owned_by: 'google',
              kind: 'stt',
              configured: true,
              display_name: 'Gemini 3.5 Transcribe Live',
            },
            {
              id: 'deepgram/nova-3',
              owned_by: 'deepgram',
              kind: 'stt',
              configured: true,
              display_name: 'Duplicate',
            },
            {
              id: 'deepgram/unconfigured',
              owned_by: 'deepgram',
              configured: false,
            },
            {
              id: 'deepgram/disabled',
              owned_by: 'deepgram',
              status: 'disabled',
            },
            { id: 'openai/whisper-1', owned_by: 'openai', configured: true },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )

    const models = await fetchBillingSttModels({
      fetch,
      baseUrl: 'http://localhost:3011/api/v1/',
      hasKey: true,
    })

    expect(fetch).toHaveBeenCalledWith(
      'http://localhost:3011/api/v1/models?kind=stt',
      expect.objectContaining({
        headers: { Authorization: 'Bearer tyco-secret:llm.billing' },
      })
    )
    expect(models).toEqual([
      { id: 'deepgram/nova-3', protocol: 'deepgram', name: 'Deepgram Nova-3' },
      {
        id: 'google/gemini-3.5-transcribe-live',
        protocol: 'google',
        name: 'Gemini 3.5 Transcribe Live',
      },
    ])
  })

  it('merges synced models while preserving language and falling back when selected model is gone', () => {
    const base = {
      ...DEFAULT_USER_CONFIG.stt,
      providers: {
        ...DEFAULT_USER_CONFIG.stt.providers,
        billing: {
          modelId: 'deepgram/old-model',
          language: 'ru-RU',
          models: [
            {
              id: 'deepgram/old-model',
              protocol: 'deepgram' as const,
              name: 'Old',
            },
          ],
        },
      },
    }
    const synced = [
      {
        id: 'google/gemini-3.5-transcribe-live',
        protocol: 'google' as const,
        name: 'Gemini Live',
      },
    ]

    const merged = mergeBillingSttModels(base, synced)
    expect(merged.providers.billing.modelId).toBe(
      'google/gemini-3.5-transcribe-live'
    )
    expect(merged.providers.billing.language).toBe('ru-RU')
    expect(merged.providers.billing.models).toEqual(synced)
    expect(
      areBillingSttModelsEqual(merged.providers.billing.models, synced)
    ).toBe(true)

    const kept = mergeBillingSttModels(merged, [
      { id: 'deepgram/nova-3', protocol: 'deepgram', name: 'Nova 3' },
      ...synced,
    ])
    expect(kept.providers.billing.modelId).toBe(
      'google/gemini-3.5-transcribe-live'
    )
  })

  it('marks deprecated STT models, keeps selected deprecated model, and prefers active default', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            {
              id: 'deepgram/nova-2',
              owned_by: 'deepgram',
              status: 'deprecated',
              configured: true,
              display_name: 'Deepgram Nova-2',
            },
            {
              id: 'deepgram/nova-3',
              owned_by: 'deepgram',
              status: 'active',
              configured: true,
              display_name: 'Deepgram Nova-3',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )

    const synced = await fetchBillingSttModels({
      fetch,
      baseUrl: 'http://localhost:3011/api/v1',
      hasKey: true,
    })

    expect(synced).toEqual([
      {
        id: 'deepgram/nova-2',
        protocol: 'deepgram',
        name: 'Deepgram Nova-2',
        isDeprecated: true,
      },
      { id: 'deepgram/nova-3', protocol: 'deepgram', name: 'Deepgram Nova-3' },
    ])
    expect('isDeprecated' in synced[1]).toBe(false)

    const withDeprecatedSelected = {
      ...DEFAULT_USER_CONFIG.stt,
      providers: {
        ...DEFAULT_USER_CONFIG.stt.providers,
        billing: { modelId: 'deepgram/nova-2', language: 'auto', models: [] },
      },
    }
    expect(
      mergeBillingSttModels(withDeprecatedSelected, synced).providers.billing
        .modelId
    ).toBe('deepgram/nova-2')

    const withEmptySelection = {
      ...DEFAULT_USER_CONFIG.stt,
      providers: {
        ...DEFAULT_USER_CONFIG.stt.providers,
        billing: { modelId: '', language: 'auto', models: [] },
      },
    }
    expect(
      mergeBillingSttModels(withEmptySelection, synced).providers.billing
        .modelId
    ).toBe('deepgram/nova-3')
  })
})
