import { DEFAULT_USER_CONFIG, type SttConfig } from '@tyco/shared'
import { describe, expect, it, vi } from 'vitest'

import type { SecretsStatus } from '../net/secrets'
import { createDictationController } from './dictation-controller'
import type { LiveDictationStart } from './live-dictation'
import { createLiveTranscriptState } from './live-transcript'

const BILLING_MODELS = [
  { id: 'deepgram/nova-3', protocol: 'deepgram' as const, name: 'Nova 3' },
  {
    id: 'google/gemini-3.5-transcribe-live',
    protocol: 'google' as const,
    name: 'Gemini Live',
  },
]

function setup(stt: Partial<SttConfig> = {}) {
  const config = structuredClone(DEFAULT_USER_CONFIG)
  config.stt = {
    ...config.stt,
    providers: {
      billing: {
        modelId: 'deepgram/nova-3',
        language: 'auto',
        models: BILLING_MODELS,
      },
      sherpaOnnx: { baseUrl: 'ws://localhost:6006' },
    },
    ...stt,
  }
  config.language.ui = 'es'
  const secrets: SecretsStatus = {
    'llm.billing': { origins: ['http://localhost:3011'], available: true },
  }
  const deps = {
    getConfig: () => config,
    dictation: {
      start: vi
        .fn<(request: LiveDictationStart) => Promise<void>>()
        .mockResolvedValue(undefined),
      finish: vi.fn().mockResolvedValue('dictated text'),
      cancel: vi.fn().mockResolvedValue(undefined),
      switchSource: vi.fn().mockResolvedValue(undefined),
    },
    refreshSecrets: vi.fn().mockResolvedValue(undefined),
    getSecrets: () => secrets,
    getBillingBaseUrl: () => 'http://localhost:3011/api/v1',
    translate: (key: string) => key,
    logError: vi.fn(),
  }
  const handlers = { onText: vi.fn(), onError: vi.fn() }
  return {
    config,
    secrets,
    deps,
    handlers,
    controller: createDictationController(deps),
  }
}

