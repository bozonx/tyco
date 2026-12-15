import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isSensitivePath } from '../src/sensitive-files.ts'
import { keepSurroundingWhitespace } from '../src/text-whitespace.ts'

test('preserves the original whitespace around a generated replacement', () => {
  assert.equal(
    keepSurroundingWhitespace('\n\tbefore  ', '  after\n'),
    '\n\tafter  '
  )
  assert.equal(keepSurroundingWhitespace('before', '  after  '), 'after')
})

test('checks sensitive path components and honors exceptions', () => {
  const patterns = ['.env*', '!.env.example', '.ssh']
  assert.equal(isSensitivePath(patterns, 'project/.ENV.local'), true)
  assert.equal(isSensitivePath(patterns, 'project/.env.example'), false)
  assert.equal(isSensitivePath(patterns, 'project/.ssh/config'), true)
  assert.equal(isSensitivePath(patterns, 'project/env.txt'), false)
})
