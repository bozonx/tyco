import { errorMessage } from '@tyco/shared/value-guards'

/**
 * Why a dictation failed, told to the user by `kind`:
 *
 * - `microphone`: the microphone did not start;
 * - `microphoneLost`: it stopped while recording, e.g. the device went away;
 * - `soundStart`: the sound of the computer could not be recorded;
 * - `soundLost`: recording the sound of the computer stopped;
 * - `overflow`: the speech service fell behind the recording;
 * - `provider`: the speech service failed;
 * - `connection`: could not reach the speech recognition service;
 * - `localServerUnavailable`: could not connect to the local STT server;
 * - `auth`: the API key was rejected by the speech service;
 * - `missingKey`: no API key saved for the configured provider;
 * - `keyUnavailable`: the saved API key cannot be read from the keychain;
 * - `incompleteConfig`: the provider model or server address is invalid;
 * - `closed`: the service ended the session while recording;
 * - `timeout`: the service did not send its last words in time;
 * - `superseded`: another voice input took the microphone over;
 * - `captureBusy`: the dialog holds the sound, nothing else may record.
 */
export type DictationErrorKind =
  | 'microphone'
  | 'microphoneLost'
  | 'soundStart'
  | 'soundLost'
  | 'overflow'
  | 'provider'
  | 'connection'
  | 'localServerUnavailable'
  | 'auth'
  | 'insufficientCredits'
  | 'rateLimit'
  | 'emailNotVerified'
  | 'accountSuspended'
  | 'missingKey'
  | 'keyUnavailable'
  | 'incompleteConfig'
  | 'closed'
  | 'timeout'
  | 'superseded'
  | 'captureBusy'

/**
 * A failure of the dictation itself. `details` is what the system or the
 * service said, in its own words; the user reads it after a message of ours.
 */
export class DictationError extends Error {
  constructor(
    readonly kind: DictationErrorKind,
    message: string,
    readonly details?: string
  ) {
    super(message)
    this.name = 'DictationError'
  }
}

const DICTATION_ERROR_KEYS: Record<DictationErrorKind, string> = {
  microphone: 'toast.microphoneStartFailed',
  microphoneLost: 'toast.microphoneStopped',
  soundStart: 'toast.soundStartFailed',
  soundLost: 'toast.soundStopped',
  overflow: 'toast.dictationOverflow',
  provider: 'toast.sttServiceFailed',
  connection: 'toast.sttConnectionFailed',
  localServerUnavailable: 'toast.sttLocalServerUnavailable',
  auth: 'toast.sttAuthFailed',
  insufficientCredits: 'llmErrors.insufficientCredits',
  rateLimit: 'llmErrors.rateLimit',
  emailNotVerified: 'llmErrors.emailNotVerified',
  accountSuspended: 'llmErrors.accountSuspended',
  missingKey: 'toast.voiceKeyMissing',
  keyUnavailable: 'toast.voiceKeyUnavailable',
  incompleteConfig: 'toast.sttModelIncomplete',
  closed: 'toast.dictationClosed',
  timeout: 'toast.dictationTimeout',
  superseded: 'toast.dictationSuperseded',
  captureBusy: 'toast.soundBusyWithDialog',
}

/**
 * Errors that can be fixed in Transcription settings (missing/invalid key,
 * missing model/URL, or unreachable self-hosted server).
 */
export function isSettingsFixableDictationError(error: unknown): boolean {
  return (
    error instanceof DictationError &&
    (error.kind === 'missingKey' ||
      error.kind === 'incompleteConfig' ||
      error.kind === 'auth' ||
      error.kind === 'localServerUnavailable')
  )
}

/** Errors where retrying the connection makes sense. */
export function isRetryableDictationError(error: unknown): boolean {
  return (
    error instanceof DictationError &&
    (error.kind === 'connection' ||
      error.kind === 'localServerUnavailable' ||
      error.kind === 'timeout' ||
      error.kind === 'closed')
  )
}

const CREDITS_ERROR_RE = /\b(?:402|4402)\b|INSUFFICIENT_CREDITS/i
const RATE_LIMIT_ERROR_RE = /\b(?:429|4429)\b|LIMIT_EXCEEDED/i
const AUTH_ERROR_RE =
  /\b(?:401|403|4401|4403|unauthorized|forbidden|authentication|api_key_invalid|invalid_api_key|entitlement_denied)\b|invalid.{0,20}(?:api.?key|token|credentials)|api.?key.{0,20}(?:not valid|invalid)/i
