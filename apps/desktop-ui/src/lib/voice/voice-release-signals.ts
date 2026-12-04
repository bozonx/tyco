/**
 * The release of a held voice hotkey (Push-to-Talk), handed to the voice input
 * of its activation. The desktop sends it as soon as the window shows, which
 * can be before that input is mounted and listening: a release nobody took is
 * kept and handed to the next input that subscribes, once it has started.
 */
export interface VoiceReleaseSignals {
  /** A release for `activationId` arrived */
  deliver: (activationId: number) => void
  /**
   * `handler` takes releases from now on, and the one that came before it, if
   * any; it returns whether the release was its own. Returns the unsubscribe.
   */
  subscribe: (handler: (activationId: number) => boolean) => () => void
}

export interface VoiceReleaseSignalsDependencies {
  /**
   * Runs a kept release after the subscriber's other mount hooks, which start
   * the recording the release ends
   */
  defer?: (run: () => void) => void
}

export function createVoiceReleaseSignals(
  deps: VoiceReleaseSignalsDependencies = {}
): VoiceReleaseSignals {
  const defer = deps.defer ?? ((run) => setTimeout(run, 0))
  const handlers = new Set<(activationId: number) => boolean>()
  /** The last release no subscriber took */
  let unclaimed: number | undefined

  return {
    deliver(activationId) {
      for (const handler of handlers) if (handler(activationId)) return
      unclaimed = activationId
    },
    subscribe(handler) {
      handlers.add(handler)
      if (unclaimed !== undefined) {
        const activationId = unclaimed
        defer(() => {
          if (
            unclaimed === activationId &&
            handlers.has(handler) &&
            handler(activationId)
          )
            unclaimed = undefined
        })
      }
      return () => {
        handlers.delete(handler)
      }
    },
  }
}
