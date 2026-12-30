import { describe, expect, it, vi } from 'vitest'

import { createFakeNetIpc } from '../net/fake-net-ipc'
import {
  buildMicrophoneOptions,
  createMicrophoneTester,
  listInputDevices,
} from './input-devices'

describe('input-devices', () => {
  it('lists input devices via IPC', async () => {
    const fake = createFakeNetIpc({
      list_input_devices: () => [
        { id: 'USB Mic', label: 'USB Mic', isDefault: true },
      ],
    })
    await expect(listInputDevices(fake.ipc)).resolves.toEqual([
      { id: 'USB Mic', label: 'USB Mic', isDefault: true },
    ])
  })

  it('builds options with system default first and keeps disconnected selected mic', () => {
    const options = buildMicrophoneOptions({
      devices: [
        { id: 'Built-in', label: 'Built-in', isDefault: true },
        { id: 'Webcam', label: 'Webcam', isDefault: false },
      ],
      selectedId: 'USB Mic',
      systemDefaultLabel: 'System default',
      defaultTagLabel: 'default',
      unavailableTagLabel: 'not connected',
    })
    expect(options).toEqual([
      { id: '', name: 'System default' },
      { id: 'Built-in', name: 'Built-in (default)' },
      { id: 'Webcam', name: 'Webcam' },
      { id: 'USB Mic', name: 'USB Mic (not connected)' },
    ])
  })

  it('names a disconnected saved mic by the label it was chosen with', () => {
    const options = buildMicrophoneOptions({
      devices: [],
      selectedId: '{0.0.1.00000000}.{4e3c6b1a}',
      selectedLabel: 'Microphone (USB Audio)',
      systemDefaultLabel: 'System default',
      defaultTagLabel: 'default',
      unavailableTagLabel: 'not connected',
    })
    expect(options.at(-1)).toEqual({
      id: '{0.0.1.00000000}.{4e3c6b1a}',
      name: 'Microphone (USB Audio) (not connected)',
    })
  })

  it('starts and stops microphone test capture and reacts to supersede/error', async () => {
    const fake = createFakeNetIpc({
      start_voice_capture: () => ({
        sampleRate: 16_000,
        channels: 1,
        sessionId: 42,
      }),
    })
    const onStopped = vi.fn()
    const onError = vi.fn()
    const tester = createMicrophoneTester({ ipc: fake.ipc, onStopped, onError })

    await tester.start('USB Mic')
    expect(fake.callsOf('start_voice_capture')[0]?.args).toMatchObject({
      source: { kind: 'microphoneTest' },
      microphoneId: 'USB Mic',
    })

    // Audio chunks are ignored quietly while meter listens to events
    fake.emit(new Uint8Array([1, 2, 3, 4]).buffer)
    expect(onStopped).not.toHaveBeenCalled()

    fake.emit({ type: 'superseded' })
    expect(onStopped).toHaveBeenCalledTimes(1)

    await tester.start()
    await tester.stop()
    expect(fake.callsOf('stop_voice_capture')).toEqual([
      expect.objectContaining({ args: { sessionId: 42 } }),
    ])

    await tester.start()
    fake.emit({ type: 'error', message: 'Device disconnected' })
    expect(onError).toHaveBeenCalledWith('Device disconnected')
    expect(onStopped).toHaveBeenCalledTimes(2)
  })
  it('stops a late microphone test after cancellation, including a rejected cleanup', async () => {
    let finishOpening: () => void = () => undefined
    const opened = new Promise((resolve) => {
      finishOpening = () =>
        resolve({ sampleRate: 16_000, channels: 1, sessionId: 42 })
    })
    const fake = createFakeNetIpc({
      start_voice_capture: () => opened,
      stop_voice_capture: () => {
        throw new Error('Device disconnected during cleanup')
      },
    })
    const tester = createMicrophoneTester({
      ipc: fake.ipc,
      onStopped: vi.fn(),
      onError: vi.fn(),
    })

    const start = tester.start()
    await vi.waitFor(() =>
      expect(fake.callsOf('start_voice_capture')).toHaveLength(1)
    )
    await tester.stop()
    finishOpening()
    await start
    expect(fake.callsOf('stop_voice_capture').map((call) => call.args)).toEqual(
      [{ sessionId: 42 }]
    )
  })
})
