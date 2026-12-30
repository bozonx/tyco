import type { AudioChunk } from '@bozonx/ai-kit'
import {
  type CaptureFailureKind,
  type CaptureSource,
  type VoiceCaptureEvent,
} from '@tyco/shared'

import { createAsyncQueue } from '../net/async-queue'
import { errorMessage, isArrayBuffer, type NetIpc } from '../net/net-ipc'
import { DictationError, type DictationErrorKind } from './dictation-error'

/** How each failure of a running capture is told to the user */
const FAILURE_KINDS: Record<CaptureFailureKind, DictationErrorKind> = {
  microphone: 'microphoneLost',
  playback: 'soundLost',
  backlog: 'overflow',
}

/** Whether `source` records the microphone alone, see `CaptureSource` */
export function isMicrophoneSource(source: CaptureSource | undefined): boolean {
  return !source || source.kind === 'microphone'
}

/** What a playback source reports while it records */
export interface CaptureSourceHandlers {
  /** Its application plays nothing yet, or has started to */
  onWaiting?: (isWaiting: boolean) => void
  /** Its application quit: capture waits for the same `source` */
  onSourceLost?: (source: CaptureSource) => void
  /** The recording to a file stopped; the capture goes on */
  onRecordingFailed?: (message: string) => void
  onRecordingGap?: () => void
  onPlaybackPartial?: () => void
  onMicrophoneFailed?: (message: string) => void
  /** The microphone that failed records again by itself */
  onMicrophoneRestored?: () => void
  /**
   * The microphone delivers nothing but digital silence: likely muted in
   * hardware or blocked by the system's privacy settings
   */
  onInputSilent?: () => void
}

export interface VoiceCaptureOptions {
  onPlaybackPartial?: () => void
  /** For captures started without an `onInputSilent` handler of their own */
  onInputSilent?: () => void
}

export interface CapturedAudioChunk extends AudioChunk {
  /** Byte position in the original interleaved PCM, before any IPC queue drops. */
  captureOffsetBytes?: number
}

export interface VoiceCapture {
  /** Rate of the PCM16 audio, in hertz */
  sampleRate: number
  /**
   * Interleaved channels of `audio`: 2 for a dialog with the microphone (the
   * microphone, then the computer sound), else 1
   */
  channels: number
  /** Ends once the microphone is stopped and its last chunk delivered */
  audio: AsyncIterable<CapturedAudioChunk>
  /** Whether `audio` ended because a newer capture took the microphone */
  isSuperseded: () => boolean
  /**
   * The file name of the recording of a dialog in the history, when one was
   * asked for
   */
  recordingFile?: string
}

export interface VoiceCaptureControl {
  /** Records `source`, the microphone by default */
  start: (
    source?: CaptureSource,
    handlers?: CaptureSourceHandlers,
    microphoneId?: string,
    /** Also records a dialog to a new file in `dialogs/recordings/<dialogId>/` */
    isRecorded?: boolean,
    /** The dialog id owning the recording folder when `isRecorded` is true */
    dialogId?: string,
    /** Whether the microphone channel starts muted in a stereo dialog */
    isMicrophoneMuted?: boolean
  ) => Promise<VoiceCapture>
  /** Records another playback source in the running capture */
  switchSource: (source: CaptureSource) => Promise<void>
  /** Mutes or unmutes the microphone channel of the running capture */
  setMicrophoneMuted?: (isMuted: boolean) => Promise<void>
  /** Resolves once the microphone is off; `audio` then drains and ends */
  stop: () => Promise<void>
}

