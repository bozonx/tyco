import { AiError, chunkText } from '@bozonx/ai-kit'

const PROTECTED_PATTERN =
  /```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`|https?:\/\/[^\s<>()]+|<!--[\s\S]*?-->|<\/?(?:[a-zA-Z][a-zA-Z0-9:-]*)(?:\s+[a-zA-Z_:][a-zA-Z0-9_:.-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>|\{\{[^{}]+\}\}|\$\{[^{}]+\}|\{[A-Za-z_][A-Za-z0-9_.-]*\}|(?<![\p{L}\p{N}])%(?:\d+\$)?[A-Za-z](?![A-Za-z])|%[A-Za-z0-9_]+%/gu

export interface ProtectedText {
  text: string
  restore: (translated: string) => string
}

interface ProtectedChunk extends ProtectedText {
  source: string
  context: string
}

/** Masks indivisible spans before selecting provider request boundaries. */
export function chunkProtectedTranslationText(
  source: string,
  limit: number,
  keptTerms: readonly string[] = []
): ProtectedChunk[] {
  const { text, values, prefix } = maskTranslationText(source, keptTerms)
  const pattern = new RegExp(`${prefix}(\\d+)__`, 'g')
  const tokens = [...text.matchAll(pattern)]
  const chunks: ProtectedChunk[] = []
  let start = 0
  let tokenIndex = 0
  while (start < text.length) {
    const window = text.slice(start, start + limit + 1)
    const offset = start + chunkText(window, limit)[0].length
    while (
      tokenIndex < tokens.length &&
      tokens[tokenIndex].index + tokens[tokenIndex][0].length <= offset
    )
      tokenIndex += 1
    const token = tokens[tokenIndex]
    let end = token && token.index < offset ? token.index : offset
    // A hard cut must keep UTF-16 surrogate pairs together.
    const next = text.charCodeAt(end)
    if (
      next >= 0xdc00 &&
      next <= 0xdfff &&
      /[\uD800-\uDBFF]/.test(text[end - 1])
    )
      end -= 1
    if (end <= start) {
      throw new AiError(
        'context_length',
        'Translation chunk cannot fit a protected span'
      )
    }
    const masked = text.slice(start, end)
    chunks.push({
      text: masked,
      source: masked.replace(
        pattern,
        (_, index: string) => values[Number(index)]
      ),
      context: masked.replace(pattern, ' '),
      restore: makeRestorer(masked, prefix, values),
    })
    start = end
  }
  return chunks
}

export function protectTranslationText(
  source: string,
  keptTerms: readonly string[] = []
): ProtectedText {
  const { text, values, prefix } = maskTranslationText(source, keptTerms)
  return { text, restore: makeRestorer(text, prefix, values) }
}

export function protectedTranslationValues(
  source: string,
  keptTerms: readonly string[]
): readonly string[] {
  return maskTranslationText(source, keptTerms).values
}

function maskTranslationText(source: string, keptTerms: readonly string[]) {
  const values: string[] = []
  let prefix = '__TYCO_PROTECTED_'
  while (source.includes(prefix)) prefix = `_${prefix}`
  const terms = keptTerms.filter(Boolean).sort((a, b) => b.length - a.length)
  const pattern = terms.length
    ? new RegExp(
        `${PROTECTED_PATTERN.source}|(?<![\\p{L}\\p{N}_])(?:${terms.map(escapeForRegExp).join('|')})(?![\\p{L}\\p{N}_])`,
        'gu'
      )
    : PROTECTED_PATTERN
  const text = source.replace(pattern, (value) => {
    const index = values.push(value) - 1
    return `${prefix}${index}__`
  })
  return { text, values, prefix }
}

function makeRestorer(text: string, prefix: string, values: readonly string[]) {
  const exact = new RegExp(`${prefix}(\\d+)__`, 'g')
  const expected = [...text.matchAll(exact)].map((match) => match[1])
  const leading = /^_+/.exec(prefix)![0]
  const tolerant = new RegExp(
    `${leading}\\s*TYCO[\\s_]*PROTECTED[\\s_]*(\\d+)\\s*(?:__|_[\\s]*_)`,
    'gi'
  )
  return (translated: string) => {
    const normalized = translated.replace(tolerant, `${prefix}$1__`)
    const actual = new Set(expected)
    let unexpectedCount = 0
    for (const match of normalized.matchAll(exact)) {
      if (!actual.delete(match[1])) unexpectedCount += 1
    }
    if (actual.size || unexpectedCount) {
      throw new AiError(
        'invalid_output',
        `Translation changed ${Math.max(actual.size, unexpectedCount)} protected token(s)`
      )
    }
    return normalized.replace(
      exact,
      (_, index: string) => values[Number(index)]
    )
  }
}

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