describe('dictation controller', () => {
  it('uses a session microphone without changing the saved preference', async () => {
    const { config, deps, handlers, controller } = setup({
      microphoneId: 'Saved mic',
    })
    await controller.startDictation({
      ...handlers,
      microphoneId: 'Session mic',
    })
    expect(deps.dictation.start).toHaveBeenLastCalledWith(
      expect.objectContaining({ microphoneId: 'Session mic' })
    )
    expect(config.stt.microphoneId).toBe('Saved mic')
    await controller.startDictation(handlers)
    expect(deps.dictation.start).toHaveBeenLastCalledWith(
      expect.objectContaining({ microphoneId: 'Saved mic' })
    )
  })

  it('does not open capture after cancellation during credential preflight', async () => {
    const { deps, handlers, controller } = setup()
    let resolve!: () => void
    deps.refreshSecrets.mockReturnValue(
      new Promise<void>((done) => {
        resolve = done
      })
    )
    const starting = controller.startDictation(handlers)
    await controller.cancelDictation()
    resolve()
    await starting
    expect(deps.dictation.start).not.toHaveBeenCalled()
  })

  it('revokes a pending credential preflight when finished, including a late failure', async () => {
    const { deps, handlers, controller } = setup()
    let release!: () => void
    deps.refreshSecrets.mockReturnValue(
      new Promise<void>((resolve) => {
        release = resolve
      })
    )
    const starting = controller.startDictation(handlers)
    await controller.finishDictation()
    release()
    await starting
    expect(deps.dictation.start).not.toHaveBeenCalled()

    let reject!: (error: Error) => void
    deps.refreshSecrets.mockReturnValue(
      new Promise<void>((_, fail) => {
        reject = fail
      })
    )
    const next = controller.startDictation(handlers)
    await controller.finishDictation()
    reject(new Error('late credential error'))
    await expect(next).resolves.toBeUndefined()
    expect(deps.dictation.start).not.toHaveBeenCalled()
  })

  it('checks credentials before opening the microphone and lets the provider detect the language', async () => {
    const { deps, handlers, controller } = setup()
    await controller.startDictation(handlers)
    expect(deps.refreshSecrets.mock.invocationCallOrder[0]).toBeLessThan(
      deps.dictation.start.mock.invocationCallOrder[0]
    )
    expect(deps.dictation.start).toHaveBeenCalledWith(
      expect.objectContaining({
        model: {
          provider: 'billing',
          protocol: 'deepgram',
          modelId: 'deepgram/nova-3',
          language: 'auto',
          baseUrl: 'ws://localhost:3011/api/v1/stt/deepgram',
        },
        language: undefined,
        hasApiKey: true,
        onText: handlers.onText,
      })
    )
  })

  it('rejects missing and unavailable credentials before opening the microphone', async () => {
    const { secrets, deps, handlers, controller } = setup()
    secrets['llm.billing']!.available = false
    await expect(controller.startDictation(handlers)).rejects.toThrow(
      'settings.billingVaultUnavailable'
    )
    delete secrets['llm.billing']
    await expect(controller.startDictation(handlers)).rejects.toThrow(
      'settings.billingNotSignedIn'
    )
    expect(deps.dictation.start).not.toHaveBeenCalled()
  })

  it('reports a failed credential check without starting capture', async () => {
    const { deps, handlers, controller } = setup()
    deps.refreshSecrets.mockRejectedValue(new Error('Vault unavailable'))
    await expect(controller.startDictation(handlers)).rejects.toThrow(
      'toast.voiceKeyCheckFailed'
    )
    expect(deps.dictation.start).not.toHaveBeenCalled()
  })

  it('leaves language recognition to a keyless server', async () => {
    const { deps, handlers, controller } = setup({
      provider: 'sherpaOnnx',
      providers: {
        billing: {
          modelId: 'deepgram/nova-3',
          language: 'tr-TR',
          models: BILLING_MODELS,
        },
        sherpaOnnx: { baseUrl: 'ws://speech.lan:6006' },
      },
    })
    await controller.startDictation(handlers)
    expect(deps.refreshSecrets).not.toHaveBeenCalled()
    // A server without a language choice uses its own model.
    expect(deps.dictation.start).toHaveBeenCalledWith(
      expect.objectContaining({ language: undefined, hasApiKey: false })
    )
  })

  it('enables contextual correction when correctionMode is live for any provider', () => {
    const { config, controller } = setup()
    config.stt.correctionMode = 'onSubmit'
    expect(controller.shouldCorrectContextually()).toBe(false)
    config.stt.correctionMode = 'live'
    expect(controller.shouldCorrectContextually()).toBe(true)
    config.stt.providers.billing.modelId = 'google/gemini-3.5-transcribe-live'
    expect(controller.shouldCorrectContextually()).toBe(true)
    config.stt.correctionMode = 'off'
    expect(controller.shouldCorrectContextually()).toBe(false)
  })

  it('uses the latest configuration for each session and formatting preference', async () => {
    const { config, deps, handlers, controller } = setup()
    expect(controller.shouldFormatRecognizedText()).toBe(false)
    expect(controller.shouldFormatRecognizedText('external')).toBe(false)
    expect(controller.shouldFormatRecognizedText('chat')).toBe(false)
    expect(controller.shouldFormatRecognizedText('editor')).toBe(false)
    config.stt.correctionMode = 'onSubmit'
    config.stt.providers.billing.language = 'en-US'
    expect(controller.shouldFormatRecognizedText()).toBe(true)
    expect(controller.shouldFormatRecognizedText('external')).toBe(true)
    expect(controller.shouldFormatRecognizedText('chat')).toBe(false)
    expect(controller.shouldFormatRecognizedText('editor')).toBe(false)
    await controller.startDictation(handlers)
    expect(deps.dictation.start).toHaveBeenCalledWith(
      expect.objectContaining({ language: 'en-US' })
    )
    config.stt.correctionMode = 'live'
    expect(controller.shouldFormatRecognizedText()).toBe(false)
    expect(controller.shouldFormatRecognizedText('external')).toBe(false)
    config.stt.correctionMode = 'off'
    expect(controller.shouldFormatRecognizedText()).toBe(false)
    expect(controller.shouldFormatRecognizedText('external')).toBe(false)
  })

  it('rejects an incomplete provider configuration after checking credentials', async () => {
    const { deps, handlers, controller } = setup({
      providers: {
        billing: { modelId: '', language: 'auto', models: [] },
        sherpaOnnx: { baseUrl: '' },
      },
    })
    await expect(controller.startDictation(handlers)).rejects.toThrow(
      'toast.sttModelIncomplete'
    )
    expect(deps.refreshSecrets).toHaveBeenCalledOnce()
    expect(deps.dictation.start).not.toHaveBeenCalled()
  })

  it('forwards transcript updates and logs session errors before delivering them', async () => {
    const { deps, handlers, controller } = setup()
    await controller.startDictation(handlers)
    const request = deps.dictation.start.mock.calls[0][0]
    const state = createLiveTranscriptState()
    request.onText(state)
    expect(handlers.onText).toHaveBeenCalledWith(state)
    const error = new Error('Stream closed')
    request.onError(error)
    expect(deps.logError).toHaveBeenCalledWith(
      'Speech recognition session failed',
      error
    )
    expect(handlers.onError).toHaveBeenCalledWith(error)
    expect(deps.logError.mock.invocationCallOrder[0]).toBeLessThan(
      handlers.onError.mock.invocationCallOrder[0]
    )
  })

  it('returns the final transcript and delegates cancellation', async () => {
    const { deps, controller } = setup()
    expect(await controller.finishDictation()).toBe('dictated text')
    await controller.cancelDictation()
    expect(deps.dictation.finish).toHaveBeenCalledOnce()
    expect(deps.dictation.cancel).toHaveBeenCalledOnce()
  })
})
