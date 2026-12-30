import type { AudioChunk } from '@bozonx/ai-kit'
import type { CaptureSource } from '@tyco/shared'

import type { CapturedAudioChunk } from '../stt/voice-capture'
import type { DialogSide, DialogTranscriptPart } from './dialog-transcript'

/** Bytes of one PCM16 sample */
const SAMPLE_BYTES = 2
/** How long a channel may wait for its provider before old audio is dropped */
const MAX_BUFFERED_MS = 30_000
/** The waits between reconnections of a channel, the last one repeated */
const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000]
/**
 * Failures in a row, without any speech in between, after which a channel that
 * keeps reconnecting is reported; it gives up only on a permanent error
 */
const FAILURES_BEFORE_NOTICE = 6
/** How long the providers may take for their last words once the audio ends */
const FINISH_TIMEOUT_MS = 10_000

/** What the dialog records, as `start_voice_capture` delivers it */
export interface DialogCapture {
  sampleRate: number
  /** 2: the microphone, then the computer sound; 1: the computer sound */
  channels: number
  audio: AsyncIterable<CapturedAudioChunk>
  /** Whether `audio` ended because another dialog took the sound over */
  isSuperseded: () => boolean
}

export interface DialogCaptureControl {
  start: (
    source: CaptureSource,
    isMicrophoneMuted?: boolean
  ) => Promise<DialogCapture>
  stop: () => Promise<void>
}

/** A live transcription of one channel */
export type DialogTranscribe = (request: {
  side: DialogSide
  audio: AsyncIterable<AudioChunk>
  sampleRate: number
  signal: AbortSignal
}) => AsyncIterable<
  DialogTranscriptPart | { type: 'error'; message: string } | { type: string }
>

export type DialogSessionStatus =
  'idle' | 'starting' | 'running' | 'stopping' | 'failed'

/**
 * - `connecting`: the provider of the channel is reached for the first time;
 * - `live`: it transcribes;
 * - `reconnecting`: its connection broke, another one follows;
 * - `failed`: it gave up; the other channel goes on;
 * - `muted`: the channel is muted by the user and not connected.
 */
export type DialogChannelStatus =
  'connecting' | 'live' | 'reconnecting' | 'failed' | 'muted'

export interface DialogSessionDependencies {
  capture: DialogCaptureControl
  transcribe: DialogTranscribe
  onStatus: (status: DialogSessionStatus) => void
  onChannelStatus: (side: DialogSide, status: DialogChannelStatus) => void
  /** What a channel recognized; `offsetMs` is where its connection began */
  onPart: (
    side: DialogSide,
    part: DialogTranscriptPart,
    offsetMs: number
  ) => void
  /** A channel's connection is gone: its guess will not be settled */
  onDraftLost: (side: DialogSide) => void
  /**
   * A channel's provider fell so far behind that its oldest audio was dropped:
   * the call recording holds audio the provider never got.
   */
  onAudioGap?: (gap: {
    side: DialogSide
    startMs: number
    endMs: number
    isUnconfirmed: boolean
  }) => void
  onAudioDropped?: (side: DialogSide, droppedMs: number) => void
  /**
   * The dialog or one channel of it failed. `isFatal`: the dialog is over;
   * otherwise only `side` stopped, or, with `isRetrying`, keeps failing while
   * it reconnects.
   */
  onError: (
    error: unknown,
    failure: { isFatal: boolean; side?: DialogSide; isRetrying?: boolean }
  ) => void
  /**
   * The dialog was stopped while its capture started: the capture is stopped
   * again, and nothing of it reaches `onStatus('running')`
   */
  onCaptureAbandoned?: () => void
  onCaptureStopFailed?: (error: unknown) => void
  /** Whether a provider error is not worth another connection, e.g. a bad key */
  isPermanentError?: (error: unknown) => boolean
  keepCaptureOnSttFailure?: () => boolean
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  reconnectDelaysMs?: readonly number[]
  finishTimeoutMs?: number
}

export interface DialogSession {
  readonly status: DialogSessionStatus
  readonly isMicrophoneMuted: boolean
  /** Whether the capture has a microphone lane that can be enabled (2ch) */
  readonly hasMicrophoneCapture: boolean
  /** Resolves once the sound is recorded; the providers connect meanwhile */
  start: (options: {
    isMicrophoneEnabled: boolean
    isMicrophoneMuted?: boolean
  }) => Promise<void>
  /** Stops recording and waits for the providers' last words */
  stop: () => Promise<void>
  /** Sets whether the microphone channel is muted on the fly */
  setMicrophoneMuted: (isMuted: boolean) => void
}

