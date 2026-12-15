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
      deepgram: { modelId: 'nova-3', language: 'auto' },
      sherpaOnnx: { baseUrl: 'ws://speech.invalid:6006' },
      geminiLive: { modelId: 'gemini-3.5-transcribe-live' },
    },
  }
  let audio: DesktopChannel | undefined
  const sockets: DesktopChannel[] = []
  let nextSocketId = 8
  desktop.handle('start_voice_capture', ({ onAudio }) => {
    audio = onAudio
    sockets.length = 0
    return { sampleRate: 16000, channels, sessionId: 7 }
  })
  desktop.handle('stop_voice_capture', async () => {
    if (audio) await desktop.sendChannel(audio, { type: 'end' })
  })
  desktop.handle('open_socket', async ({ request, onEvent }) => {
    expect(request.url).toBe('ws://speech.invalid:6006')
    const id = nextSocketId++
    sockets.push(onEvent)
    await desktop.sendChannel(onEvent, { type: 'open' })
    return id
  })
  desktop.handle('send_socket_binary', () => undefined)
  desktop.handle('send_socket_text', () => undefined)
  desktop.handle('close_socket', () => undefined)
  desktop.handle('cancel_net_task', () => undefined)
  const connected = async (index = 0) => {
    await expect.poll(() => Boolean(audio && sockets[index])).toBe(true)
    return sockets[index]!
  }
  return {
    async partial(text: string) {
      const channel = await connected()
      await desktop.sendChannel(audio!, new Uint8Array(320))
      await desktop.sendChannel(channel, {
        type: 'message',
        data: JSON.stringify({ text, is_final: false }),
      })
    },
    async final(text: string, index: number) {
      const channel = await connected(index)
      await desktop.sendChannel(audio!, new Uint8Array(320 * channels))
      await desktop.sendChannel(channel, {
        type: 'message',
        data: JSON.stringify({ text, is_final: true }),
      })
    },
    async confirmStop() {
      await expect
        .poll(() => desktop.callsOf('stop_voice_capture'))
        .toContainEqual({ sessionId: 7 })
      for (const channel of sockets)
        await desktop.sendChannel(channel, { type: 'message', data: 'Done!' })
    },
    async finish(text: string) {
      const channel = await connected()
      await expect
        .poll(() => desktop.callsOf('stop_voice_capture'))
        .toContainEqual({ sessionId: 7 })
      await desktop.sendChannel(channel, {
        type: 'message',
        data: JSON.stringify({ text, is_final: true }),
      })
      await desktop.sendChannel(channel, { type: 'message', data: 'Done!' })
    },
    async fail() {
      const channel = await connected()
      await desktop.sendChannel(channel, {
        type: 'error',
        message: 'Speech server disconnected',
      })
    },
  }
}
