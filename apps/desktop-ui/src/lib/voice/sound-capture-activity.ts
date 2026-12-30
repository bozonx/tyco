/**
 * How long after the last audio level a capture counts as over: a running
 * capture publishes its level every 40 ms, see `services/voice.rs`
 */
export const SOUND_CAPTURE_IDLE_MS = 500

/**
 * An old worker can emit its last event after a newer capture took over. A
 * monotonically increasing session ID lets a listener ignore that event.
 */
export function createSoundCaptureActivity(
  onChange: (active: boolean) => void
) {
  let sessionId = 0
  let isActive = false
  let hasEnded = false
  return (event: { sessionId: number; isCapturing: boolean }) => {
    if (event.sessionId < sessionId) return
    if (event.sessionId > sessionId) {
      sessionId = event.sessionId
      hasEnded = false
    }
    if (hasEnded) return
    hasEnded = !event.isCapturing
    if (isActive === event.isCapturing) return
    isActive = event.isCapturing
    onChange(isActive)
  }
}