/** The sides of the channels of a capture, in their order */
export function dialogSides(channels: number): DialogSide[] {
  return channels >= 2 ? ['me', 'remote'] : ['remote']
}

/**
 * Splits interleaved PCM16 into one buffer per channel. A chunk holds whole
 * frames; a trailing partial frame is dropped.
 */
export function splitPcm16Channels(
  data: Uint8Array,
  channels: number
): Uint8Array[] {
  if (channels <= 1) return [data]
  const frameBytes = SAMPLE_BYTES * channels
  const frames = Math.floor(data.byteLength / frameBytes)
  const outputs = Array.from(
    { length: channels },
    () => new Uint8Array(frames * SAMPLE_BYTES)
  )
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      const from = frame * frameBytes + channel * SAMPLE_BYTES
      const to = frame * SAMPLE_BYTES
      outputs[channel][to] = data[from]
      outputs[channel][to + 1] = data[from + 1]
    }
  }
  return outputs
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done)
  })
}

/**
 * The audio of one channel, read by one connection after another. A reader that
 * a provider abandons leaves the rest for the next connection; audio that waits
 * too long while no connection reads is dropped from the front.
 */
export interface ChannelPipe {
  push: (data: Uint8Array) => void
  /** Advances the channel clock without buffering audio (e.g. while muted) */
  advance: (bytes: number) => void
  /** Drops all currently queued unread bytes, advancing the clock */
  drain: (reportDropped?: boolean) => void
  end: () => void
  /** Audio read or dropped so far, in bytes: the channel's clock */
  readonly positionBytes: number
  readonly isEnded: boolean
  /**
   * One connection's audio; ends when the pipe does, `signal` aborts, or
   * `closeSignal` closes
   */
  reader: (
    signal: AbortSignal,
    closeSignal?: AbortSignal,
    onFirstRead?: (startBytes: number) => void,
    onGap?: () => void,
    onRead?: (endBytes: number) => void
  ) => AsyncIterable<AudioChunk>
}

export function createChannelPipe(
  maxBufferedBytes: number,
  onDrop?: (droppedBytes: number) => void,
  onDroppedRange?: (startBytes: number, endBytes: number) => void
): ChannelPipe {
  const queue: { data: Uint8Array; offset: number }[] = []
  let queuedBytes = 0
  let positionBytes = 0
  let writePositionBytes = 0
  let isEnded = false
  let wake: (() => void) | undefined

  const notify = () => {
    wake?.()
    wake = undefined
  }

  return {
    push(data) {
      if (isEnded || data.byteLength === 0) return
      queue.push({ data, offset: writePositionBytes })
      writePositionBytes += data.byteLength
      queuedBytes += data.byteLength
      let droppedBytes = 0
      while (queuedBytes > maxBufferedBytes && queue.length > 0) {
        const first = queue[0]
        const excess =
          Math.ceil((queuedBytes - maxBufferedBytes) / SAMPLE_BYTES) *
          SAMPLE_BYTES
        const count = Math.min(first.data.byteLength, excess)
        if (count === first.data.byteLength) queue.shift()
        else
          queue[0] = {
            data: first.data.subarray(count),
            offset: first.offset + count,
          }
        queuedBytes -= count
        positionBytes = first.offset + count
        onDroppedRange?.(first.offset, positionBytes)
        droppedBytes += count
      }
      if (droppedBytes > 0) onDrop?.(droppedBytes)
      notify()
    },
    advance(bytes) {
      if (isEnded || bytes <= 0) return
      writePositionBytes += bytes
      if (queue.length === 0) positionBytes = writePositionBytes
    },
    drain(reportDropped = false) {
      if (reportDropped) {
        for (const item of queue)
          onDroppedRange?.(item.offset, item.offset + item.data.byteLength)
      }
      queue.length = 0
      queuedBytes = 0
      positionBytes = writePositionBytes
    },
    end() {
      isEnded = true
      notify()
    },
    get positionBytes() {
      return positionBytes
    },
    get isEnded() {
      return isEnded
    },
    reader(signal, closeSignal, onFirstRead, onGap, onRead) {
      return {
        async *[Symbol.asyncIterator]() {
          const onAbort = () => notify()
          signal.addEventListener('abort', onAbort)
          closeSignal?.addEventListener('abort', onAbort)
          let nextPosition: number | undefined
          try {
            for (;;) {
              if (signal.aborted || closeSignal?.aborted) return
              const next = queue[0]
              if (next) {
                if (
                  onGap &&
                  nextPosition !== undefined &&
                  next.offset !== nextPosition
                ) {
                  // End this provider stream so the next one starts with the
                  // timestamp of the first surviving block after the gap.
                  onGap()
                  return
                }
                if (nextPosition === undefined) onFirstRead?.(next.offset)
                queue.shift()
                queuedBytes -= next.data.byteLength
                positionBytes = next.offset + next.data.byteLength
                nextPosition = positionBytes
                onRead?.(positionBytes)
                yield { data: next.data }
                continue
              }
              if (isEnded) return
              await new Promise<void>((resolve) => {
                wake = resolve
              })
            }
          } finally {
            signal.removeEventListener('abort', onAbort)
            closeSignal?.removeEventListener('abort', onAbort)
          }
        },
      }
    },
  }
}

