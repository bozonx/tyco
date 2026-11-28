import {
  DEFAULT_SENSITIVE_FILE_PATTERNS,
  isSensitivePath,
  matchesNameGlob,
  normalizeSensitiveFilePattern,
  sensitiveFilePatternsOf,
  sensitiveFileRules,
} from '@tyco/shared'
import { describe, expect, it } from 'vitest'

import cases from '../../../../../packages/shared/fixtures/sensitive-files.json'

// the rules of `@tyco/shared`, checked on the cases Rust checks too
describe('sensitive files', () => {
  it.each(cases.globs)(
    'matches $glob on "$name"',
    ({ glob, name, matches }) => {
      expect(matchesNameGlob(glob, name)).toBe(matches)
    }
  )

  it.each(cases.paths)('tells $path', ({ path, skip, isSensitive }) => {
    expect(isSensitivePath(DEFAULT_SENSITIVE_FILE_PATTERNS, path, skip)).toBe(
      isSensitive
    )
  })

  it.each(cases.normalized)(
    'normalizes "$pattern"',
    ({ pattern, normalized }) => {
      expect(normalizeSensitiveFilePattern(pattern)).toBe(normalized)
    }
  )

  it('reads patterns from lines and fills the defaults', () => {
    expect(sensitiveFilePatternsOf(' .env\n\n*.pem\r\n.env\nkeys/a\n')).toEqual(
      ['.env', '*.pem']
    )
    expect(sensitiveFileRules(undefined)).toEqual({
      access: 'ask',
      patterns: DEFAULT_SENSITIVE_FILE_PATTERNS,
    })
    expect(sensitiveFileRules({ access: 'deny', patterns: [] })).toEqual({
      access: 'deny',
      patterns: [],
    })
  })
})
