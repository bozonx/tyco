import { LlmError } from '../llm/llm-client'
import { protectedTextTokens } from '../text/protected-text-tokens'

const MARKDOWN_PREFIX = /^([\t ]*)(#{1,6}(?=\s)|>+|[-*+](?=\s)|\d+[.)](?=\s))/

const lineShape = (text: string) =>
  text
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => {
      if (!line.trim()) return ''
      return line.match(MARKDOWN_PREFIX)?.[0] ?? 'text'
    })

/** Reject obvious omissions and structural changes before automatic insertion. */
export function ensureSafeCorrection(source: string, result: string): void {
  if (!result.trim())
    throw new LlmError(
      'invalid_output',
      'The model returned an empty correction'
    )

  const sourceLength = source.trim().length
  const resultLength = result.trim().length
  if (
    (sourceLength >= 40 && resultLength < sourceLength / 2) ||
    JSON.stringify(lineShape(source)) !== JSON.stringify(lineShape(result)) ||
    JSON.stringify(protectedTextTokens(source)) !==
      JSON.stringify(protectedTextTokens(result))
  ) {
    throw new LlmError('unsafe_correction', '')
  }
}
