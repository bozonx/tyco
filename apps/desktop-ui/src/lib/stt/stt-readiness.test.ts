import type { SttProvider } from '@tyco/shared'
import { describe, expect, it, vi } from 'vitest'

import { assertSttKeyAvailable } from './stt-readiness'

describe('STT key readiness', () => {
  const translate = vi.fn(
    (key: string, params?: Record<string, string | number>) =>
      `${key}: ${params?.provider}`
  )

  it('accepts a usable stored billing key', () => {
    expect(() =>
      assertSttKeyAvailable(
        {
          'llm.billing': {
            origins: ['http://localhost:3011'],
            available: true,
          },
        },
        'billing',
        translate
      )
    ).not.toThrow()
    expect(translate).not.toHaveBeenCalled()
  })

  it('explains when billing sign-in is required', () => {
    expect(() => assertSttKeyAvailable({}, 'billing', translate)).toThrow(
      'settings.billingNotSignedIn'
    )
  })

  it('distinguishes an unavailable billing session from signed out', () => {
    expect(() =>
      assertSttKeyAvailable(
        {
          'llm.billing': {
            origins: ['http://localhost:3011'],
            available: false,
          },
        },
        'billing',
        translate
      )
    ).toThrow('settings.billingVaultUnavailable')
  })

  it('does not require a key for self-hosted sherpaOnnx', () => {
    expect(() =>
      assertSttKeyAvailable({}, 'sherpaOnnx', translate)
    ).not.toThrow()
  })

  it('does not accept inherited properties as saved keys', () => {
    expect(() =>
      assertSttKeyAvailable({}, 'toString' as SttProvider, translate)
    ).toThrow('toast.voiceKeyMissing: toString')
  })
})
