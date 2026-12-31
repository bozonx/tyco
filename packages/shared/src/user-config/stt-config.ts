/**
 * Dictation is live only: commercial models through the Billing gateway
 * (Deepgram or Google Gemini Live over WebSockets), or a sherpa-onnx streaming
 * server the user runs themselves
 */
export const STT_PROVIDERS = ['billing', 'sherpaOnnx'] as const

export type SttProvider = (typeof STT_PROVIDERS)[number]

/** Upstream wire protocol used by a Billing-managed STT model */
export const BILLING_STT_PROTOCOLS = ['deepgram', 'google'] as const
export type BillingSttProtocol = (typeof BILLING_STT_PROTOCOLS)[number]

export interface BillingSttModel {
  /**
   * Gateway model id, e.g. `deepgram/nova-3` or
   * `google/gemini-3.5-transcribe-live`
   */
  id: string
  protocol: BillingSttProtocol
  name: string
  /** Marked deprecated by the Billing gateway; still works if already selected */
  isDeprecated?: boolean
}

export const VOICE_CORRECTION_MODES = ['live', 'onSubmit', 'off'] as const
export type VoiceCorrectionMode = (typeof VOICE_CORRECTION_MODES)[number]

export interface BillingSttSettings {
  /** Selected Billing STT model id, e.g. `deepgram/nova-3` */
  modelId: string
  /**
   * `auto` (the default) lets the provider detect the spoken language; anything
   * else is a locale such as `de-DE`. Used by Deepgram models.
   */
  language: string
  /** Models last synced from the Billing gateway (`GET /models?kind=stt`) */
  models: BillingSttModel[]
}

export interface SherpaOnnxSttSettings {
  /** The server, e.g. `ws://localhost:6006` */
  baseUrl: string
}

export interface SttConfig {
  provider: SttProvider
  /**
   * How the LLM corrects recognized speech (`llm.tasks.voiceCorrection`):
   * `live` applies contextual corrections during speech and at the end across
   * all targets; `onSubmit` runs a single pass when dictation into an external
   * window finishes; `off` disables LLM correction.
   */
  correctionMode: VoiceCorrectionMode
  /**
   * Whether holding the voice input hotkey records until released
   * (Push-to-Talk)
   */
  isVoiceInputHoldEnabled: boolean
  /**
   * Whether holding the voice commands hotkey records until released
   * (Push-to-Talk)
   */
  isVoiceCommandsHoldEnabled: boolean
  /**
   * The preferred microphone on this device, by its system id (a PipeWire node
   * name, a WASAPI endpoint id); absent or empty uses the system default input
   * device
   */
  microphoneId?: string
  /** What the user saw for `microphoneId` when choosing it */
  microphoneLabel?: string
  /**
   * The application the listening hotkey records, by its `AudioAppId`; absent
   * or empty records the whole computer sound
   */
  listenAppId?: string
  /** What the user saw for `listenAppId` when choosing it */
  listenAppLabel?: string
  /**
   * The language of the computer sound the listening mode transcribes, chosen
   * in its window only: it is not the user's own language. Absent or `auto`:
   * the provider detects it
   */
  listenLanguage?: string
  /**
   * Whether the listening hotkey mixes the microphone into all the computer
   * sound, to transcribe both sides of a call; ignored with `listenAppId`
   */
  isListenMicrophoneMixed?: boolean
  /** Whether to show the 15-key styling keyboard during hotkey voice input */
  isStylingBarEnabled: boolean
  /** Whether pressing a style key inserts the result directly without preview */
  isStylingBarDirectInsertEnabled: boolean
  providers: { billing: BillingSttSettings; sherpaOnnx: SherpaOnnxSttSettings }
}
