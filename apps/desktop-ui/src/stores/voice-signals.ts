import { defineStore } from 'pinia'
import { onScopeDispose } from 'vue'
import { DESKTOP_EVENTS } from '@tyco/shared'

import { desktopClient } from '../lib/desktop/client'
import { createVoiceReleaseSignals } from '../lib/voice/voice-release-signals'

/**
 * Listens for the release of held voice hotkeys from the start of the window,
 * see `createVoiceReleaseSignals`.
 */
export const useVoiceSignalsStore = defineStore('voiceSignals', () => {
  const release = createVoiceReleaseSignals()
  let isDisposed = false
  let unlisten: (() => void) | undefined
  void desktopClient
    .listen(DESKTOP_EVENTS.VOICE_RELEASE, (activationId) =>
      release.deliver(activationId)
    )
    .then((stop) => {
      if (isDisposed) stop()
      else unlisten = stop
    })
    .catch(() => undefined)
  onScopeDispose(() => {
    isDisposed = true
    unlisten?.()
  })
  return { subscribeRelease: release.subscribe }
})
