import { describe, expect, it } from 'vitest'

import {
  activeSttModel,
  activeSttProtocol,
  isDeepgramStt,
  isGeminiLiveStt,
} from './stt-config'
import { DEFAULT_USER_CONFIG, type SttConfig } from '@tyco/shared'

describe('activeSttModel', () => {
  it('runs on the chosen provider with its settings', () => {
    const config: SttConfig = structuredClone(DEFAULT_USER_CONFIG.stt)
    config.providers.billing = {
      modelId: 'deepgram/nova-3',
      language: 'de-DE',
      models: [
        {
          id: 'deepgram/nova-3',
          protocol: 'deepgram',
          name: 'Deepgram Nova-3',
        },
        {
          id: 'google/gemini-3.5-transcribe-live',
          protocol: 'google',
          name: 'Gemini 3.5 Transcribe Live',
        },
      ],
    }
    config.providers.sherpaOnnx = { baseUrl: 'ws://speech.lan:6006' }

    expect(isDeepgramStt(config)).toBe(true)
    expect(isGeminiLiveStt(config)).toBe(false)
    expect(activeSttModel(config, 'http://localhost:3011/api/v1')).toEqual({
      provider: 'billing',
      protocol: 'deepgram',
      modelId: 'deepgram/nova-3',
      language: 'de-DE',
      baseUrl: 'ws://localhost:3011/api/v1/stt/deepgram',
    })

    config.providers.billing.modelId = 'google/gemini-3.5-transcribe-live'
    expect(isDeepgramStt(config)).toBe(false)
    expect(isGeminiLiveStt(config)).toBe(true)
    expect(activeSttProtocol(config)).toBe('google')
    expect(activeSttModel(config, 'https://billing.example/api/v1')).toEqual({
      provider: 'billing',
      protocol: 'google',
      modelId: 'google/gemini-3.5-transcribe-live',
      baseUrl: 'wss://billing.example/api/v1/live/google',
    })

    config.provider = 'sherpaOnnx'
    expect(activeSttProtocol(config)).toBe('sherpaOnnx')
    expect(activeSttModel(config, 'http://localhost:3011/api/v1')).toEqual({
      provider: 'sherpaOnnx',
      protocol: 'sherpaOnnx',
      modelId: 'sherpa-onnx',
      baseUrl: 'ws://speech.lan:6006',
    })
  })
})
