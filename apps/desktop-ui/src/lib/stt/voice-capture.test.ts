import type { AudioChunk } from '@bozonx/ai-kit'
import { describe, expect, it } from 'vitest'

import { createFakeNetIpc } from '../net/fake-net-ipc'
import { createVoiceCaptureControl } from './voice-capture'

async function collect(audio: AsyncIterable<AudioChunk>) {
  const result: number[][] = []
  for await (const chunk of audio) result.push([...chunk.data])
  return result
}

const pcm = (...values: number[]) => new Uint8Array(values).buffer

describe('createVoiceCaptureControl', () => {
  it('delivers raw chunks in order and ends with the capture', async () => {
    const fake = createFakeNetIpc({
      ['start_voice_capture']: () => ({
        sampleRate: 16_000,
        channels: 1,
        sessionId: 7,
      }),
    })
    const control = createVoiceCaptureControl(fake.ipc)

    const capture = await control.start()
    fake.emit(pcm(1, 2))
    fake.emit(pcm(3, 4))
    await control.stop()
    fake.emit({ type: 'end' })

    expect(capture.sampleRate).toBe(16_000)
    expect(await collect(capture.audio)).toEqual([
      [1, 2],
      [3, 4],
    ])
    expect(fake.callsOf('stop_voice_capture')).toEqual([
      expect.objectContaining({ args: { sessionId: 7 } }),
    ])
  })

  it('asks for a recording and tells when it fails', async () => {
    const fake = createFakeNetIpc({
      ['start_voice_capture']: () => ({
        sampleRate: 16_000,
        channels: 2,
        sessionId: 3,
        recordingFile: '2026-11-21 10-00-00 a1b2c3.opus',
      }),
    })
    const failures: string[] = []
    const control = createVoiceCaptureControl(fake.ipc)

    const capture = await control.start(
      { kind: 'dialog', isMicrophoneEnabled: true },
      { onRecordingFailed: (message) => failures.push(message) },
      undefined,
      true
    )
    fake.emit({ type: 'recordingFailed', message: 'disk full' })

    expect(capture.recordingFile).toBe('2026-11-21 10-00-00 a1b2c3.opus')
    expect(failures).toEqual(['disk full'])
    expect(fake.callsOf('start_voice_capture')[0].args).toMatchObject({
      isRecorded: true,
    })
  })

  it('stops only the capture it started', async () => {
    let nextId = 1
    const fake = createFakeNetIpc({
      ['start_voice_capture']: () => ({
        sampleRate: 16_000,
        channels: 1,
        sessionId: nextId++,
      }),
    })
    const control = createVoiceCaptureControl(fake.ipc)

    await control.start()
    await control.start()
    await control.stop()

    expect(fake.callsOf('stop_voice_capture').map((call) => call.args)).toEqual(
      [{ sessionId: 2 }]
    )
  })

  it('ends the audio as usual when a newer capture takes the microphone', async () => {
    const fake = createFakeNetIpc({
      ['start_voice_capture']: () => ({
        sampleRate: 16_000,
        channels: 1,
        sessionId: 7,
      }),
    })
    const capture = await createVoiceCaptureControl(fake.ipc).start()
    fake.emit(pcm(1, 2))
    fake.emit({ type: 'superseded' })

    expect(await collect(capture.audio)).toEqual([[1, 2]])
    expect(capture.isSuperseded()).toBe(true)
  })

  it('does not stop a capture it never started', async () => {
    const fake = createFakeNetIpc({})

    await createVoiceCaptureControl(fake.ipc).stop()

    expect(fake.callsOf('stop_voice_capture')).toHaveLength(0)
  })

  it('fails the audio when the microphone fails', async () => {
    const fake = createFakeNetIpc({
      ['start_voice_capture']: () => ({
        sampleRate: 16_000,
        channels: 1,
        sessionId: 7,
      }),
    })

    const capture = await createVoiceCaptureControl(fake.ipc).start()
    fake.emit(pcm(1, 2))
    fake.emit({
      type: 'error',
      message: 'Audio input stream failed',
      kind: 'microphone',
    })

    await expect(collect(capture.audio)).rejects.toThrow(
      'Audio input stream failed'
    )
  })

  it.each([
    ['microphone', 'microphoneLost'],
    ['playback', 'soundLost'],
    ['backlog', 'overflow'],
  ] as const)('tells a %s failure as %s', async (kind, expected) => {
    const fake = createFakeNetIpc({
      ['start_voice_capture']: () => ({
        sampleRate: 16_000,
        channels: 1,
        sessionId: 7,
      }),
    })

    const capture = await createVoiceCaptureControl(fake.ipc).start({
      kind: 'systemMix',
    })
    fake.emit({ type: 'error', message: 'failed', kind })

    await expect(collect(capture.audio)).rejects.toMatchObject({
      kind: expected,
    })
  })

  it('tells about a silent microphone and its return', async () => {
    const fake = createFakeNetIpc({
      ['start_voice_capture']: () => ({
        sampleRate: 16_000,
        channels: 2,
        sessionId: 7,
      }),
    })
    const seen: string[] = []
    const control = createVoiceCaptureControl(fake.ipc, {
      onInputSilent: () => seen.push('default silent'),
    })

    await control.start()
    fake.emit({ type: 'inputSilent' })
    await control.start(
      { kind: 'dialog', isMicrophoneEnabled: true },
      {
        onInputSilent: () => seen.push('silent'),
        onMicrophoneRestored: () => seen.push('restored'),
      }
    )
    fake.emit({ type: 'inputSilent' })
    fake.emit({ type: 'microphoneRestored' })

    expect(seen).toEqual(['default silent', 'silent', 'restored'])
  })

  it('routes dialog microphone controls and reports recording gaps separately', async () => {
    const fake = createFakeNetIpc({
      start_voice_capture: () => ({
        sampleRate: 16_000,
        channels: 2,
        sessionId: 7,
      }),
      set_capture_microphone_muted: ({ args }) => {
        if (args?.isMuted === false)
          throw 'The selected microphone is unavailable'
      },
    })
    const control = createVoiceCaptureControl(fake.ipc)
    const events: string[] = []

    await expect(control.setMicrophoneMuted?.(true)).rejects.toThrow(
      'No running microphone'
    )
    const capture = await control.start(
      { kind: 'dialog', isMicrophoneEnabled: true },
      {
        onRecordingGap: () => events.push('gap'),
        onMicrophoneFailed: (message) => events.push(message),
      }
    )
    await control.setMicrophoneMuted?.(true)
    await expect(control.setMicrophoneMuted?.(false)).rejects.toThrow(
      'The selected microphone is unavailable'
    )
    fake.emit({ type: 'recordingGap' })
    fake.emit({ type: 'microphoneFailed', message: 'Microphone unplugged' })
    fake.emit(pcm(1, 2, 3, 4))
    fake.emit({ type: 'end' })

    expect(
      fake.callsOf('set_capture_microphone_muted').map((call) => call.args)
    ).toEqual([
      { sessionId: 7, isMuted: true },
      { sessionId: 7, isMuted: false },
    ])
    expect(events).toEqual(['gap', 'Microphone unplugged'])
    expect(await collect(capture.audio)).toEqual([[1, 2, 3, 4]])
  })

  it('reports a partially available playback source while audio continues', async () => {
    const fake = createFakeNetIpc({
      start_voice_capture: () => ({
        sampleRate: 16_000,
        channels: 1,
        sessionId: 7,
      }),
    })
    const notices: string[] = []
    const control = createVoiceCaptureControl(fake.ipc, {
      onPlaybackPartial: () => notices.push('partial'),
    })
    const capture = await control.start({ kind: 'systemMix' })
    fake.emit({ type: 'playbackPartial' })
    fake.emit(pcm(1, 2))
    fake.emit({ type: 'end' })
    expect(notices).toEqual(['partial'])
    expect(await collect(capture.audio)).toEqual([[1, 2]])
  })

  it('cleans up a capture cancelled before its native reply', async () => {
    let finishOpening: () => void = () => undefined
    const opened = new Promise((resolve) => {
      finishOpening = () =>
        resolve({ sampleRate: 16_000, channels: 1, sessionId: 7 })
    })
    const fake = createFakeNetIpc({
      start_voice_capture: () => opened,
      stop_voice_capture: () => {
        throw new Error('The capture already ended')
      },
    })
    const control = createVoiceCaptureControl(fake.ipc)
    const start = control.start()
    await control.stop()
    finishOpening()
    await start
    await control.stop()
    expect(fake.callsOf('stop_voice_capture').map((call) => call.args)).toEqual(
      [{ sessionId: 7 }]
    )
  })

  it('reports a microphone that cannot be opened', async () => {
    const fake = createFakeNetIpc({
      ['start_voice_capture']: () => {
        throw 'No default input device found'
      },
    })

    await expect(createVoiceCaptureControl(fake.ipc).start()).rejects.toThrow(
      'No default input device found'
    )
  })
})

