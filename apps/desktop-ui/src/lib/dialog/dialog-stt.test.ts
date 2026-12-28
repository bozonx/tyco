import { DEFAULT_USER_CONFIG, type SttConfig } from '@tyco/shared'
import { describe, expect, it, vi } from 'vitest'

import { DictationError } from '../stt/dictation-error'
import { resolveDialogStt } from './dialog-stt'

const translate = (key: string) => key

function config(patch: Partial<SttConfig> = {}): SttConfig {
  return { ...DEFAULT_USER_CONFIG.stt, ...patch }
}

const billingModels = [
  { id: 'deepgram/nova-3', protocol: 'deepgram' as const, name: 'Nova 3' },
]

describe('resolveDialogStt', () => {
  it('needs a usable key of the provider', async () => {
    await expect(
      resolveDialogStt({
        getConfig: () => config(),
        refreshSecrets: async () => undefined,
        getSecrets: () => ({}),
        getBillingBaseUrl: () => 'http://localhost:3011/api/v1',
        translate,
      })
    ).rejects.toBeInstanceOf(DictationError)
  })

  it('transcribes the user in the dictation language and the other side in any', async () => {
    const refreshSecrets = vi.fn(async () => undefined)
    const stt = await resolveDialogStt({
      getConfig: () =>
        config({
          providers: {
            ...DEFAULT_USER_CONFIG.stt.providers,
            billing: {
              modelId: 'deepgram/nova-3',
              language: 'de-DE',
              models: billingModels,
            },
          },
        }),
      refreshSecrets,
      getSecrets: () => ({
        'llm.billing': { origins: ['http://localhost:3011'], available: true },
      }),
      getBillingBaseUrl: () => 'http://localhost:3011/api/v1',
      translate,
    })
    expect(refreshSecrets).toHaveBeenCalledOnce()
    expect(stt.hasApiKey).toBe(true)
    expect(stt.languageOf('me')).toBe('de')
    expect(stt.languageOf('remote')).toBeUndefined()
  })

  it('uses specific remote language when specified and not auto', async () => {
    const stt = await resolveDialogStt({
      getConfig: () =>
        config({
          providers: {
            ...DEFAULT_USER_CONFIG.stt.providers,
            billing: {
              modelId: 'deepgram/nova-3',
              language: 'ru-RU',
              models: billingModels,
            },
          },
        }),
      getRemoteLanguage: () => 'en-US',
      refreshSecrets: async () => undefined,
      getSecrets: () => ({
        'llm.billing': { origins: ['http://localhost:3011'], available: true },
      }),
      getBillingBaseUrl: () => 'http://localhost:3011/api/v1',
      translate,
    })
    expect(stt.languageOf('me')).toBe('ru')
    expect(stt.languageOf('remote')).toBe('en-US')
  })

  it('takes the own language of the dialog over that of the dictation', async () => {
    const stt = await resolveDialogStt({
      getConfig: () =>
        config({
          providers: {
            ...DEFAULT_USER_CONFIG.stt.providers,
            billing: {
              modelId: 'deepgram/nova-3',
              language: 'ru-RU',
              models: billingModels,
            },
          },
        }),
      getOwnLanguage: () => 'de-DE',
      refreshSecrets: async () => undefined,
      getSecrets: () => ({
        'llm.billing': { origins: ['http://localhost:3011'], available: true },
      }),
      getBillingBaseUrl: () => 'http://localhost:3011/api/v1',
      translate,
    })
    expect(stt.languageOf('me')).toBe('de')
  })

  it('reports an incomplete model', async () => {
    await expect(
      resolveDialogStt({
        getConfig: () =>
          config({
            provider: 'sherpaOnnx',
            providers: {
              ...DEFAULT_USER_CONFIG.stt.providers,
              sherpaOnnx: { baseUrl: 'http://wrong' },
            },
          }),
        refreshSecrets: async () => undefined,
        getSecrets: () => ({}),
        translate,
      })
    ).rejects.toMatchObject({ kind: 'incompleteConfig' })
  })
})
