import { describe, expect, it } from 'vitest'

import { ensureSafeCorrection, isUnsafeCorrection } from './safe-replacement'

const isSafe = (source: string, result: string) => {
  try {
    ensureSafeCorrection(source, result)
    return true
  } catch (error) {
    if (!isUnsafeCorrection(error)) throw error
    return false
  }
}

describe('ensureSafeCorrection', () => {
  it.each([
    ['recieve the mesage', 'receive the message'],
    ['привет как дела', 'Привет, как дела?'],
    ['teh cat sat here', 'the cat sat here'],
    ['i dont know that', "I don't know that"],
    ['Its a good day', 'It’s a good day'],
    ['все еще жду', 'всё ещё жду'],
    ['I went home.Then slept', 'I went home. Then slept'],
    ['Each node has a parnet', 'Each node has a parent'],
    ['see file.txt, then run', 'see file.txt. Then run'],
    ['Visit https://example.com.', 'Visit https://example.com!'],
  ])('accepts a spelling or punctuation edit: %s', (source, result) => {
    expect(isSafe(source, result)).toBe(true)
  })

  it.each([
    ['I will not go', 'I will now go'],
    ['Yes, I agree.', 'No, I disagree.'],
    ['I will go', 'I will not go'],
    ['Line one\nline two', 'Line one\n\nline two'],
    ['- item one', 'item one'],
    ['wait 15 minutes', 'wait 50 minutes'],
    ['open config.json now', 'open config.yaml now'],
    ['npm instal it', 'npm install it'],
    ['run `pnpm tset`', 'run `pnpm test`'],
    ['the cat sat', 'the cats sat'],
  ])('sends a wider edit for review: %s', (source, result) => {
    expect(isSafe(source, result)).toBe(false)
  })

  it('fails an empty correction', () => {
    expect(() => ensureSafeCorrection('text', ' ')).toThrow()
  })
})
