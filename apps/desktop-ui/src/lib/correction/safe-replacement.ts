import { LlmError } from '../llm/llm-client'
import { protectedTextTokens } from '../text/protected-text-tokens'

export const isUnsafeCorrection = (error: unknown): boolean =>
  error instanceof LlmError && error.kind === 'unsafe_correction'

const MARKDOWN_PREFIX = /^([\t ]*)(#{1,6}(?=\s)|>+|[-*+](?=\s)|\d+[.)](?=\s))/

const lineShape = (text: string) =>
  text
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => {
      if (!line.trim()) return null
      return line.match(MARKDOWN_PREFIX)?.[0] ?? line.match(/^[\t ]*/)?.[0]
    })

const words = (text: string) =>
  text.match(/[\p{L}\p{M}\p{N}]+(?:[’'][\p{L}\p{M}\p{N}]+)*/gu) ?? []

const APOSTROPHES = /['’]/gu

/** Case, Unicode form and the optional Russian ё do not make a word different */
const foldWord = (word: string) =>
  word.normalize('NFC').toLowerCase().replace(/ё/gu, 'е')

/** One letter added, removed or replaced, or two adjacent letters swapped */
function isSingleEdit(before: string, after: string): boolean {
  let index = 0
  while (before[index] === after[index]) index++
  const rest = before.slice(index)
  const replacement = after.slice(index)
  if (rest.length < replacement.length) return rest === replacement.slice(1)
  if (rest.length > replacement.length) return rest.slice(1) === replacement
  return rest.slice(1) === replacement.slice(1) || isSwap(rest, replacement)
}

const isSwap = (rest: string, replacement: string) =>
  rest.length >= 2 &&
  rest[0] === replacement[1] &&
  rest[1] === replacement[0] &&
  rest.slice(2) === replacement.slice(2)

function isSmallSpellingEdit(source: string, result: string): boolean {
  const before = foldWord(source)
  const after = foldWord(result)
  if (before === after) return true
  // a missing or extra apostrophe: dont → don't, its → it's
  if (before.replace(APOSTROPHES, '') === after.replace(APOSTROPHES, ''))
    return true
  // other edits of contractions and numbers can change the meaning
  if (/['’\p{N}]/u.test(before + after)) return false
  const length = Math.min(before.length, after.length)
  if (length < 3 || Math.abs(before.length - after.length) > 1) return false
  if (before.length !== after.length)
    return length >= 4 && isSingleEdit(before, after)
  let index = 0
  while (before[index] === after[index]) index++
  // in a short word one other letter makes another word (not → now); a swap
  // of two letters is a typo (teh → the)
  if (length < 4) return isSwap(before.slice(index), after.slice(index))
  return isSingleEdit(before, after)
}

function hasSmallEditsPerLine(source: string, result: string): boolean {
  const resultLines = result.trimEnd().split(/\r?\n/)
  return source
    .trimEnd()
    .split(/\r?\n/)
    .every((line, index) => {
      const before = words(line)
      const after = words(resultLines[index] ?? '')
      return (
        before.length === after.length &&
        before.every((word, position) =>
          isSmallSpellingEdit(word, after[position]!)
        )
      )
    })
}

/**
 * Only small spelling and punctuation edits are eligible for automatic
 * insertion.
 */
export function ensureSafeCorrection(source: string, result: string): void {
  if (!result.trim())
    throw new LlmError(
      'invalid_output',
      'The model returned an empty correction'
    )

  if (
    JSON.stringify(lineShape(source)) !== JSON.stringify(lineShape(result)) ||
    JSON.stringify(protectedTextTokens(source)) !==
      JSON.stringify(protectedTextTokens(result)) ||
    !hasSmallEditsPerLine(source, result)
  ) {
    throw new LlmError('unsafe_correction', '')
  }
}
