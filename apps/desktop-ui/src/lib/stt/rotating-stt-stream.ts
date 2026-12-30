import type { AudioChunk } from '@bozonx/ai-kit'
import type { ProviderStreamRequest, SttStreamEvent } from '@bozonx/ai-kit/stt'

/**
 * Ends each connection gracefully before its lifetime expires. Capture keeps
 * running into its bounded queue while the old connection drains and the new
 * one opens. Each audio chunk is consumed once; no transcript is replayed.
 */
export async function createRotatingSttStream(
  request: ProviderStreamRequest,
  open: (
    request: ProviderStreamRequest,
    requestRotation: () => void
  ) => Promise<AsyncIterable<SttStreamEvent>>,
  maxConnectionMs: number
): Promise<AsyncIterable<SttStreamEvent>> {
  const input = request.audio[Symbol.asyncIterator]()
  let inputEnded = false
  let totalBytes = 0
  let rotate = false
  let pendingRead: Promise<IteratorResult<AudioChunk>> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  /** Time is counted on the audio: PCM16 mono, as every provider takes it */
  const bytesPerSecond = request.sampleRate * 2
  const openConnection = async (isRotating = false) => {
    rotate = false
    let isRetired = false
    const requestRotation = () => {
      if (isRetired) return
      isRetired = true
      rotate = true
    }
    const beganAtBytes = totalBytes
    const audio = {
      async *[Symbol.asyncIterator]() {
        while (!request.signal.aborted && !isRetired) {
          const next = await (pendingRead ??= input.next())
          if (isRetired || request.signal.aborted) return
          pendingRead = undefined
          if (next.done) {
            inputEnded = true
            return
          }
          totalBytes += next.value.data.byteLength
          yield next.value
          if (
            ((totalBytes - beganAtBytes) * 1000) / bytesPerSecond >=
            maxConnectionMs
          )
            requestRotation()
        }
      },
    }
    clearTimeout(timer)
    timer = setTimeout(requestRotation, maxConnectionMs)
    // a rotation opens its connection under its own deadline, which the
    // session's cancellation ends too
    const connectSignal = isRotating
      ? AbortSignal.any([request.signal, AbortSignal.timeout(20_000)])
      : request.connectSignal
    try {
      return await open({ ...request, audio, connectSignal }, requestRotation)
    } catch (error) {
      clearTimeout(timer)
      throw error
    }
  }

  let connection = await openConnection()
  return {
    async *[Symbol.asyncIterator]() {
      let offsetMs = 0
      try {
        for (;;) {
          let draft: { text: string; startMs: number } | undefined
          for await (const event of connection) {
            if (event.type === 'partial') draft = event
            else if (event.type === 'final') draft = undefined
            if (event.type === 'partial')
              yield { ...event, startMs: event.startMs + offsetMs }
            else if (event.type === 'final')
              yield {
                ...event,
                segment: {
                  ...event.segment,
                  startMs: event.segment.startMs + offsetMs,
                  endMs: event.segment.endMs + offsetMs,
                },
              }
            else yield event
          }
          clearTimeout(timer)
          if (rotate && draft?.text.trim()) {
            yield {
              type: 'final',
              segment: {
                text: draft.text,
                startMs: draft.startMs + offsetMs,
                endMs: Math.max(
                  draft.startMs + offsetMs,
                  (totalBytes * 1000) / bytesPerSecond
                ),
              },
            }
          }
          if (!rotate || inputEnded || request.signal.aborted) return
          // Do not open an empty connection when Stop coincides with rotation.
          const first = await (pendingRead ??= input.next())
          if (first.done || request.signal.aborted) return
          offsetMs = (totalBytes * 1000) / bytesPerSecond
          connection = await openConnection(true)
        }
      } finally {
        clearTimeout(timer)
        // Capture's owner stops it on failure/cancellation. Do not wait for a
        // pending next() here: that would prevent the owner seeing the failure.
        void input.return?.().catch(() => undefined)
      }
    },
  }
}
