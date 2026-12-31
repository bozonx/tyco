import { describe, expect, it } from 'vitest'

import {
  asDictationError,
  describeDictationError,
  DictationError,
  isRetryableDictationError,
  isSettingsFixableDictationError,
} from './dictation-error'

describe('dictation-error', () => {
  const translate = (key: string) => key

  it('classifies network and connection failures as connection errors without raw IO noise', () => {
    const dnsError = asDictationError(
      'provider',
      new Error(
        'IO error: failed to lookup address information: Temporary failure in name resolution'
      )
    )
    expect(dnsError.kind).toBe('connection')
    expect(describeDictationError(dnsError, translate)).toBe(
      'toast.sttConnectionFailed'
    )
    expect(isRetryableDictationError(dnsError)).toBe(true)
    expect(isSettingsFixableDictationError(dnsError)).toBe(false)

    const timeoutError = asDictationError(
      'provider',
      new Error('WebSocket handshake timed out')
    )
    expect(timeoutError.kind).toBe('connection')
    expect(describeDictationError(timeoutError, translate)).toBe(
      'toast.sttConnectionFailed'
    )
  })

  it('classifies connection refused as localServerUnavailable', () => {
    const refused = asDictationError(
      'provider',
      new Error('IO error: Connection refused (os error 111)')
    )
    expect(refused.kind).toBe('localServerUnavailable')
    expect(describeDictationError(refused, translate)).toBe(
      'toast.sttLocalServerUnavailable'
    )
    expect(isSettingsFixableDictationError(refused)).toBe(true)
    expect(isRetryableDictationError(refused)).toBe(true)
  })

  it('classifies localized Windows socket errors by their code', () => {
    // the system's message is in the user's language, its code is not
    expect(
      asDictationError(
        'provider',
        new Error('IO error: Подключение не установлено (os error 10061)')
      ).kind
    ).toBe('localServerUnavailable')
    expect(
      asDictationError(
        'provider',
        new Error('IO error: Этот хост неизвестен. (os error 11001)')
      ).kind
    ).toBe('connection')
    expect(
      asDictationError('provider', new Error('code (os error 100610)')).kind
    ).toBe('provider')
  })

  it('classifies 401/403 credentials failures as auth errors fixable in settings', () => {
    const auth = asDictationError(
      'provider',
      new Error('HTTP error: 401 Unauthorized')
    )
    expect(auth.kind).toBe('auth')
    expect(describeDictationError(auth, translate)).toBe('toast.sttAuthFailed')
    expect(isSettingsFixableDictationError(auth)).toBe(true)
    expect(isRetryableDictationError(auth)).toBe(false)

    for (const msg of ['403 ENTITLEMENT_DENIED', 'ENTITLEMENT_DENIED']) {
      const denied = asDictationError('provider', new Error(msg))
      expect(denied.kind).toBe('auth')
      expect(describeDictationError(denied, translate)).toBe(
        'toast.sttAuthFailed'
      )
      expect(isRetryableDictationError(denied)).toBe(false)
    }
  })

  it('classifies 429 and LIMIT_EXCEEDED as rateLimit', () => {
    for (const msg of ['HTTP error: 429 Too Many Requests', 'LIMIT_EXCEEDED']) {
      const limited = asDictationError('provider', new Error(msg))
      expect(limited.kind).toBe('rateLimit')
      expect(describeDictationError(limited, translate)).toBe(
        'llmErrors.rateLimit'
      )
      expect(isRetryableDictationError(limited)).toBe(false)
    }
  })

  it('classifies EMAIL_NOT_VERIFIED and ACCOUNT_SUSPENDED before generic auth', () => {
    const unverified = asDictationError(
      'provider',
      new Error('403 EMAIL_NOT_VERIFIED')
    )
    expect(unverified.kind).toBe('emailNotVerified')
    expect(describeDictationError(unverified, translate)).toBe(
      'llmErrors.emailNotVerified'
    )

    const suspended = asDictationError(
      'provider',
      new Error('403 ACCOUNT_SUSPENDED')
    )
    expect(suspended.kind).toBe('accountSuspended')
    expect(describeDictationError(suspended, translate)).toBe(
      'llmErrors.accountSuspended'
    )
  })

  it('classifies 402/4402/INSUFFICIENT_CREDITS as insufficientCredits', () => {
    for (const msg of [
      'HTTP error: 402',
      'closed with 4402: INSUFFICIENT_CREDITS',
      'INSUFFICIENT_CREDITS',
    ]) {
      const err = asDictationError('provider', new Error(msg))
      expect(err.kind).toBe('insufficientCredits')
      expect(describeDictationError(err, translate)).toBe(
        'llmErrors.insufficientCredits'
      )
      expect(isRetryableDictationError(err)).toBe(false)
      expect(isSettingsFixableDictationError(err)).toBe(false)
    }
  })

  it('preserves translated message for missingKey and keyUnavailable', () => {
    const missing = new DictationError('missingKey', 'Missing Deepgram key')
    expect(describeDictationError(missing, translate)).toBe(
      'Missing Deepgram key'
    )
    expect(isSettingsFixableDictationError(missing)).toBe(true)
    expect(isRetryableDictationError(missing)).toBe(false)

    const locked = new DictationError('keyUnavailable', 'Keychain locked')
    expect(describeDictationError(locked, translate)).toBe('Keychain locked')
    expect(isSettingsFixableDictationError(locked)).toBe(false)
  })

  it('tells a voice input that the dialog holds the sound', () => {
    const refusal = new Error('The sound is taken by the dialog', {
      cause: {
        code: 'captureBusy',
        message: 'The sound is taken by the dialog',
      },
    })
    const error = asDictationError('microphone', refusal)
    expect(error.kind).toBe('captureBusy')
    expect(describeDictationError(error, translate)).toBe(
      'toast.soundBusyWithDialog'
    )
    expect(asDictationError('microphone', new Error('no device')).kind).toBe(
      'microphone'
    )
  })
})
