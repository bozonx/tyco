import { describe, expect, it } from 'vitest'

import {
  VOICE_INSERT_CONTINUATION_MS,
  createVoiceInsertSpacing,
} from './voice-insert-spacing'

function setup() {
  let time = 1_000
  const spacing = createVoiceInsertSpacing({ now: () => time })
  return { spacing, wait: (ms: number) => (time += ms) }
}

describe('voice insert spacing', () => {
  it('separates a dictation from the last one in the same window', () => {
    const { spacing } = setup()
    expect(spacing.textToInsert('w1', 'Hello.')).toBe('Hello.')
    spacing.remember('w1', 'Hello.')
    expect(spacing.textToInsert('w1', 'How are you')).toBe(' How are you')
  })

  it('adds nothing after whitespace or before closing punctuation', () => {
    const { spacing } = setup()
    spacing.remember('w1', 'Hello\n')
    expect(spacing.textToInsert('w1', 'world')).toBe('world')
    spacing.remember('w1', 'Hello')
    expect(spacing.textToInsert('w1', ', world')).toBe(', world')
    expect(spacing.textToInsert('w1', ' world')).toBe(' world')
  })

  it('starts anew in another window, after a pause or without a window', () => {
    const { spacing, wait } = setup()
    spacing.remember('w1', 'Hello')
    expect(spacing.textToInsert('w2', 'world')).toBe('world')
    expect(spacing.textToInsert(null, 'world')).toBe('world')
    wait(VOICE_INSERT_CONTINUATION_MS + 1)
    expect(spacing.textToInsert('w1', 'world')).toBe('world')
    spacing.remember(null, 'Hello')
    wait(-VOICE_INSERT_CONTINUATION_MS)
    expect(spacing.textToInsert('w1', 'world')).toBe('world')
  })

  it('keeps scripts without spaces together', () => {
    const { spacing } = setup()
    spacing.remember('w1', '你好')
    expect(spacing.textToInsert('w1', '世界')).toBe('世界')
  })
})