/** The microphone in Rust, streamed as it records; see `services/voice.rs`. */
export function createVoiceCaptureControl(
  ipc: NetIpc,
  options: VoiceCaptureOptions = {}
): VoiceCaptureControl {
  // the microphone is shared by the windows: a stop names the capture it ends,
  // so a late one leaves a capture started since, here or in another window
  let sessionId: number | undefined
  let startGeneration = 0

  return {
    async start(
      source,
      handlers = {},
      microphoneId,
      isRecorded,
      dialogId,
      isMicrophoneMuted
    ) {
      const run = ++startGeneration
      let overflowed = false
      let superseded = false
      let ended = false
      let captureSessionId: number | undefined
      let nextCaptureOffset = 0
      const isDialog = source?.kind === 'dialog'
      const queue = createAsyncQueue<CapturedAudioChunk>({
        // A dialog drops its oldest audio instead: its call recording goes
        // on, and the byte offsets tell the dialog what its providers missed.
        dropOldest: isDialog,
        // the bytes are the limit, not the number of chunks
        maxCount: Number.MAX_SAFE_INTEGER,
        maxBytes: 4 * 1024 * 1024,
        sizeOf: (chunk) => chunk.data.byteLength,
        // only a dictation overflows: the provider fell behind, it is stopped
        onOverflow: () => {
          overflowed = true
          if (captureSessionId !== undefined)
            void ipc
              .invoke('stop_voice_capture', { sessionId: captureSessionId })
              .catch(() => undefined)
        },
      })
      const clearSessionId = () => {
        ended = true
        if (captureSessionId !== undefined && sessionId === captureSessionId)
          sessionId = undefined
      }
      const onMessage = (message: unknown) => {
        if (isArrayBuffer(message)) {
          const data = new Uint8Array(message)
          if (isDialog) {
            queue.push({ data, captureOffsetBytes: nextCaptureOffset })
            nextCaptureOffset += data.byteLength
          } else queue.push({ data })
          return
        }
        const event = message as VoiceCaptureEvent
        if (event.type === 'sourceStatus') handlers.onWaiting?.(event.isWaiting)
        else if (event.type === 'sourceLost')
          handlers.onSourceLost?.(event.source)
        else if (event.type === 'recordingFailed')
          handlers.onRecordingFailed?.(event.message)
        else if (event.type === 'playbackPartial')
          (handlers.onPlaybackPartial ?? options.onPlaybackPartial)?.()
        else if (event.type === 'recordingGap') handlers.onRecordingGap?.()
        else if (event.type === 'microphoneFailed')
          handlers.onMicrophoneFailed?.(event.message)
        else if (event.type === 'microphoneRestored')
          handlers.onMicrophoneRestored?.()
        else if (event.type === 'inputSilent')
          (handlers.onInputSilent ?? options.onInputSilent)?.()
        else if (event.type === 'end') {
          clearSessionId()
          queue.end()
        } else if (event.type === 'superseded') {
          // the audio before it is complete: it ends as usual
          superseded = true
          clearSessionId()
          queue.end()
        } else if (event.type === 'error') {
          clearSessionId()
          queue.fail(
            new DictationError(
              FAILURE_KINDS[event.kind],
              event.message,
              event.message
            )
          )
        }
      }

      try {
        const trimmedMic = microphoneId?.trim()
        const started = await ipc.invoke('start_voice_capture', {
          onAudio: ipc.createChannel(onMessage),
          ...(source && { source }),
          ...(trimmedMic && { microphoneId: trimmedMic }),
          ...(isRecorded && { isRecorded }),
          ...(isRecorded && dialogId && { dialogId }),
          ...(isMicrophoneMuted !== undefined && { isMicrophoneMuted }),
        })
        captureSessionId = started.sessionId
        if (run !== startGeneration) {
          // stop() or a newer start() ran while start_voice_capture was in flight.
          await ipc
            .invoke('stop_voice_capture', { sessionId: captureSessionId })
            .catch(() => undefined)
        } else if (overflowed) {
          await ipc
            .invoke('stop_voice_capture', { sessionId: captureSessionId })
            .catch(() => undefined)
        } else if (!ended) {
          sessionId = captureSessionId
        }
        const { sampleRate } = started
        return {
          sampleRate,
          channels: started.channels,
          audio: (async function* () {
            try {
              yield* queue.values
            } catch (error) {
              throw overflowed
                ? new DictationError(
                    'overflow',
                    'The speech service fell behind the recording'
                  )
                : error
            }
          })(),
          isSuperseded: () => superseded,
          ...(started.recordingFile && {
            recordingFile: started.recordingFile,
          }),
        }
      } catch (error) {
        throw new Error(errorMessage(error), { cause: error })
      }
    },

    async switchSource(source) {
      if (sessionId === undefined)
        throw new Error('No capture is running to switch')
      try {
        await ipc.invoke('switch_capture_source', { sessionId, source })
      } catch (error) {
        throw new Error(errorMessage(error), { cause: error })
      }
    },

    async setMicrophoneMuted(isMuted) {
      if (sessionId === undefined)
        throw new Error('No running microphone capture')
      try {
        await ipc.invoke('set_capture_microphone_muted', { sessionId, isMuted })
      } catch (error) {
        throw new Error(errorMessage(error), { cause: error })
      }
    },

    async stop() {
      startGeneration += 1
      try {
        // nothing started here: there is nothing of ours to stop
        if (sessionId === undefined) return
        const id = sessionId
        await ipc.invoke('stop_voice_capture', { sessionId: id })
        if (sessionId === id) sessionId = undefined
      } catch (error) {
        throw new Error(errorMessage(error), { cause: error })
      }
    },
  }
}
