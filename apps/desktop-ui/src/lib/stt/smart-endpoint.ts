/** Initial local endpointing parameters, to be tuned on dictation recordings. */
export const SMART_SILENCE_MS = 1500
export const SMART_SOFT_MAX_UTTERANCE_MS = 25_000
export const SMART_MAX_UTTERANCE_MS = 30_000
export const SMART_INTER_WORD_SILENCE_MS = 300
/** Minimum absolute RMS floor so quiet microphones are still heard. */
const MIN_SPEECH_RMS = 0.005
/** Speech must stand at least ~8 dB above the tracked ambient noise floor. */
const SPEECH_OVER_NOISE = 2.5
/** Fast fall so quiet pauses pull the noise floor down quickly (ms). */
const NOISE_FALL_MS = 200
/**
 * Slow rise so steady room noise (e.g. a fan) is tracked without swallowing
 * speech (ms).
 */
const NOISE_RISE_MS = 4000

/**
 * PCM16 mono endpointing with an adaptive noise floor; time comes from samples,
 * independent of delivery jitter.
 */
export function createSmartEndpoint(
  sampleRate: number,
  options: { isContinuous?: boolean } = {}
) {
  let durationMs = 0
  let silenceMs = 0
  let active = false
  let noiseFloor = MIN_SPEECH_RMS / SPEECH_OVER_NOISE
  return {
    push(data: Uint8Array) {
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
      const sampleCount = Math.floor(data.length / 2)
      let energy = 0
      for (let i = 0; i < sampleCount; i++) {
        const sample = view.getInt16(i * 2, true) / 32768
        energy += sample * sample
      }
      const duration = (sampleCount / sampleRate) * 1000
      const rms = sampleCount > 0 ? Math.sqrt(energy / sampleCount) : 0
      const threshold = Math.max(MIN_SPEECH_RMS, noiseFloor * SPEECH_OVER_NOISE)
      const isSpeech =
        sampleCount > 0 && (options.isContinuous || rms >= threshold)
      if (sampleCount > 0 && !options.isContinuous) {
        if (rms < noiseFloor) {
          const coeff = 1 - Math.exp(-duration / NOISE_FALL_MS)
          noiseFloor += coeff * (rms - noiseFloor)
        } else {
          const stepMs = Math.min(duration, 200)
          const coeff = 1 - Math.exp(-stepMs / NOISE_RISE_MS)
          noiseFloor += coeff * (rms - noiseFloor)
        }
      }
      if (!active && !isSpeech) return { start: false, end: false, skip: true }
      const start = !active
      active = true
      durationMs += duration
      silenceMs = isSpeech ? 0 : silenceMs + duration
      const end =
        (!options.isContinuous && silenceMs >= SMART_SILENCE_MS) ||
        (durationMs >= SMART_SOFT_MAX_UTTERANCE_MS &&
          silenceMs >= SMART_INTER_WORD_SILENCE_MS) ||
        durationMs >= SMART_MAX_UTTERANCE_MS
      if (end) {
        active = false
        durationMs = 0
        silenceMs = 0
      }
      return { start, end }
    },
    get active() {
      return active
    },
  }
}
