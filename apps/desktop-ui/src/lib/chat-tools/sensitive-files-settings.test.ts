import { DEFAULT_SENSITIVE_FILE_PATTERNS } from '@tyco/shared'
import { describe, expect, it } from 'vitest'

import {
  hasDefaultSensitiveFilePatterns,
  withSensitiveFileAccess,
  withSensitiveFilePatterns,
} from './sensitive-files-settings'

describe('sensitive-files-settings', () => {
  const catalog = { sources: {}, tools: {} }

  it('stores what differs from the defaults only', () => {
    const denied = withSensitiveFileAccess(catalog, 'deny')
    expect(denied).toEqual({ ...catalog, sensitiveFiles: { access: 'deny' } })
    const named = withSensitiveFilePatterns(denied, ['.env'])
    expect(named.sensitiveFiles).toEqual({ access: 'deny', patterns: ['.env'] })
    expect(hasDefaultSensitiveFilePatterns(named)).toBe(false)

    const back = withSensitiveFileAccess(
      withSensitiveFilePatterns(named, DEFAULT_SENSITIVE_FILE_PATTERNS),
      'ask'
    )
    expect(back).toEqual(catalog)
    expect(hasDefaultSensitiveFilePatterns(back)).toBe(true)
  })

  it('keeps an empty list: nothing is then treated as a secret', () => {
    expect(withSensitiveFilePatterns(catalog, []).sensitiveFiles).toEqual({
      patterns: [],
    })
  })
})