/**
 * The lifecycle of a dialog: one capture of both sides, split into a channel
 * per side, each transcribed by a connection of its own. A broken connection is
 * replaced without losing what was recognized; the dialog runs until it is
 * stopped.
 */
export function createDialogSession(
  deps: DialogSessionDependencies
): DialogSession {
  const sleep = deps.sleep ?? defaultSleep
  const delays = deps.reconnectDelaysMs ?? RECONNECT_DELAYS_MS
  let status: DialogSessionStatus = 'idle'
  let controller: AbortController | undefined
  let sleepController: AbortController | undefined
  let meSleepController: AbortController | undefined
  let isCaptureStarted = false
  let isCaptureSuperseded = false
  let isMicrophoneMuted = false
  let hasMicrophoneCapture = false
  let meConnection: AbortController | undefined
  let meAudioEnd: AbortController | undefined
  let meMuteTimer: ReturnType<typeof setTimeout> | undefined
  let meWake: (() => void) | undefined
  let pipes: ChannelPipe[] = []
  let channels: Promise<void>[] = []
  let audioDrained: Promise<{ error?: unknown }> | undefined
  let transcriptionFinishError: { error: unknown; side: DialogSide } | undefined
  let isStopping = false
  let finishPromise: Promise<void> | undefined
  let activeCaptureStart: Promise<void> | undefined
  let activeSides: DialogSide[] = []
  let captureSampleRate = 0
  const failedSides = new Map<DialogSide, unknown>()

  const abortMeSleep = () => {
    meSleepController?.abort()
    meSleepController = undefined
  }

  const setStatus = (next: DialogSessionStatus) => {
    if (status === next) return
    status = next
    deps.onStatus(next)
  }

  const stopIfNoTranscription = (): boolean => {
    if (status !== 'running' || deps.keepCaptureOnSttFailure?.()) return false
    const sides = activeSides.filter(
      (side) => side !== 'me' || !isMicrophoneMuted
    )
    if (!sides.length || !sides.every((side) => failedSides.has(side)))
      return false
    void finish(failedSides.get(sides[0]), sides[0])
    return true
  }

  const setMicrophoneMuted = (muted: boolean) => {
    if (isMicrophoneMuted === muted) return
    isMicrophoneMuted = muted
    clearTimeout(meMuteTimer)
    meMuteTimer = undefined
    if (muted) {
      // End the audio stream gracefully so the provider can flush the final
      // words before closing; force-abort only if it fails to finish in time.
      meSleepController?.abort()
      meAudioEnd?.abort()
      const conn = meConnection
      if (conn) {
        meMuteTimer = setTimeout(() => conn.abort(), 2000)
      }
      stopIfNoTranscription()
    } else {
      meSleepController?.abort()
      // If the previous muted connection is still draining, abort it so
      // runChannel immediately opens a fresh connection instead of hanging.
      if (meConnection && meAudioEnd?.signal.aborted) {
        meConnection.abort()
      }
      const wake = meWake
      meWake = undefined
      wake?.()
      const index = activeSides.indexOf('me')
      if (
        status === 'running' &&
        index >= 0 &&
        controller &&
        failedSides.delete('me')
      ) {
        pipes[index].drain()
        channels[index] = runChannel(
          'me',
          pipes[index],
          captureSampleRate,
          controller.signal
        )
      }
    }
  }

  const runChannel = async (
    side: DialogSide,
    pipe: ChannelPipe,
    sampleRate: number,
    signal: AbortSignal
  ) => {
    const bytesPerMs = (sampleRate * SAMPLE_BYTES) / 1000
    let failures = 0
    while (!signal.aborted) {
      if (side === 'me' && isMicrophoneMuted) {
        deps.onChannelStatus(side, 'muted')
        await new Promise<void>((resolve) => {
          if (signal.aborted) return resolve()
          const onAbort = () => {
            signal.removeEventListener('abort', onAbort)
            resolve()
          }
          signal.addEventListener('abort', onAbort)
          meWake = () => {
            signal.removeEventListener('abort', onAbort)
            resolve()
          }
        })
        if (signal.aborted || isStopping) return
        pipe.drain()
      }
      deps.onChannelStatus(side, 'connecting')

      const connection = new AbortController()
      const audioEnd = new AbortController()
      if (side === 'me') {
        meConnection = connection
        meAudioEnd = audioEnd
      }
      const abortConnection = () => connection.abort()
      signal.addEventListener('abort', abortConnection)
      let offsetMs: number | undefined
      let audioReadUntilMs = 0
      let confirmedUntilMs = 0
      let failure: unknown
      let hasGap = false
      try {
        const parts = deps.transcribe({
          side,
          audio: pipe.reader(
            connection.signal,
            audioEnd.signal,
            (startBytes) => {
              offsetMs = startBytes / bytesPerMs
            },
            () => {
              hasGap = true
            },
            (endBytes) => {
              audioReadUntilMs = endBytes / bytesPerMs
            }
          ),
          sampleRate,
          signal: connection.signal,
        })
        for await (const part of parts) {
          if (connection.signal.aborted) break
          if (part.type === 'error')
            throw new Error((part as { message: string }).message)
          if (part.type !== 'partial' && part.type !== 'final') continue
          failures = 0
          deps.onChannelStatus(side, 'live')
          const transcriptPart = part as DialogTranscriptPart
          const partOffsetMs = offsetMs ?? pipe.positionBytes / bytesPerMs
          if (transcriptPart.type === 'final') {
            confirmedUntilMs = Math.max(
              confirmedUntilMs,
              partOffsetMs + transcriptPart.segment.endMs
            )
          }
          deps.onPart(side, transcriptPart, partOffsetMs)
        }
      } catch (error) {
        failure = error
      } finally {
        signal.removeEventListener('abort', abortConnection)
        connection.abort()
        if (side === 'me' && meConnection === connection) {
          clearTimeout(meMuteTimer)
          meMuteTimer = undefined
          meConnection = undefined
          meAudioEnd = undefined
        }
      }
      if (signal.aborted) return
      deps.onDraftLost(side)
      const isMuted =
        side === 'me' && (isMicrophoneMuted || audioEnd.signal.aborted)
      if (
        offsetMs !== undefined &&
        !isMuted &&
        (failure !== undefined || (!isStopping && !pipe.isEnded && !hasGap))
      ) {
        const startMs = Math.max(offsetMs, confirmedUntilMs)
        if (audioReadUntilMs > startMs) {
          deps.onAudioGap?.({
            side,
            startMs,
            endMs: audioReadUntilMs,
            isUnconfirmed: true,
          })
        }
      }
      if (hasGap) {
        failures = 0
        continue
      }
      // the audio is over: the dialog was stopped
      if (pipe.isEnded || isStopping) {
        if (failure !== undefined && !audioEnd.signal.aborted) {
          transcriptionFinishError ??= { error: failure, side }
        }
        return
      }

      // If muted (or closed due to a mute while unmuting during flush), this
      // disconnection was expected and should not count as a failure.
      if (isMuted) {
        failures = 0
        continue
      }

      failures += 1
      // a dialog runs for hours: a network that comes back is reconnected to
      // however long it was gone; only an error no retry fixes ends the channel
      if (failure !== undefined && deps.isPermanentError?.(failure)) {
        failedSides.set(side, failure)
        pipe.drain(true)
        deps.onChannelStatus(side, 'failed')
        if (stopIfNoTranscription()) return
        deps.onError(failure, { isFatal: false, side })
        return
      }
      if (failures === FAILURES_BEFORE_NOTICE)
        deps.onError(
          failure ?? new Error('The speech recognition session keeps closing'),
          { isFatal: false, side, isRetrying: true }
        )
      deps.onChannelStatus(side, 'reconnecting')
      const baseSignal = sleepController?.signal ?? signal
      let localSleep: AbortController | undefined
      if (side === 'me') {
        localSleep = new AbortController()
        meSleepController = localSleep
      }
      const sleepSignal = localSleep
        ? AbortSignal.any([baseSignal, localSleep.signal])
        : baseSignal
      try {
        await sleep(
          delays[Math.min(failures - 1, delays.length - 1)],
          sleepSignal
        )
      } finally {
        if (localSleep && meSleepController === localSleep) {
          meSleepController = undefined
        }
      }
      if (pipe.isEnded || signal.aborted) return
    }
  }

  const finish = (error?: unknown, side?: DialogSide): Promise<void> => {
    if (finishPromise) return finishPromise
    isStopping = true
    const run = (async () => {
      try {
        setStatus('stopping')
        sleepController?.abort()
        abortMeSleep()
        const wake = meWake
        meWake = undefined
        wake?.()
        if (activeCaptureStart) {
          await activeCaptureStart
        }
        if (isCaptureStarted && !isCaptureSuperseded) {
          try {
            await deps.capture.stop()
          } catch (stopError) {
            deps.onCaptureStopFailed?.(stopError)
            error ??= stopError
          }
        }
        if (audioDrained && error === undefined) {
          const drainTimeout = new AbortController()
          const drained = await Promise.race([
            audioDrained,
            defaultSleep(
              deps.finishTimeoutMs ?? FINISH_TIMEOUT_MS,
              drainTimeout.signal
            ).then(() => undefined),
          ])
          drainTimeout.abort()
          if (!drained) {
            error = new Error('The audio stream did not confirm it stopped')
            deps.onCaptureStopFailed?.(error)
          } else if (drained.error !== undefined) {
            error = drained.error
            deps.onCaptureStopFailed?.(error)
          }
        }
        for (const pipe of pipes) pipe.end()
        let timer: ReturnType<typeof setTimeout> | undefined
        const didFinish = await Promise.race([
          Promise.allSettled(channels).then(() => true),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(
              () => resolve(false),
              deps.finishTimeoutMs ?? FINISH_TIMEOUT_MS
            )
          }),
        ])
        clearTimeout(timer)
        if (error === undefined && (transcriptionFinishError || !didFinish)) {
          error =
            transcriptionFinishError?.error ??
            new Error('Speech recognition did not finish in time')
          side =
            transcriptionFinishError?.side ??
            activeSides.find((activeSide) => !failedSides.has(activeSide))
        }
        controller?.abort()
        for (const activeSide of activeSides) deps.onDraftLost(activeSide)
        controller = undefined
        sleepController?.abort()
        sleepController = undefined
        abortMeSleep()
        isCaptureStarted = false
        isCaptureSuperseded = false
        transcriptionFinishError = undefined
        clearTimeout(meMuteTimer)
        meMuteTimer = undefined
        hasMicrophoneCapture = false
        pipes = []
        channels = []
        activeSides = []
        audioDrained = undefined
        failedSides.clear()
        if (error !== undefined) {
          setStatus('failed')
          deps.onError(error, { isFatal: true, ...(side && { side }) })
        } else setStatus('idle')
      } finally {
        finishPromise = undefined
        isStopping = false
      }
    })()
    finishPromise = run
    return run
  }

  return {
    get status() {
      return status
    },
    get isMicrophoneMuted() {
      return isMicrophoneMuted
    },
    get hasMicrophoneCapture() {
      return hasMicrophoneCapture
    },

    async start({
      isMicrophoneEnabled,
      isMicrophoneMuted: initialMuted = false,
    }) {
      if (finishPromise) await finishPromise
      if (status === 'starting' || status === 'running') return
      isStopping = false
      isCaptureStarted = false
      isCaptureSuperseded = false
      transcriptionFinishError = undefined
      isMicrophoneMuted = initialMuted
      setStatus('starting')
      const current = new AbortController()
      controller = current
      sleepController = new AbortController()
      const captureStart = deps.capture.start(
        { kind: 'dialog', isMicrophoneEnabled },
        isMicrophoneMuted
      )
      const startDone = (async () => {
        try {
          return await captureStart
        } catch (error) {
          if (!isStopping && controller === current) {
            controller = undefined
            sleepController?.abort()
            sleepController = undefined
            setStatus('failed')
          }
          throw error
        }
      })()
      const startBarrier = startDone.then(
        () => undefined,
        () => undefined
      )
      activeCaptureStart = startBarrier
      let capture: DialogCapture
      try {
        capture = await startDone
      } finally {
        if (activeCaptureStart === startBarrier) {
          activeCaptureStart = undefined
        }
      }
      isCaptureStarted = true
      if (current.signal.aborted) {
        if (!isStopping) {
          await deps.capture.stop().catch(() => undefined)
        }
        isCaptureStarted = false
        deps.onCaptureAbandoned?.()
        return
      }
      transcriptionFinishError = undefined
      captureSampleRate = capture.sampleRate
      const sides = dialogSides(capture.channels)
      activeSides = sides
      failedSides.clear()
      hasMicrophoneCapture = capture.channels >= 2
      const maxBufferedBytes =
        (capture.sampleRate * SAMPLE_BYTES * MAX_BUFFERED_MS) / 1000
      const bytesPerMs = (capture.sampleRate * SAMPLE_BYTES) / 1000
      const reportDroppedRange = (
        side: DialogSide,
        startBytes: number,
        endBytes: number
      ) =>
        deps.onAudioGap?.({
          side,
          startMs: startBytes / bytesPerMs,
          endMs: endBytes / bytesPerMs,
          isUnconfirmed: false,
        })
      pipes = sides.map((side) =>
        createChannelPipe(
          maxBufferedBytes,
          (droppedBytes) =>
            deps.onAudioDropped?.(side, droppedBytes / bytesPerMs),
          (start, end) => reportDroppedRange(side, start, end)
        )
      )
      channels = sides.map((side, index) =>
        Promise.resolve().then(() =>
          runChannel(side, pipes[index], capture.sampleRate, current.signal)
        )
      )
      setStatus('running')
      const ownPipes = pipes
      let resolveAudioDrained: (result: { error?: unknown }) => void = () =>
        undefined
      audioDrained = new Promise<{ error?: unknown }>((resolve) => {
        resolveAudioDrained = resolve
      })
      const frameBytes = sides.length * SAMPLE_BYTES
      let nextCaptureOffset = 0
      void (async () => {
        let failure: unknown
        try {
          for await (const chunk of capture.audio) {
            if (controller !== current) break
            const offset = chunk.captureOffsetBytes ?? nextCaptureOffset
            const missingFrames = Math.floor(
              (offset - nextCaptureOffset) / frameBytes
            )
            const expectedOffset = nextCaptureOffset
            nextCaptureOffset = offset + chunk.data.byteLength
            if (missingFrames > 0) {
              ownPipes.forEach((pipe, index) => {
                const missingBytes = missingFrames * SAMPLE_BYTES
                pipe.advance(missingBytes)
                if (!(sides[index] === 'me' && isMicrophoneMuted)) {
                  if (!failedSides.has(sides[index]))
                    deps.onAudioDropped?.(
                      sides[index],
                      missingBytes / bytesPerMs
                    )
                  reportDroppedRange(
                    sides[index],
                    (expectedOffset / frameBytes) * SAMPLE_BYTES,
                    (offset / frameBytes) * SAMPLE_BYTES
                  )
                }
              })
            }
            const parts = splitPcm16Channels(chunk.data, sides.length)
            parts.forEach((part, index) => {
              const side = sides[index]
              if (side === 'me' && isMicrophoneMuted) {
                ownPipes[index].advance(part.byteLength)
                return
              }
              if (failedSides.has(side)) {
                const start = (offset / frameBytes) * SAMPLE_BYTES
                reportDroppedRange(side, start, start + part.byteLength)
                ownPipes[index].advance(part.byteLength)
                return
              }
              ownPipes[index].push(part)
            })
          }
          if (capture.isSuperseded()) {
            isCaptureSuperseded = true
          } else if (!isStopping) {
            failure = new Error('The sound capture of the dialog ended')
          }
        } catch (error) {
          failure = error
        }
        resolveAudioDrained({ error: failure })
        if (controller !== current) return
        await finish(failure)
      })()
    },

    async stop() {
      if (finishPromise) {
        await finishPromise
        return
      }
      if (status === 'idle' || status === 'failed') return
      if (status === 'starting') controller?.abort()
      await finish()
    },

    setMicrophoneMuted,
  }
}
