import type { LiveDictation } from './live-dictation'

/** Each mounted input owns a lease; late cleanup cannot stop another input. */
export function createDictationOwnership(dictation: LiveDictation) {
  let desiredOwner: symbol | undefined
  let captureOwner: symbol | undefined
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
          if (desiredOwner !== owner) return
          if (captureOwner !== undefined) await dictation.cancel()
          captureOwner = owner
          try {
            await dictation.start(request)
          } catch (error) {
            if (captureOwner === owner) captureOwner = undefined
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
            if (captureOwner === owner) captureOwner = undefined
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
        })
      },
    }
  }

  function cancelActive(): Promise<void> {
    desiredOwner = undefined
    if (captureOwner !== undefined) {
      captureOwner = undefined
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
      }
    })
  }

  return { createSession, cancelActive }
}
