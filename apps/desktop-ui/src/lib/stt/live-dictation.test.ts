import type { AudioChunk, TranscriptPart } from '@bozonx/ai-kit'
import { describe, expect, it, vi } from 'vitest'

import { createAsyncQueue } from '../net/async-queue'
import { createLiveDictation } from './live-dictation'
import type { LiveTranscriptState } from './live-transcript'
import type { SttClient, SttLiveRequest } from './stt-client'
import type { VoiceCaptureControl } from './voice-capture'

const model = {
  provider: 'billing' as const,
  protocol: 'deepgram' as const,
  modelId: 'deepgram/nova-3',
  baseUrl: 'ws://localhost:3011/api/v1/stt/deepgram',
}

/** A microphone whose audio ends when stopped, and a provider driven by hand */
function setup(finishTimeoutMs?: number) {
  const audio = createAsyncQueue<AudioChunk>()
  let superseded = false
  const parts = createAsyncQueue<TranscriptPart>()
  const requests: SttLiveRequest[] = []
  const capture: VoiceCaptureControl = {
    start: vi.fn(async () => ({
      sampleRate: 16_000,
      channels: 1,
      audio: audio.values,
      isSuperseded: () => superseded,
    })),
    stop: vi.fn(async () => audio.end()),
    switchSource: vi.fn(async () => undefined),
  }
  const stt: SttClient = {
    transcribeLive: (request) => {
      requests.push(request)
      return parts.values
    },
  }
  const texts: LiveTranscriptState[] = []
  const onError = vi.fn()
  const dictation = createLiveDictation({ capture, stt, finishTimeoutMs })
  const start = () =>
    dictation.start({
      model,
      hasApiKey: true,
      onText: (state) => texts.push(state),
      onError,
    })
  const supersede = () => {
    superseded = true
  }
  return {
    audio,
    parts,
    requests,
    capture,
    stt,
    texts,
    onError,
    dictation,
    start,
    supersede,
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('createLiveDictation', () => {
  it('tells that another voice input took the microphone over', async () => {
    const t = setup()
    await t.start()
    t.parts.push({
      type: 'final',
      segment: { index: 0, startMs: 0, endMs: 900, text: 'Kept words' },
    })
    t.supersede()
    t.parts.end()
    await tick()
    expect(t.onError).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'superseded' })
    )
    expect(await t.dictation.finish()).toBe('Kept words')
  })

  it('shows the text as it is recognized and returns it when finished', async () => {
    const t = setup()
    await t.start()

    t.parts.push({ type: 'partial', text: 'hello', startMs: 0 })
    t.parts.push({
      type: 'final',
      segment: { index: 0, startMs: 0, endMs: 900, text: 'Hello world.' },
    })
    await tick()
    expect(t.texts.map((state) => state.draft)).toEqual(['hello', ''])

    const finished = t.dictation.finish()
    t.parts.push({ type: 'finish' })
    t.parts.end()

    expect(await finished).toBe('Hello world.')
    expect(t.capture.stop).toHaveBeenCalledOnce()
    expect(t.requests[0]).toMatchObject({ sampleRate: 16_000, hasApiKey: true })
    expect(t.onError).not.toHaveBeenCalled()
  })

  it('turns the microphone off on a provider failure and keeps the text', async () => {
    const t = setup()
    await t.start()

    t.parts.push({
      type: 'final',
      segment: { index: 0, startMs: 0, endMs: 900, text: 'Kept.' },
    })
    t.parts.push({
      type: 'error',
      kind: 'provider_unavailable',
      message: 'deepgram live session failed',
      recoverable: true,
    })
    await tick()

    expect(t.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'provider',
        details: 'deepgram live session failed',
      })
    )
    expect(t.capture.stop).toHaveBeenCalled()
    expect(await t.dictation.finish()).toBe('Kept.')
  })

  it('tells a microphone that did not start as such', async () => {
    const t = setup()
    vi.mocked(t.capture.start).mockRejectedValueOnce(
      new Error('No default input device found')
    )
    await expect(t.start()).rejects.toMatchObject({
      kind: 'microphone',
      details: 'No default input device found',
    })
  })

  it('tells the sound of the computer that could not be recorded as such', async () => {
    const t = setup()
    vi.mocked(t.capture.start).mockRejectedValueOnce(
      new Error('PipeWire did not answer in time')
    )
    await expect(
      t.dictation.start({
        source: { kind: 'systemMix' },
        model,
        hasApiKey: true,
        onText: () => undefined,
        onError: () => undefined,
      })
    ).rejects.toMatchObject({ kind: 'soundStart' })
  })

  it('tells a microphone lost while recording as such, not as the provider saw it', async () => {
    const t = setup()
    // a provider that reads the audio and fails in words of its own
    t.stt.transcribeLive = (request) =>
      (async function* () {
        try {
          for await (const chunk of request.audio) void chunk
        } catch {
          throw new Error('stream interrupted')
        }
        yield { type: 'partial' as const, text: 'never', startMs: 0 }
      })()
    await t.start()
    t.audio.fail(new Error('Audio input stream failed: unplugged'))
    await tick()
    await tick()
    expect(t.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'microphoneLost',
        details: 'Audio input stream failed: unplugged',
      })
    )
  })

  it('fails the finish when nothing was recognized before a failure', async () => {
    const t = setup()
    await t.start()

    t.parts.fail(new Error('Invalid credentials'))
    await tick()

    await expect(t.dictation.finish()).rejects.toThrow('Invalid credentials')
  })

  it('keeps the text when the provider never sends its last words', async () => {
    const t = setup(20)
    await t.start()

    t.parts.push({
      type: 'final',
      segment: { index: 0, startMs: 0, endMs: 900, text: 'Kept.' },
    })
    await tick()

    expect(await t.dictation.finish()).toBe('Kept.')
    expect(t.requests[0].signal?.aborted).toBe(true)
  })

  it('does not let a provider that ignores the abort block the next start', async () => {
    const t = setup()
    const dictation = createLiveDictation({
      capture: t.capture,
      // the parts never end, whatever the abort signal says
      stt: { transcribeLive: () => t.parts.values },
      cancelTimeoutMs: 10,
    })
    const request = {
      model,
      hasApiKey: true,
      onText: vi.fn(),
      onError: vi.fn(),
    }
    await dictation.start(request)
    await dictation.cancel()
    await dictation.start(request)
    expect(t.capture.start).toHaveBeenCalledTimes(2)
  })

  it('ignores late results from an aborted provider after a new start', async () => {
    const t = setup()
    const oldParts = t.parts
    const newParts = createAsyncQueue<TranscriptPart>()
    const onOldText = vi.fn()
    const onNewText = vi.fn()
    const transcribeLive = vi
      .fn<SttClient['transcribeLive']>()
      .mockReturnValueOnce(oldParts.values)
      .mockReturnValueOnce(newParts.values)
    const dictation = createLiveDictation({
      capture: t.capture,
      stt: { transcribeLive },
      cancelTimeoutMs: 5,
    })
    const request = { model, hasApiKey: true, onError: t.onError }
    await dictation.start({ ...request, onText: onOldText })
    await dictation.cancel()
    await dictation.start({ ...request, onText: onNewText })
    oldParts.push({ type: 'partial', text: 'Old speech', startMs: 0 })
    newParts.push({ type: 'partial', text: 'New speech', startMs: 0 })
    await tick()
    expect(onOldText).not.toHaveBeenCalled()
    const finishing = dictation.finish()
    newParts.end()
    await expect(finishing).resolves.toBe('New speech')
  })

  it('reports a native stop failure even when the provider closes successfully', async () => {
    const t = setup()
    vi.mocked(t.capture.stop).mockImplementation(async () => {
      t.parts.end()
      throw new Error('Voice capture stop deadline expired')
    })
    await t.start()
    await expect(t.dictation.finish()).rejects.toThrow(
      'Voice capture stop deadline expired'
    )
    expect(t.onError).toHaveBeenCalledOnce()
  })

  it('cancels quietly', async () => {
    const t = setup()
    await t.start()

    const cancelled = t.dictation.cancel()
    expect(t.requests[0].signal?.aborted).toBe(true)
    t.parts.fail(new Error('aborted'))
    await cancelled

    expect(t.capture.stop).toHaveBeenCalled()
    expect(t.onError).not.toHaveBeenCalled()
  })

  it('reports a provider that closes while the microphone is recording', async () => {
    const t = setup()
    await t.start()
    t.parts.end()
    await tick()

    expect(t.capture.stop).toHaveBeenCalledOnce()
    expect(t.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'closed',
        message: 'The speech recognition session closed while recording',
      })
    )
    await expect(t.dictation.finish()).rejects.toThrow('closed while recording')
  })

  it('reports a finish timeout when the provider never returned any text', async () => {
    const t = setup(20)
    await t.start()

    await expect(t.dictation.finish()).rejects.toThrow(
      'Timed out waiting for the speech recognition result'
    )
    expect(t.requests[0].signal?.aborted).toBe(true)
  })

  it('returns the text even when the microphone fails to stop', async () => {
    const t = setup(20)
    vi.mocked(t.capture.stop).mockRejectedValue(new Error('ipc'))
    await t.start()
    t.parts.push({
      type: 'final',
      segment: { index: 0, startMs: 0, endMs: 900, text: 'Kept.' },
    })
    await tick()

    expect(await t.dictation.finish()).toBe('Kept.')
  })

  it('bounds a stalled microphone stop and warns while keeping recognized text', async () => {
    const t = setup(20)
    await t.start()
    t.parts.push({ type: 'partial', text: 'Kept.', startMs: 0 })
    await tick()
    vi.mocked(t.capture.stop).mockImplementation(() => new Promise(() => {}))
    expect(await t.dictation.finish()).toBe('Kept.')
    expect(t.onError).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'timeout' })
    )
    expect(t.requests[0].signal?.aborted).toBe(true)
  })

  it('turns the microphone off when the transcription cannot start', async () => {
    const t = setup()
    const dictation = createLiveDictation({
      capture: t.capture,
      stt: {
        transcribeLive: () => {
          throw new Error('bad model')
        },
      },
    })

    await expect(
      dictation.start({
        model,
        hasApiKey: true,
        onText: () => {},
        onError: () => {},
      })
    ).rejects.toThrow('bad model')
    expect(t.capture.stop).toHaveBeenCalledOnce()
  })

  it('turns the microphone off when cancelled while it was starting', async () => {
    const t = setup()
    let started!: () => void
    vi.mocked(t.capture.start).mockImplementation(
      () =>
        new Promise((resolve) => {
          started = () =>
            resolve({
              sampleRate: 16_000,
              channels: 1,
              audio: t.audio.values,
              isSuperseded: () => false,
            })
        })
    )
    const starting = t.start()
    await tick()
    const cancelled = t.dictation.cancel()
    started()
    await starting
    await cancelled

    expect(t.requests).toHaveLength(0)
    expect(t.capture.stop).toHaveBeenCalled()
  })
})
