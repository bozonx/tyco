import type { TranscriptPart } from '@bozonx/ai-kit'

import {
  applyTranscriptPart,
  createLiveTranscriptState,
  type LiveTranscriptState,
  liveTranscriptText,
} from './live-transcript'
import type { SttClient } from './stt-client'
import type { SttModel } from './stt-config'
import type { CaptureSource } from '@tyco/shared'
import {
  type CaptureSourceHandlers,
  isMicrophoneSource,
  type VoiceCaptureControl,
} from './voice-capture'
import { asDictationError, DictationError } from './dictation-error'

/** How long the provider may take for its last words once the audio ends */
const FINISH_TIMEOUT_MS = 10_000
/**
 * How long an aborted session may take to wind down. A provider stream that
 * ignores the abort must not block every later dictation.
 */
const CANCEL_TIMEOUT_MS = 5_000

/** Waits for `promise`, but no longer than `ms` */
async function settleWithin(
  promise: Promise<unknown> | undefined,
  ms: number
): Promise<void> {
  if (!promise) return
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    promise.catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms)
    }),
  ])
  clearTimeout(timer)
}

export interface LiveDictationDependencies {
  capture: VoiceCaptureControl
  stt: SttClient
  finishTimeoutMs?: number
  cancelTimeoutMs?: number
}

export interface LiveDictationStart extends CaptureSourceHandlers {
  /** What is recorded: the microphone by default */
  source?: CaptureSource
  /** Preferred input device when recording the microphone */
  microphoneId?: string
  model: SttModel
  language?: string
  hasApiKey: boolean
  isContinuous?: boolean
  /** Every change of the text shown while dictating */
  onText: (state: LiveTranscriptState) => void
  /**
   * The session broke before it was finished: the microphone or the provider
   * failed. The microphone is already off; `finish` still returns what was
   * recognized up to that point.
   */
  onError: (error: Error) => void
}

export interface LiveDictation {
  /** Resolves once the microphone records; the provider connects meanwhile */
  start: (request: LiveDictationStart) => Promise<void>
  /** Stops the microphone and waits for the provider's last words */
  finish: () => Promise<string>
  cancel: () => Promise<void>
  /** Records another playback source; the provider hears one stream */
  switchSource: (source: CaptureSource) => Promise<void>
}

/** One dictation at a time: the microphone streamed to a live transcription. */
export function createLiveDictation(
  deps: LiveDictationDependencies
): LiveDictation {
  interface Run {
    controller: AbortController
    state: LiveTranscriptState
    onError: LiveDictationStart['onError']
    session?: Promise<void>
    failure?: Error
    isFinishing: boolean
  }
  let active: Run | undefined
  const settle = (run: Run | undefined) =>
    settleWithin(run?.session, deps.cancelTimeoutMs ?? CANCEL_TIMEOUT_MS)
  const stopQuietly = () => deps.capture.stop().catch(() => undefined)

  return {
    async start(request) {
      const previous = active
      previous?.controller.abort()
      const controller = new AbortController()
      const run: Run = {
        controller,
        state: createLiveTranscriptState(),
        onError: request.onError,
        isFinishing: false,
      }
      active = run
      await settle(previous)
      if (controller.signal.aborted || run.isFinishing) return

      let capture: Awaited<ReturnType<VoiceCaptureControl['start']>>
      try {
        capture = await deps.capture.start(
          request.source,
          {
            onWaiting: request.onWaiting,
            onSourceLost: request.onSourceLost,
            onRecordingFailed: request.onRecordingFailed,
            onMicrophoneFailed: request.onMicrophoneFailed,
            onMicrophoneRestored: request.onMicrophoneRestored,
            onInputSilent: request.onInputSilent,
          },
          request.microphoneId
        )
      } catch (error) {
        if (previous && active === run) await stopQuietly()
        throw asDictationError(
          isMicrophoneSource(request.source) ? 'microphone' : 'soundStart',
          error
        )
      }
      const { sampleRate, isSuperseded } = capture
      // the provider reports a broken audio stream in words of its own: the
      // microphone's failure is kept to be told as it is
      let captureFailure: unknown
      const audio = (async function* () {
        try {
          yield* capture.audio
        } catch (error) {
          captureFailure = error
          throw error
        }
      })()
      // cancelled while the microphone was starting: it must not stay on
      if (controller.signal.aborted || run.isFinishing) {
        if (active === run) await stopQuietly()
        return
      }
      let parts: AsyncIterable<TranscriptPart>
      try {
        parts = deps.stt.transcribeLive({
          model: request.model,
          audio,
          sampleRate,
          language: request.language,
          hasApiKey: request.hasApiKey,
          isContinuous: request.isContinuous,
          signal: controller.signal,
        })
      } catch (error) {
        await stopQuietly()
        throw asDictationError('provider', error)
      }

      run.session = (async () => {
        try {
          for await (const part of parts) {
            if (controller.signal.aborted) return
            if (part.type === 'error') {
              throw new Error(part.message)
            }
            const next = applyTranscriptPart(run.state, part)
            if (next !== run.state) {
              run.state = next
              request.onText(next)
            }
          }
          if (!run.isFinishing && !controller.signal.aborted) {
            throw isSuperseded()
              ? new DictationError(
                  'superseded',
                  'Another voice input took the microphone over'
                )
              : new DictationError(
                  'closed',
                  'The speech recognition session closed while recording'
                )
          }
        } catch (error) {
          if (controller.signal.aborted) return
          // the capture already says what stopped: the microphone or the
          // sound of the computer
          run.failure =
            captureFailure !== undefined
              ? asDictationError(
                  isMicrophoneSource(request.source)
                    ? 'microphoneLost'
                    : 'soundLost',
                  captureFailure
                )
              : asDictationError('provider', error)
          if (!run.isFinishing) await stopQuietly()
          if (!controller.signal.aborted) request.onError(run.failure)
        }
      })()
    },

    async finish() {
      const run = active
      if (!run) return ''
      run.isFinishing = true
      let timer: ReturnType<typeof setTimeout> | undefined
      const reportFailure = (error: Error) => {
        if (run.failure || run.controller.signal.aborted) return
        run.failure = error
        run.onError(error)
      }
      const timedOut = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          reportFailure(
            new DictationError(
              'timeout',
              'Timed out waiting for the speech recognition result'
            )
          )
          run.controller.abort()
          resolve()
        }, deps.finishTimeoutMs ?? FINISH_TIMEOUT_MS)
      })
      try {
        await Promise.race([
          deps.capture
            .stop()
            .catch((error: unknown) => {
              reportFailure(asDictationError('microphoneLost', error))
            })
            .then(() => run.session),
          timedOut,
        ])
      } finally {
        clearTimeout(timer)
      }
      const text = liveTranscriptText(run.state)
      if (run.failure && !text) throw run.failure
      return text
    },

    switchSource: (source) => deps.capture.switchSource(source),

    async cancel() {
      const run = active
      run?.controller.abort()
      await stopQuietly()
      await settle(run)
    },
  }
}
