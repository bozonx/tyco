import { expect } from '@playwright/test'
import type { DesktopChannel } from '@tyco/shared'

import type { FakeDesktop } from './fake-desktop'

/**
 * Native PCM capture and its Sherpa sockets controlled independently by the
 * test.
 */
export function installVoice(desktop: FakeDesktop, channels = 1) {
  desktop.userConfig.stt = {
    provider: 'sherpaOnnx',
    correctionMode: 'off',
    isVoiceInputHoldEnabled: false,
    isVoiceCommandsHoldEnabled: false,
    isStylingBarEnabled: false,
    isStylingBarDirectInsertEnabled: false,
    providers: {
      billing: { modelId: '', language: 'auto', models: [] },
      sherpaOnnx: { baseUrl: 'ws://speech.invalid:6006' },
    },
  }
  let audio: DesktopChannel | undefined
  const sockets: Array<{ id: number; channel: DesktopChannel }> = []
  const samples = new Map<number, Set<number>>()
  const tailMarker = 0.125
  let nextSocketId = 8
  desktop.handle('start_voice_capture', ({ onAudio }) => {
    audio = onAudio
    sockets.length = 0
    samples.clear()
    return { sampleRate: 16000, channels, sessionId: 7 }
  })
  desktop.handle('stop_voice_capture', async () => {
    if (!audio) return
    const tail = new Uint8Array(320 * channels)
    const view = new DataView(tail.buffer)
    for (let offset = 0; offset < tail.length; offset += 2)
      view.setInt16(offset, tailMarker * 32768, true)
    await desktop.sendChannel(audio, tail)
    await desktop.sendChannel(audio, { type: 'end' })
  })
  desktop.handle('open_socket', async ({ request, onEvent }) => {
    expect(request.url).toBe('ws://speech.invalid:6006')
    const id = nextSocketId++
    sockets.push({ id, channel: onEvent })
    await desktop.sendChannel(onEvent, { type: 'open' })
    return id
  })
  desktop.handle('send_socket_binary', ({ bytes, meta }) => {
    expect(bytes.byteLength % 4).toBe(0)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const seen = samples.get(meta.id) ?? new Set<number>()
    for (let offset = 0; offset < view.byteLength; offset += 4)
      seen.add(view.getFloat32(offset, true))
    samples.set(meta.id, seen)
  })
  desktop.handle('send_socket_text', () => undefined)
  desktop.handle('close_socket', () => undefined)
  desktop.handle('cancel_net_task', () => undefined)
  const connected = async (index = 0) => {
    await expect.poll(() => Boolean(audio && sockets[index])).toBe(true)
    return sockets[index]!
  }
  const sendAudio = async (index: number) => {
    const marker = index === 0 ? 0.25 : -0.5
    const chunk = new Uint8Array(320 * channels)
    const view = new DataView(chunk.buffer)
    for (let offset = index * 2; offset < chunk.length; offset += channels * 2)
      view.setInt16(offset, marker * 32768, true)
    await desktop.sendChannel(audio!, chunk)
    await expect
      .poll(() => samples.get(sockets[index].id)?.has(marker))
      .toBe(true)
    for (const [socketIndex, socket] of sockets.entries()) {
      if (socketIndex !== index)
        expect(samples.get(socket.id)?.has(marker) ?? false).toBe(false)
    }
  }
  const expectTail = async (id: number) => {
    await expect.poll(() => samples.get(id)?.has(tailMarker)).toBe(true)
  }
  return {
    async partial(text: string) {
      const channel = await connected()
      await sendAudio(0)
      await desktop.sendChannel(channel.channel, {
        type: 'message',
        data: JSON.stringify({ text, is_final: false }),
      })
    },
    async final(text: string, index: number) {
      const channel = await connected(index)
      await sendAudio(index)
      await desktop.sendChannel(channel.channel, {
        type: 'message',
        data: JSON.stringify({ text, is_final: true }),
      })
    },
    async confirmStop() {
      await expect
        .poll(() => desktop.callsOf('stop_voice_capture'))
        .toContainEqual({ sessionId: 7 })
      for (const channel of sockets) {
        await expectTail(channel.id)
        await desktop.sendChannel(channel.channel, {
          type: 'message',
          data: 'Done!',
        })
      }
    },
    async finish(text: string) {
      const channel = await connected()
      await expect
        .poll(() => desktop.callsOf('stop_voice_capture'))
        .toContainEqual({ sessionId: 7 })
      await expectTail(channel.id)
      await desktop.sendChannel(channel.channel, {
        type: 'message',
        data: JSON.stringify({ text, is_final: true }),
      })
      await desktop.sendChannel(channel.channel, {
        type: 'message',
        data: 'Done!',
      })
    },
    async fail() {
      const channel = await connected()
      await desktop.sendChannel(channel.channel, {
        type: 'error',
        message: 'Speech server disconnected',
      })
    },
  }
}
