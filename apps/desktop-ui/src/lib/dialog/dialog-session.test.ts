import type { CaptureSource } from '@tyco/shared'
import { describe, expect, it } from 'vitest'

import { createAsyncQueue } from '../net/async-queue'
import type { CapturedAudioChunk } from '../stt/voice-capture'
import {
  createChannelPipe,
  createDialogSession,
  dialogSides,
  splitPcm16Channels,
  type DialogSessionDependencies,
  type DialogTranscribe,
} from './dialog-session'
import type { DialogSide, DialogTranscriptPart } from './dialog-transcript'

/** Interleaved PCM16 frames of `[microphone, computer]` sample pairs */
function stereo(frames: [number, number][]): Uint8Array {
  const view = new DataView(new ArrayBuffer(frames.length * 4))
  frames.forEach(([left, right], index) => {
    view.setInt16(index * 4, left, true)
    view.setInt16(index * 4 + 2, right, true)
  })
  return new Uint8Array(view.buffer)
}

function samples(data: Uint8Array): number[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  return Array.from({ length: data.byteLength / 2 }, (_, index) =>
    view.getInt16(index * 2, true)
  )
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A capture whose audio the test writes and a transcribe it scripts */
function harness(
  options: {
    channels?: number
    transcribe?: DialogTranscribe
    startError?: unknown
    stopError?: unknown
    terminalAudioError?: Error
    keepCaptureOnSttFailure?: boolean
    isPermanentError?: (error: unknown) => boolean
    sleep?: DialogSessionDependencies['sleep']
  } = {}
) {
  const audio = createAsyncQueue<CapturedAudioChunk>()
  const sources: CaptureSource[] = []
  const events: string[] = []
  const parts: [DialogSide, DialogTranscriptPart, number][] = []
  const errors: [
    unknown,
    { isFatal: boolean; side?: DialogSide; isRetrying?: boolean },
  ][] = []
  const heard = new Map<DialogSide, number[]>()
  const audioGaps: Parameters<
    NonNullable<DialogSessionDependencies['onAudioGap']>
  >[0][] = []
  const defaultTranscribe: DialogTranscribe = async function* ({
    side,
    audio: channelAudio,
  }) {
    for await (const chunk of channelAudio) {
      heard.set(side, [...(heard.get(side) ?? []), ...samples(chunk.data)])
      yield {
        type: 'final',
        segment: { text: `${side}`, startMs: 0, endMs: 10 },
      }
    }
  }
  const deps: DialogSessionDependencies = {
    capture: {
      async start(source) {
        sources.push(source)
        if (options.startError) throw options.startError
        return {
          sampleRate: 1000,
          channels: options.channels ?? 2,
          audio: audio.values,
          isSuperseded: () => false,
        }
      },
      async stop() {
        events.push('stop-capture')
        if (options.stopError) throw options.stopError
        if (options.terminalAudioError) audio.fail(options.terminalAudioError)
        else audio.end()
      },
    },
    transcribe: options.transcribe ?? defaultTranscribe,
    onStatus: (status) => events.push(`status:${status}`),
    onChannelStatus: (side, status) => events.push(`${side}:${status}`),
    onPart: (side, part, offsetMs) => parts.push([side, part, offsetMs]),
    onDraftLost: (side) => events.push(`${side}:draft-lost`),
    onAudioGap: (gap) => audioGaps.push(gap),
    onError: (error, failure) => errors.push([error, failure]),
    onCaptureAbandoned: () => events.push('abandoned'),
    onCaptureStopFailed: () => events.push('stop-failed'),
    keepCaptureOnSttFailure: () => options.keepCaptureOnSttFailure ?? false,
    isPermanentError: options.isPermanentError ?? (() => false),
    sleep: options.sleep ?? (async () => undefined),
    finishTimeoutMs: 1000,
  }
  return {
    session: createDialogSession(deps),
    audio,
    sources,
    events,
    parts,
    errors,
    heard,
    audioGaps,
  }
}

describe('splitPcm16Channels', () => {
  it('splits interleaved frames into a buffer per channel', () => {
    const [microphone, computer] = splitPcm16Channels(
      stereo([
        [1, -1],
        [2, -2],
      ]),
      2
    )
    expect(samples(microphone)).toEqual([1, 2])
    expect(samples(computer)).toEqual([-1, -2])
  })

  it('passes mono through and drops a partial frame', () => {
    const mono = new Uint8Array([1, 0, 2, 0])
    expect(splitPcm16Channels(mono, 1)).toEqual([mono])
    const [left] = splitPcm16Channels(new Uint8Array([1, 0, 2, 0, 3, 0]), 2)
    expect(samples(left)).toEqual([1])
  })

  it('names the sides of the channels', () => {
    expect(dialogSides(2)).toEqual(['me', 'remote'])
    expect(dialogSides(1)).toEqual(['remote'])
  })
})

describe('createChannelPipe', () => {
  it('keeps the rest for the next reader and counts what it dropped', async () => {
    const pipe = createChannelPipe(4)
    pipe.push(new Uint8Array([1, 1]))
    pipe.push(new Uint8Array([2, 2]))
    pipe.push(new Uint8Array([3, 3]))
    // the oldest chunk went over the limit
    expect(pipe.positionBytes).toBe(2)
    const first = new AbortController()
    for await (const chunk of pipe.reader(first.signal)) {
      expect(Array.from(chunk.data)).toEqual([2, 2])
      break
    }
    expect(pipe.positionBytes).toBe(4)
    pipe.end()
    const rest: number[][] = []
    for await (const chunk of pipe.reader(new AbortController().signal))
      rest.push(Array.from(chunk.data))
    expect(rest).toEqual([[3, 3]])
  })

  it('ends a connection at a gap and starts the next at the surviving byte position', async () => {
    const pipe = createChannelPipe(4)
    const offsets: number[] = []
    let gaps = 0
    const signal = new AbortController().signal
    const appendOffset = (offset: number) => offsets.push(offset)
    const reader = pipe
      .reader(signal, undefined, appendOffset, () => {
        gaps += 1
      })
      [Symbol.asyncIterator]()
    pipe.push(new Uint8Array([1, 1]))
    expect((await reader.next()).done).toBe(false)
    pipe.push(new Uint8Array([2, 2]))
    pipe.push(new Uint8Array([3, 3, 3, 3]))
    expect((await reader.next()).done).toBe(true)
    const next = pipe
      .reader(signal, undefined, appendOffset)
      [Symbol.asyncIterator]()
    expect((await next.next()).value?.data.byteLength).toBe(4)
    await next.return?.()
    expect(offsets).toEqual([0, 4])
    expect(gaps).toBe(1)
  })

  it('keeps only the newest complete samples from an oversized block', async () => {
    const dropped: number[] = []
    const pipe = createChannelPipe(4, (bytes) => dropped.push(bytes))
    pipe.push(Uint8Array.of(1, 0, 2, 0, 3, 0, 4, 0))
    pipe.end()
    const received: number[] = []
    for await (const chunk of pipe.reader(new AbortController().signal))
      received.push(...chunk.data)
    expect(received).toEqual([3, 0, 4, 0])
    expect(dropped).toEqual([4])
  })

  it('reports how much audio it dropped', () => {
    const dropped: number[] = []
    const pipe = createChannelPipe(4, (bytes) => dropped.push(bytes))
    pipe.push(new Uint8Array([1, 1]))
    pipe.push(new Uint8Array([2, 2]))
    expect(dropped).toEqual([])
    pipe.push(new Uint8Array([3, 3, 3, 3]))
    expect(dropped).toEqual([4])
  })
})

describe('createDialogSession', () => {
  it('keeps the recording running if the only STT channel fails', async () => {
    const test = harness({
      channels: 1,
      keepCaptureOnSttFailure: true,
      isPermanentError: () => true,
      transcribe: () => {
        throw new Error('Speech service offline')
      },
    })
    await test.session.start({ isMicrophoneEnabled: false })
    await flush()
    expect(test.session.status).toBe('running')
    expect(test.events).toContain('remote:failed')
    expect(test.events).not.toContain('stop-capture')
    await test.session.stop()
  })

  it('reports a native stop error without waiting indefinitely for a terminal audio event', async () => {
    const error = new Error('Audio stop deadline expired')
    const test = harness({ stopError: error })
    await test.session.start({ isMicrophoneEnabled: false })
    await test.session.stop()
    expect(test.session.status).toBe('failed')
    expect(test.events).toContain('stop-failed')
    expect(test.errors).toEqual([[error, { isFatal: true }]])
    test.audio.end()
  })

  it('releases capture when muting leaves only a failed channel', async () => {
    const { session, events } = harness({
      isPermanentError: () => true,
      transcribe: async function* ({ side, audio }) {
        if (side === 'remote') throw new Error('Speech service offline')
        for await (const chunk of audio) {
          yield {
            type: 'partial',
            text: String(chunk.data.byteLength),
            startMs: 0,
          }
        }
      },
    })
    await session.start({ isMicrophoneEnabled: true })
    await flush()
    expect(events).toContain('remote:failed')
    session.setMicrophoneMuted(true)
    await flush()
    expect(session.status).toBe('failed')
    expect(events).toContain('stop-capture')
  })

  it('reports a terminal capture error received during Stop', async () => {
    const error = new Error('Capture device disconnected')
    const test = harness({ terminalAudioError: error })
    await test.session.start({ isMicrophoneEnabled: true })
    await test.session.stop()
    expect(test.session.status).toBe('failed')
    expect(test.events).toContain('stop-failed')
    expect(test.errors).toEqual([[error, { isFatal: true }]])
  })

  it('reports a provider that fails while finalizing the transcript', async () => {
    const error = new Error('Speech service closed during finalization')
    const test = harness({
      channels: 1,
      transcribe: async function* ({ audio }) {
        for await (const chunk of audio) {
          yield {
            type: 'partial',
            text: String(chunk.data.byteLength),
            startMs: 0,
          }
        }
        throw error
      },
    })
    await test.session.start({ isMicrophoneEnabled: false })
    await test.session.stop()
    expect(test.session.status).toBe('failed')
    expect(test.events).not.toContain('stop-failed')
    expect(test.errors).toEqual([[error, { isFatal: true, side: 'remote' }]])
  })

  it('tells of a capture abandoned by a stop while it started', async () => {
    const { session, events } = harness()
    const starting = session.start({ isMicrophoneEnabled: true })
    const stopping = session.stop()
    await Promise.all([starting, stopping])
    expect(events).toContain('abandoned')
    expect(events).not.toContain('status:running')
  })

  it('records the dialog and hands each side its own channel', async () => {
    const test = harness()
    await test.session.start({ isMicrophoneEnabled: true })
    expect(test.sources).toEqual([
      { kind: 'dialog', isMicrophoneEnabled: true },
    ])
    expect(test.session.status).toBe('running')
    test.audio.push({
      data: stereo([
        [5, 7],
        [6, 8],
      ]),
    })
    await flush()
    expect(test.heard.get('me')).toEqual([5, 6])
    expect(test.heard.get('remote')).toEqual([7, 8])
    expect(test.parts.map(([side]) => side).sort()).toEqual(['me', 'remote'])
    await test.session.stop()
    expect(test.session.status).toBe('idle')
    expect(test.events).toContain('stop-capture')
    expect(test.errors).toEqual([])
  })

  it('transcribes the computer alone into the other side', async () => {
    const test = harness({ channels: 1 })
    await test.session.start({ isMicrophoneEnabled: false })
    test.audio.push({ data: new Uint8Array([9, 0]) })
    await flush()
    expect(test.heard.get('remote')).toEqual([9])
    expect(test.heard.has('me')).toBe(false)
    await test.session.stop()
  })

  it('reconnects a broken channel and shifts its times by the audio before', async () => {
    let connections = 0
    const test = harness({
      channels: 1,
      transcribe: async function* ({ audio }) {
        connections += 1
        const connection = connections
        for await (const chunk of audio) {
          void chunk
          yield {
            type: 'final',
            segment: { text: `c${connection}`, startMs: 0, endMs: 1 },
          }
          if (connection === 1) throw new Error('socket closed')
        }
      },
    })
    await test.session.start({ isMicrophoneEnabled: false })
    // a second of audio at 1 kHz
    test.audio.push({ data: new Uint8Array(2000) })
    await flush()
    test.audio.push({ data: new Uint8Array(2) })
    await flush()
    expect(connections).toBe(2)
    expect(test.parts.map(([, part, offset]) => [part.type, offset])).toEqual([
      ['final', 0],
      ['final', 1000],
    ])
    expect(test.audioGaps).toEqual([
      { side: 'remote', startMs: 1, endMs: 1000, isUnconfirmed: true },
    ])
    expect(test.events).toContain('remote:reconnecting')
    expect(test.events).toContain('remote:draft-lost')
    expect(test.session.status).toBe('running')
    await test.session.stop()
    expect(test.errors).toEqual([])
  })

  it('reports an exact interval when the capture queue skipped stereo audio', async () => {
    const test = harness()
    await test.session.start({ isMicrophoneEnabled: true })
    test.audio.push({ data: new Uint8Array(40), captureOffsetBytes: 80 })
    await flush()
    await test.session.stop()
    expect(test.audioGaps).toEqual([
      { side: 'me', startMs: 0, endMs: 20, isUnconfirmed: false },
      { side: 'remote', startMs: 0, endMs: 20, isUnconfirmed: false },
    ])
  })

  it('gives a channel up on a permanent error and keeps the other', async () => {
    const test = harness({
      isPermanentError: (error) => String(error).includes('401'),
      // eslint-disable-next-line require-yield
      transcribe: async function* ({ side, audio }) {
        if (side === 'me') throw new Error('401 unauthorized')
        for await (const chunk of audio) void chunk
      },
    })
    await test.session.start({ isMicrophoneEnabled: true })
    for (let index = 0; index < 10; index += 1) await flush()
    expect(test.events).toContain('me:failed')
    expect(test.errors[0][1]).toEqual({ isFatal: false, side: 'me' })
    expect(test.session.status).toBe('running')
    await test.session.stop()
  })

  it('keeps reconnecting a channel through transient failures and reports them once', async () => {
    let attempts = 0
    const test = harness({
      isPermanentError: () => false,
      sleep: () => new Promise((resolve) => setTimeout(resolve, 0)),
      // eslint-disable-next-line require-yield
      transcribe: async function* ({ side, audio }) {
        if (side === 'remote') {
          attempts += 1
          throw new Error('Network is unreachable')
        }
        for await (const chunk of audio) void chunk
      },
    })
    await test.session.start({ isMicrophoneEnabled: true })
    for (let index = 0; index < 40; index += 1) await flush()
    expect(attempts).toBeGreaterThan(10)
    expect(test.events).not.toContain('remote:failed')
    expect(test.events).toContain('remote:reconnecting')
    expect(test.errors).toHaveLength(1)
    expect(test.errors[0][1]).toEqual({
      isFatal: false,
      side: 'remote',
      isRetrying: true,
    })
    expect(test.session.status).toBe('running')
    await test.session.stop()
  })

  it('ends with a fatal error when the capture fails', async () => {
    const test = harness()
    await test.session.start({ isMicrophoneEnabled: true })
    test.audio.fail(new Error('microphone unplugged'))
    for (let index = 0; index < 5; index += 1) await flush()
    expect(test.session.status).toBe('failed')
    expect(test.errors).toEqual([
      [new Error('microphone unplugged'), { isFatal: true }],
    ])
  })

  it('reports a capture that could not start', async () => {
    const refusal = { code: 'captureBusy', message: 'busy' }
    const test = harness({ startError: refusal })
    await expect(
      test.session.start({ isMicrophoneEnabled: true })
    ).rejects.toBe(refusal)
    expect(test.session.status).toBe('failed')
  })

  it('mutes the microphone on the fly, disconnecting STT and setting muted status', async () => {
    const test = harness()
    await test.session.start({ isMicrophoneEnabled: true })
    test.audio.push({
      data: stereo([
        [1, 2],
        [3, 4],
      ]),
    })
    for (let index = 0; index < 5; index += 1) await flush()
    expect(test.events).toContain('me:live')

    test.session.setMicrophoneMuted(true)
    for (let index = 0; index < 5; index += 1) await flush()
    expect(test.events).toContain('me:muted')
    expect(test.events).toContain('me:draft-lost')

    // Audio arriving while muted is not delivered to me transcribe
    const countBefore = test.heard.get('me')?.length ?? 0
    test.audio.push({
      data: stereo([
        [5, 6],
        [7, 8],
      ]),
    })
    for (let index = 0; index < 5; index += 1) await flush()
    expect(test.heard.get('me')?.length).toBe(countBefore)

    // Remote side continues receiving audio
    expect(test.heard.get('remote')?.length).toBeGreaterThan(0)

    // Unmuting reconnects and resumes transcription for me
    test.session.setMicrophoneMuted(false)
    for (let index = 0; index < 5; index += 1) await flush()
    test.audio.push({
      data: stereo([
        [9, 10],
        [11, 12],
      ]),
    })
    for (let index = 0; index < 5; index += 1) await flush()
    expect(test.heard.get('me')?.length).toBeGreaterThan(countBefore)

    await test.session.stop()
  })

  it('starts with microphone muted and does not connect until unmuted', async () => {
    const test = harness()
    await test.session.start({
      isMicrophoneEnabled: true,
      isMicrophoneMuted: true,
    })
    for (let index = 0; index < 5; index += 1) await flush()
    expect(test.events).toContain('me:muted')
    expect(test.events).not.toContain('me:live')
    expect(test.events).toContain('remote:connecting')

    test.session.setMicrophoneMuted(false)
    for (let index = 0; index < 5; index += 1) await flush()
    test.audio.push({ data: stereo([[100, 200]]) })
    for (let index = 0; index < 5; index += 1) await flush()
    expect(test.events).toContain('me:live')
    expect(test.events).toContain('remote:live')

    await test.session.stop()
  })
})