it('bounds incoming audio and stops the overflowing capture before its id arrives', async () => {
  const fake = createFakeNetIpc({
    stop_voice_capture: () => {
      throw new Error('The overflowing capture already ended')
    },
    ['start_voice_capture']: () => {
      fake.emit(new Uint8Array(4 * 1024 * 1024 + 1).buffer)
      return { sampleRate: 16000, sessionId: 7 }
    },
  })
  const capture = await createVoiceCaptureControl(fake.ipc).start()
  await expect(collect(capture.audio)).rejects.toMatchObject({
    kind: 'overflow',
  })
  expect(fake.callsOf('stop_voice_capture').map((call) => call.args)).toEqual([
    { sessionId: 7 },
  ])
})

it('keeps a newer capture running when an old audio queue overflows', async () => {
  let nextId = 1
  const channels: ((message: unknown) => void)[] = []
  const fake = createFakeNetIpc({
    stop_voice_capture: () => {
      throw new Error('The overflowing capture already ended')
    },
    ['start_voice_capture']: () => {
      return { sampleRate: 16000, sessionId: nextId++ }
    },
  })
  const createChannel = fake.ipc.createChannel
  fake.ipc.createChannel = (callback) => {
    channels.push(callback)
    return createChannel(callback)
  }
  const control = createVoiceCaptureControl(fake.ipc)
  await control.start()
  await control.start()
  channels[0](new Uint8Array(4 * 1024 * 1024 + 1).buffer)
  expect(fake.callsOf('stop_voice_capture').map((call) => call.args)).toEqual([
    { sessionId: 1 },
  ])
})

