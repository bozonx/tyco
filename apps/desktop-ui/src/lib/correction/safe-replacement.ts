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

function isSmallSpellingEdit(source: string, result: string): boolean {
  const before = source.normalize('NFC').toLowerCase()
  const after = result.normalize('NFC').toLowerCase()
  if (before === after) return true
  // Short words and contractions can change meaning with a single letter.
  if (
    Math.min(before.length, after.length) < 4 ||
    Math.abs(before.length - after.length) > 1 ||
    /['’\p{N}]/u.test(before + after)
  )
    return false
  let index = 0
  while (before[index] === after[index]) index++
  const rest = before.slice(index)
  const replacement = after.slice(index)
  if (rest.length < replacement.length) return rest === replacement.slice(1)
  if (rest.length > replacement.length) return rest.slice(1) === replacement
  return (
    rest.slice(1) === replacement.slice(1) ||
    (rest[0] === replacement[1] &&
      rest[1] === replacement[0] &&
      rest.slice(2) === replacement.slice(2))
  )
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
