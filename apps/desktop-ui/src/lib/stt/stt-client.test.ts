import type { SocketOpener, TranscriptPart } from '@bozonx/ai-kit'
import { describe, expect, it, vi } from 'vitest'

import { createAsyncQueue } from '../net/async-queue'
import {
  buildSttCatalog,
  createSttClient,
  isDeepgramMultilingualModel,
} from './stt-client'

const model = {
  provider: 'billing' as const,
  protocol: 'deepgram' as const,
  modelId: 'deepgram/nova-3',
  baseUrl: 'ws://localhost:3011/api/v1/stt/deepgram',
}

const sherpa = {
  provider: 'sherpaOnnx' as const,
  protocol: 'sherpaOnnx' as const,
  modelId: 'sherpa-onnx',
  baseUrl: 'ws://speech.lan:6006',
}

function results(text: string, isFinal: boolean, start = 0) {
  return JSON.stringify({
    type: 'Results',
    is_final: isFinal,
    start,
    duration: 1,
    channel: { alternatives: [{ transcript: text }] },
  })
}

/** A Deepgram stand-in: answers once the client sends `CloseStream` */
function fakeDeepgram(replies: string[]) {
  const opened: { url: string; headers?: Record<string, string> }[] = []
  const sent: (string | Uint8Array)[] = []
  const openSocket: SocketOpener = async (url, options) => {
    opened.push({ url, headers: options.headers })
    const messages = createAsyncQueue<string>()
    return {
      messages: messages.values,
      send: (data) => sent.push(data),
      close: (payload) => {
        if (payload) sent.push(payload)
        replies.forEach((reply) => messages.push(reply))
        messages.push(JSON.stringify({ type: 'Metadata' }))
        messages.end()
      },
    }
  }
  return { openSocket, opened, sent }
}

async function* audio(...chunks: number[][]) {
  for (const chunk of chunks) yield { data: new Uint8Array(chunk) }
}

async function collect(parts: AsyncIterable<TranscriptPart>) {
  const result: TranscriptPart[] = []
  for await (const part of parts) result.push(part)
  return result
}

describe('buildSttCatalog', () => {
  it('maps the configured model to an unpriced live speech task', () => {
    const catalog = buildSttCatalog(model)

    expect(catalog.kindOf('transcription')).toBe('stt')
    expect(catalog.require('deepgram')).toMatchObject({
      kind: 'stt',
      provider: 'deepgram',
      model: 'deepgram/nova-3',
      baseUrl: 'ws://localhost:3011/api/v1/stt/deepgram',
      sttCapabilities: { realtime: true },
    })
  })

  it('points a self-hosted model at its server', () => {
    const catalog = buildSttCatalog(sherpa)

    expect(catalog.require('sherpaOnnx')).toMatchObject({
      provider: 'sherpa-onnx',
      baseUrl: 'ws://speech.lan:6006',
    })
  })

  it('rejects a self-hosted model without a server', () => {
    expect(() => buildSttCatalog({ ...sherpa, baseUrl: ' ' })).toThrow(
      'server address is empty'
    )
  })

  it('rejects a self-hosted server address that is not a WebSocket', () => {
    expect(() =>
      buildSttCatalog({ ...sherpa, baseUrl: 'http://speech.lan:6006' })
    ).toThrow('ws:// or wss://')
  })

  it('rejects an empty model name', () => {
    expect(() => buildSttCatalog({ ...model, modelId: ' ' })).toThrow(
      'model name is empty'
    )
  })
})