describe('playback sources', () => {
  it('records a playback source and reports its waits and loss', async () => {
    const fake = createFakeNetIpc({
      ['start_voice_capture']: () => ({ sampleRate: 16_000, sessionId: 3 }),
      ['switch_capture_source']: () => undefined,
    })
    const control = createVoiceCaptureControl(fake.ipc)
    const waits: boolean[] = []
    const lost: unknown[] = []

    await control.start(
      { kind: 'application', appId: 'telegram-desktop' },
      {
        onWaiting: (isWaiting) => waits.push(isWaiting),
        onSourceLost: (source) => lost.push(source),
      }
    )
    fake.emit({ type: 'sourceStatus', isWaiting: true })
    fake.emit({ type: 'sourceLost', source: { kind: 'systemMix' } })
    await control.switchSource({ kind: 'systemMix' })

    expect(fake.callsOf('start_voice_capture')[0]).toEqual(
      expect.objectContaining({
        args: expect.objectContaining({
          source: { kind: 'application', appId: 'telegram-desktop' },
        }),
      })
    )
    expect(waits).toEqual([true])
    expect(lost).toEqual([{ kind: 'systemMix' }])
    expect(fake.callsOf('switch_capture_source')).toEqual([
      expect.objectContaining({
        args: { sessionId: 3, source: { kind: 'systemMix' } },
      }),
    ])
  })
})
