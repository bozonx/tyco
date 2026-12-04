import { DictationError } from './dictation-error'
import type { LiveDictation, LiveDictationStart } from './live-dictation'

const supersededError = () =>
  new DictationError(
    'superseded',
    'Another voice input took the microphone over'
  )

/**
 * Each mounted input owns a lease; late cleanup cannot stop another input. An
 * input whose dictation another one takes over is told so through its
 * `onError`, as it is when another window takes the microphone.
 */
export function createDictationOwnership(dictation: LiveDictation) {
  let desiredOwner: symbol | undefined
  let captureOwner: symbol | undefined
  /** How the owner of the capture is told that it lost it */
  let captureOnError: LiveDictationStart['onError'] | undefined
  let operation = Promise.resolve()

  function enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = operation.then(run)
    operation = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  function createSession(): LiveDictation {
    const owner = Symbol('dictation-owner')
    return {
      start(request) {
        desiredOwner = owner
        return enqueue(async () => {
          // cancelled by its own input: that input has moved on already
          if (desiredOwner === undefined) return
          // a later start of another input wins: this one must not think
          // it records
          if (desiredOwner !== owner) throw supersededError()
          if (captureOwner !== undefined) {
            const previousOwner = captureOwner
            const notifyPrevious = captureOnError
            await dictation.cancel()
            if (previousOwner !== owner) notifyPrevious?.(supersededError())
          }
          captureOwner = owner
          captureOnError = request.onError
          try {
            await dictation.start(request)
          } catch (error) {
            if (captureOwner === owner) {
              captureOwner = undefined
              captureOnError = undefined
            }
            throw error
          }
        })
      },
      finish() {
        return enqueue(async () => {
          if (captureOwner !== owner || desiredOwner !== owner) return ''
          try {
            return await dictation.finish()
          } finally {
            if (captureOwner === owner) {
              captureOwner = undefined
              captureOnError = undefined
            }
          }
        })
      },
      switchSource(source) {
        return enqueue(async () => {
          if (captureOwner !== owner || desiredOwner !== owner) return
          await dictation.switchSource(source)
        })
      },
      cancel() {
        if (desiredOwner === owner) desiredOwner = undefined
        // Preempt an in-flight start or finish immediately instead of queuing behind a 10s flush.
        if (captureOwner === owner) {
          captureOwner = undefined
          captureOnError = undefined
          const cancelling = dictation.cancel()
          operation = Promise.all([operation, cancelling]).then(
            () => undefined,
            () => undefined
          )
          return cancelling
        }
        return enqueue(async () => {
          if (captureOwner !== owner) return
          await dictation.cancel()
          captureOwner = undefined
          captureOnError = undefined
        })
      },
    }
  }

  function cancelActive(): Promise<void> {
    desiredOwner = undefined
    if (captureOwner !== undefined) {
      captureOwner = undefined
      captureOnError = undefined
      const cancelling = dictation.cancel()
      operation = Promise.all([operation, cancelling]).then(
        () => undefined,
        () => undefined
      )
      return cancelling
    }
    return enqueue(async () => {
      if (captureOwner !== undefined) {
        await dictation.cancel()
        captureOwner = undefined
        captureOnError = undefined
      }
    })
  }

  return { createSession, cancelActive }
}