describe('createSttClient', () => {
  it('streams the audio and yields partial and final text', async () => {
    const deepgram = fakeDeepgram([
      results('hello', false),
      results('hello world', true),
    ])
    const client = createSttClient({
      transport: { fetch: vi.fn(), openSocket: deepgram.openSocket },
    })

    const parts = await collect(
      client.transcribeLive({
        model,
        audio: audio([1, 0], [2, 0]),
        sampleRate: 16_000,
        hasApiKey: true,
      })
    )

    expect(parts.filter((part) => part.type === 'partial')).toMatchObject([
      { text: 'hello' },
    ])
    expect(parts.filter((part) => part.type === 'final')).toMatchObject([
      { segment: { text: 'hello world' } },
    ])
    expect(parts.at(-1)).toMatchObject({ type: 'finish' })

    const [{ url, headers }] = deepgram.opened
    expect(headers?.authorization).toBe('Token tyco-secret:llm.billing')
    expect(url).toContain('ws://localhost:3011/api/v1/stt/deepgram/v1/listen')
    expect(url).toContain('model=deepgram%2Fnova-3')
    expect(url).toContain('sample_rate=16000')
    expect(url).toContain('interim_results=true')
    expect(deepgram.sent).toEqual([
      new Uint8Array([1, 0]),
      new Uint8Array([2, 0]),
      JSON.stringify({ type: 'CloseStream' }),
    ])
  })

  it('follows any spoken language unless one is given', async () => {
    const deepgram = fakeDeepgram([])
    const client = createSttClient({
      transport: { fetch: vi.fn(), openSocket: deepgram.openSocket },
    })

    await collect(
      client.transcribeLive({
        model,
        audio: audio(),
        sampleRate: 16_000,
        hasApiKey: true,
      })
    )
    await collect(
      client.transcribeLive({
        model,
        audio: audio(),
        sampleRate: 16_000,
        language: 'ru',
        hasApiKey: true,
      })
    )

    expect(deepgram.opened[0].url).toContain('language=multi')
    expect(deepgram.opened[0].url).not.toContain('detect_language')
    expect(deepgram.opened[1].url).toContain('language=ru')
  })

  it('sends English, not multi, to a model without multilingual support', async () => {
    const deepgram = fakeDeepgram([])
    const client = createSttClient({
      transport: { fetch: vi.fn(), openSocket: deepgram.openSocket },
    })
    await collect(
      client.transcribeLive({
        model: { ...model, modelId: 'enhanced' },
        audio: audio(),
        sampleRate: 16_000,
        hasApiKey: true,
      })
    )
    expect(
      new URL(deepgram.opened[0].url).searchParams.getAll('language')
    ).toEqual(['en'])
  })

  it.each([
    ['nova-3', true],
    ['deepgram/nova-3', true],
    ['nova-3-medical', true],
    ['deepgram/nova-3-medical', true],
    ['nova-2', true],
    ['nova-2-general', true],
    ['nova-2-meeting', false],
    ['deepgram/enhanced', false],
    ['whisper-large', false],
  ])('knows whether %s takes multi', (modelId, expected) => {
    expect(isDeepgramMultilingualModel(modelId)).toBe(expected)
  })

  it('reports a failed audio source as an error part', async () => {
    const deepgram = fakeDeepgram([])
    const client = createSttClient({
      transport: { fetch: vi.fn(), openSocket: deepgram.openSocket },
    })
    async function* broken() {
      yield { data: new Uint8Array([1, 0]) }
      throw new Error('microphone unplugged')
    }

    const parts = await collect(
      client.transcribeLive({
        model,
        audio: broken(),
        sampleRate: 16_000,
        hasApiKey: true,
      })
    )

    expect(parts.at(-1)).toMatchObject({
      type: 'error',
      message: expect.stringContaining('microphone unplugged'),
    })
  })

  it('reaches a self-hosted server without a key', async () => {
    const opened: string[] = []
    const sent: (string | Uint8Array)[] = []
    const openSocket: SocketOpener = async (url) => {
      opened.push(url)
      const messages = createAsyncQueue<string>()
      return {
        messages: messages.values,
        send: (data) => sent.push(data),
        close: (payload) => {
          if (!payload) return
          sent.push(payload)
          messages.push(
            JSON.stringify({ text: 'HELLO', start_time: 0, is_final: true })
          )
          messages.push('Done!')
        },
      }
    }
    const client = createSttClient({
      transport: { fetch: vi.fn(), openSocket },
    })

    const parts = await collect(
      client.transcribeLive({
        model: sherpa,
        audio: audio([0, 64]),
        sampleRate: 16_000,
        hasApiKey: false,
      })
    )

    expect(opened).toEqual(['ws://speech.lan:6006'])
    expect(sent.at(-1)).toBe('Done')
    expect(parts.filter((part) => part.type === 'final')).toMatchObject([
      { segment: { text: 'HELLO' } },
    ])
    expect(parts.at(-1)).toMatchObject({ type: 'finish' })
  })

  it('connects to Gemini Live and passes the secret and system prompt', async () => {
    let openedUrl = ''
    let openedHeaders: Record<string, string> | undefined
    const openSocket: SocketOpener = async (url, options) => {
      openedUrl = url
      openedHeaders = options?.headers
      const messages = createAsyncQueue<string>()
      return {
        messages: messages.values,
        send: () => {
          messages.push(
            JSON.stringify({
              serverContent: {
                modelTurn: { parts: [{ text: 'Code transcribed' }] },
                turnComplete: true,
              },
            })
          )
          messages.end()
        },
        close: () => messages.end(),
      }
    }

    const client = createSttClient({
      transport: { fetch: vi.fn(), openSocket },
    })

    const geminiModel = {
      provider: 'billing' as const,
      protocol: 'google' as const,
      modelId: 'google/gemini-3.5-transcribe-live',
      baseUrl: 'ws://localhost:3011/api/v1/live/google',
    }

    const parts = await collect(
      client.transcribeLive({
        model: geminiModel,
        audio: audio([1, 2]),
        sampleRate: 16_000,
        hasApiKey: true,
      })
    )

    // the key goes in a header only: a URL ends up in logs
    expect(openedUrl).toBe('ws://localhost:3011/api/v1/live/google')
    expect(openedUrl).not.toContain('key=')
    expect(openedHeaders).toMatchObject({
      'x-goog-api-key': 'tyco-secret:llm.billing',
    })
    expect(parts.filter((part) => part.type === 'final')).toMatchObject([
      { segment: { text: 'Code transcribed' } },
    ])
  })
})