/*
 * The system's own words are in the user's language on Windows; the codes
 * Rust adds, `(os error N)`, are not: errno on Linux, WSA codes on Windows.
 */
const LOCAL_REFUSED_RE =
  /connection refused|econnrefused|os error (?:111|10061)\b|actively refused/i
/** Timed out, reset, unreachable, unknown host (Linux errno, then WSA) */
const OS_CONNECTION_ERROR_RE =
  /os error (?:101|104|110|113|10050|10051|10054|10060|10065|11001|11004)\b/i
const FINAL_TIMEOUT_RE =
  /timed out waiting for the final speech recognition result/i
const CONNECTION_ERROR_RE =
  /failed to lookup address|dns error|enotfound|etimedout|econnreset|ehostunreach|network is unreachable|timed out|socket closed before opening|connection closed without a close frame|closed with 1006|without confirming the final transcription|tls|certificate|broken pipe|unexpected eof|fetch failed|network error/i

function classifyProviderError(message: string): DictationErrorKind {
  if (CREDITS_ERROR_RE.test(message)) return 'insufficientCredits'
  if (RATE_LIMIT_ERROR_RE.test(message)) return 'rateLimit'
  if (/EMAIL_NOT_VERIFIED/i.test(message)) return 'emailNotVerified'
  if (/ACCOUNT_SUSPENDED|ACCOUNT_DELETED/i.test(message)) {
    return 'accountSuspended'
  }
  if (AUTH_ERROR_RE.test(message)) return 'auth'
  if (LOCAL_REFUSED_RE.test(message)) return 'localServerUnavailable'
  if (FINAL_TIMEOUT_RE.test(message)) return 'timeout'
  if (CONNECTION_ERROR_RE.test(message) || OS_CONNECTION_ERROR_RE.test(message))
    return 'connection'
  return 'provider'
}

/** The message key of a dictation failure; other errors carry their own text */
export function dictationErrorKey(error: unknown): string | undefined {
  return error instanceof DictationError
    ? DICTATION_ERROR_KEYS[error.kind]
    : undefined
}

/**
 * Whether a capture was refused because the dialog holds the sound: the desktop
 * error, or an error caused by it
 */
export function isCaptureBusyError(error: unknown): boolean {
  for (let current = error, depth = 0; current && depth < 4; depth += 1) {
    if (
      typeof current === 'object' &&
      'code' in current &&
      current.code === 'captureBusy'
    )
      return true
    current =
      current instanceof Error || (typeof current === 'object' && current)
        ? (current as { cause?: unknown }).cause
        : undefined
  }
  return false
}

/** `error` as `kind`, keeping what it said as the details */
export function asDictationError(
  kind: DictationErrorKind,
  error: unknown
): DictationError {
  if (error instanceof DictationError) return error
  const details = errorMessage(error)
  if (
    (kind === 'microphone' || kind === 'soundStart') &&
    isCaptureBusyError(error)
  )
    return new DictationError('captureBusy', details, details)
  const resolvedKind =
    kind === 'provider' ? classifyProviderError(details) : kind
  return new DictationError(resolvedKind, details, details)
}

const SELF_CONTAINED_KINDS: ReadonlySet<DictationErrorKind> = new Set([
  'captureBusy',
  'connection',
  'localServerUnavailable',
  'auth',
  'insufficientCredits',
  'rateLimit',
  'emailNotVerified',
  'accountSuspended',
  'incompleteConfig',
])

/**
 * What went wrong, in the user's language where the message is ours; the
 * details follow as they came
 */
export function describeDictationError(
  error: unknown,
  translate: (key: string, params?: Record<string, string>) => string
): string {
  const key = dictationErrorKey(error)
  if (!key) return errorMessage(error)
  const dictationError = error as DictationError
  if (
    dictationError.kind === 'missingKey' ||
    dictationError.kind === 'keyUnavailable'
  ) {
    return dictationError.message
  }
  const message = translate(key)
  if (SELF_CONTAINED_KINDS.has(dictationError.kind)) return message
  const details = dictationError.details?.trim()
  return details ? `${message}: ${details}` : message
}
