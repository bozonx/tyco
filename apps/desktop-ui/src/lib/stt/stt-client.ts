import {
  type AudioChunk,
  Catalog,
  createAiKit,
  type AiKit,
  type KeyProvider,
  type TranscriptPart,
  type Transport,
} from '@bozonx/ai-kit'
import { sttSecretId, type SttProvider } from '@tyco/shared'

import { secretRef } from '../net/secrets'
import { createDeepgramProvider } from './deepgram-provider'
import { createGeminiLiveProvider } from './gemini-live-provider'
import { createSherpaProvider } from './sherpa-provider'
import type { SttModel, SttProtocol } from './stt-config'

const TRANSCRIPTION_TASK = 'transcription'
/** Covers opening the provider socket only; the session itself has no limit */
const CONNECT_TIMEOUT_MS = 20_000
/**
 * Deepgram's multilingual model. Named explicitly: a live session cannot detect
 * the language, and the kit's batch fallback (`detect_language`) is ignored
 * there, leaving English.
 */
const MULTILINGUAL_LANGUAGE = 'multi'
/** What Deepgram assumes when a model gets no language */
const DEEPGRAM_DEFAULT_LANGUAGE = 'en'
/**
 * Deepgram models that take `multi`: Nova-3 and the general Nova-2. Another
 * model rejects it; it is sent Deepgram's own default, English, since the kit
 * would send `multi` for a live session without a language.
 */
export function isDeepgramMultilingualModel(modelId: string): boolean {
  const id = modelId
    .trim()
    .toLowerCase()
    .replace(/^deepgram\//, '')
    .split(':')[0]
  return id.startsWith('nova-3') || id === 'nova-2' || id === 'nova-2-general'
}
/** Self-hosted servers: reached by the configured address, without a key */
const KEYLESS_STT_PROVIDERS: readonly SttProvider[] = ['sherpaOnnx']
/** The names `@bozonx/ai-kit` knows the protocols by */
const KIT_PROVIDERS: Record<SttProtocol, string> = {
  deepgram: 'deepgram',
  sherpaOnnx: 'sherpa-onnx',
  google: 'gemini-live',
}

/** Whether dictation with this provider needs an API key */
export function isKeyRequiredForSttProvider(provider: SttProvider): boolean {
  return !KEYLESS_STT_PROVIDERS.includes(provider)
}

export interface SttClientDependencies {
  transport: Transport
  keys?: KeyProvider
}

export interface SttLiveRequest {
  model: SttModel
  /** PCM16 mono, ending when the dictation does */
  audio: AsyncIterable<AudioChunk>
  sampleRate: number
  /** Omitted: the provider's multilingual model follows the speech */
  language?: string
  hasApiKey?: boolean
  /** Keep pauses and soft speech when listening to playback. */
  isContinuous?: boolean
  signal?: AbortSignal
}

export interface SttClient {
  transcribeLive: (request: SttLiveRequest) => AsyncIterable<TranscriptPart>
}

/** Whether `url` can address a self-hosted streaming server: `ws://` or `wss://` */
export function isSttServerUrlValid(url: string): boolean {
  return /^wss?:\/\/[^/\s]+/iu.test(url.trim())
}

/** Builds a speech catalog for the one configured live model. */
export function buildSttCatalog(model: SttModel): Catalog {
  if (!model.modelId.trim()) {
    throw new Error('The speech recognition model name is empty')
  }
  const baseUrl = model.baseUrl?.trim()
  if (!baseUrl)
    throw new Error('The speech recognition server address is empty')
  if (!isSttServerUrlValid(baseUrl))
    throw new Error(
      'The speech recognition server address must start with ws:// or wss://'
    )

  return Catalog.fromObject({
    requirePricing: false,
    models: [
      {
        name: model.protocol,
        kind: 'stt',
        provider: KIT_PROVIDERS[model.protocol],
        model: model.modelId.trim(),
        baseUrl,
        tier: 'standard',
        modalities: { input: ['audio'], output: ['text'] },
        sttCapabilities: {
          realtime: true,
          languageDetection: true,
          punctuation: true,
        },
      },
    ],
    taskClasses: { [TRANSCRIPTION_TASK]: [model.protocol] },
  })
}

export function createSttClient(deps: SttClientDependencies): SttClient {
  const kits = new Map<string, AiKit>()
  const defaultKeys: KeyProvider = {
    async get(provider) {
      if (provider === KIT_PROVIDERS.sherpaOnnx) return ''
      throw new Error(`No API key configured for provider "${provider}"`)
    },
  }

  const kitFor = (model: SttModel, isContinuous = false): AiKit => {
    const key = JSON.stringify({
      provider: model.provider,
      protocol: model.protocol,
      model: model.modelId,
      baseUrl: model.baseUrl,
      isContinuous,
    })
    const cached = kits.get(key)
    if (cached) return cached

    const kit = createAiKit({
      catalog: buildSttCatalog(model),
      keys: deps.keys ?? defaultKeys,
      transport: deps.transport,
      sttProviders: {
        [KIT_PROVIDERS.deepgram]: createDeepgramProvider,
        [KIT_PROVIDERS.sherpaOnnx]: createSherpaProvider,
        [KIT_PROVIDERS.google]: createGeminiLiveProvider(undefined, {
          isContinuous,
        }),
      },
      retry: { totalTimeoutMs: CONNECT_TIMEOUT_MS },
    })
    if (kits.size >= 20) kits.clear()
    kits.set(key, kit)
    return kit
  }

  return {
    transcribeLive(request) {
      // `multi` is Deepgram's; a self-hosted server runs its one model
      const language =
        request.language ??
        (request.model.protocol === 'deepgram'
          ? isDeepgramMultilingualModel(request.model.modelId)
            ? MULTILINGUAL_LANGUAGE
            : DEEPGRAM_DEFAULT_LANGUAGE
          : undefined)
      return kitFor(request.model, request.isContinuous).transcribeStream({
        audio: {
          async *[Symbol.asyncIterator]() {
            const frameBytes = Math.max(
              2,
              Math.floor(request.sampleRate / 10) * 2
            )
            for await (const chunk of request.audio) {
              for (
                let offset = 0;
                offset < chunk.data.length;
                offset += frameBytes
              ) {
                yield { data: chunk.data.subarray(offset, offset + frameBytes) }
              }
            }
          },
        },
        sampleRate: request.sampleRate,
        policy: {
          mode: 'manual',
          taskClass: TRANSCRIPTION_TASK,
          requestedModel: request.model.protocol,
        },
        options: { ...(language ? { language } : {}), punctuation: true },
        ...(request.hasApiKey
          ? {
              keys: {
                [KIT_PROVIDERS[request.model.protocol]]: secretRef(
                  secretId(request.model)
                ),
              },
            }
          : {}),
        ...(request.signal ? { abortSignal: request.signal } : {}),
      })
    },
  }
}

export function secretId(model: SttModel): string {
  return sttSecretId(model.provider)
}
