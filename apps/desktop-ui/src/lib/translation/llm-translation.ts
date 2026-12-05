import { AiError, buildPrompt } from '@bozonx/ai-kit'
import {
  detectTranslationProblems,
  renderGlossaryForPrompt,
  renderProblemsForPrompt,
  selectGlossaryForText,
  type GlossaryEntry,
  type TranslationProblem,
} from '@bozonx/ai-kit/translate'

import { cleanLlmOutput } from '../llm/llm-output'
import { ESTIMATED_CHARACTERS_PER_TOKEN } from '../llm/token-estimate'
import { chunkProtectedTranslationText } from './protected-text'
import { translationLanguageLabel } from './translation-languages'
import {
  normalizeLanguage,
  restoreChunkWhitespace,
  type FirstPass,
  type TranslationClientDependencies,
  type TranslationRunOptions,
  type TranslationPair,
} from './translation-pass'

const LLM_CHUNK_LIMIT_CHARACTERS = 36_000
const LLM_REPAIR_COMBINED_LIMIT = 48_000
/**
 * Tokens a character of a chunk may take, at worst (a script like Chinese is
 * near a token per character). A translation pass holds the source and its
 * translation in its context, a repair pass also the earlier translation; the
 * answer holds one translation
 */
const TRANSLATE_CONTEXT_TOKENS_PER_CHUNK_CHARACTER = 2
const REPAIR_CONTEXT_TOKENS_PER_CHUNK_CHARACTER = 3
const OUTPUT_TOKENS_PER_CHUNK_CHARACTER = 1
const CHUNK_MARGIN_TOKENS = 512
/** The end of the previous chunk a chunk is sent with, for its context */
const PRECEDING_CONTEXT_CHARACTERS = 400
/** Added to a chunk asked again after an answer that was no translation */
const RETRY_INSTRUCTION =
  'Your previous answer was rejected: it was empty or changed the protected tokens. Return the full translation and copy every __TYCO_PROTECTED_N__ token exactly once, unchanged.'
/** A smaller chunk means the instructions leave no room for the text */
const MIN_LLM_CHUNK_CHARACTERS = 128

/** One LLM call of a pass over a text cut into chunks */
interface LlmChunkRequest {
  /** The source text of the chunk */
  source: string
  /** The glossary entries that apply to the chunk */
  system: string
  user: string
  /** Puts back what the request kept out of the model's reach */
  restore?: (translated: string) => string
  isProtectedOnly?: boolean
}

/**
 * Sends one request per chunk and joins the answers, with the chunk whitespace
 * and the kept glossary terms restored
 */
async function runLlmChunks<T>(
  deps: TranslationClientDependencies,
  options: TranslationRunOptions,
  chunks: readonly T[],
  requestOf: (chunk: T, index: number) => LlmChunkRequest
): Promise<FirstPass> {
  const pairs: TranslationPair[] = []
  let detectedProvider = 'llm'
  let detectedModel: string | undefined
  const send = async (
    request: LlmChunkRequest,
    isRetry = false
  ): Promise<string> => {
    options.signal?.throwIfAborted()
    const result = await deps.runLlm(
      {
        system: isRetry
          ? `${request.system}\n\n${RETRY_INSTRUCTION}`
          : request.system,
        messages: [{ role: 'user', content: request.user }],
      },
      options.signal,
      {
        onModel: (info) => {
          detectedProvider = info.provider
          detectedModel = info.model
        },
      }
    )
    options.signal?.throwIfAborted()
    try {
      const cleaned = cleanLlmOutput(result, request.source).trim()
      ensureTranslationOutput(cleaned, request.source)
      return request.restore ? request.restore(cleaned) : cleaned
    } catch (error) {
      // a model slips now and then: one more answer, before a long text
      // fails over a token of one chunk
      if (isRetry || !(error instanceof AiError)) throw error
      if (error.kind !== 'invalid_output') throw error
      return send(request, true)
    }
  }
  for (const [index, chunk] of chunks.entries()) {
    const request = requestOf(chunk, index)
    const result = request.isProtectedOnly
      ? request.source
      : await send(request)
    pairs.push({
      source: request.source,
      translated: restoreChunkWhitespace(request.source, result),
    })
  }
  return {
    translation: pairs.map(({ translated }) => translated).join(''),
    pairs,
    provider: detectedProvider,
    ...(detectedModel ? { model: detectedModel } : {}),
  }
}

export function translateWithLlm(
  deps: TranslationClientDependencies,
  text: string,
  options: TranslationRunOptions,
  glossary: GlossaryEntry[],
  reviewChunkLimit?: number
): Promise<FirstPass> {
  const applicableGlossary = selectGlossaryForText(glossary, text)
  const limit = llmChunkLimit(
    deps,
    options,
    TRANSLATE_CONTEXT_TOKENS_PER_CHUNK_CHARACTER,
    applicableGlossary
  )
  if (limit < MIN_LLM_CHUNK_CHARACTERS)
    throw new AiError(
      'context_length',
      'The translation instructions exceed the language model context'
    )
  const chunks = chunkProtectedTranslationText(
    text,
    Math.min(reviewChunkLimit ?? limit, limit),
    applicableGlossary
      .filter((entry) => entry.doNotTranslate)
      .map((entry) => entry.term)
  )
  return runLlmChunks(deps, options, chunks, (chunk, index) => {
    const applicable = selectGlossaryForText(glossary, chunk.source)
    const preceding =
      index > 0 ? precedingContext(chunks[index - 1]!.context) : undefined
    const isProtected = chunk.text !== chunk.source
    const prompt = buildPrompt({
      system: translationSystem(options, applicable),
      data: [
        ...(preceding
          ? [{ source: 'preceding_text', content: preceding }]
          : []),
        ...(options.dialogContext
          ? [{ source: 'dialog_context', content: options.dialogContext }]
          : []),
        { source: 'source_text', content: chunk.text },
      ],
    })
    const notes = [
      preceding
        ? 'The preceding_text block is the end of the text before it, given only for context: do not translate it.'
        : '',
      isProtected
        ? 'Copy every token like __TYCO_PROTECTED_0__ unchanged, where it belongs in the translation.'
        : '',
    ]
      .filter(Boolean)
      .join(' ')
    return {
      source: chunk.source,
      isProtectedOnly: !chunk.context.trim(),
      system: prompt.system,
      ...(isProtected && { restore: chunk.restore }),
      user: `Translate the source_text block to ${translationLanguageLabel(options.targetLanguage, 'en')} (${normalizeLanguage(options.targetLanguage)}). Preserve Markdown, line breaks, URLs, placeholders and emoji.${notes ? ` ${notes}` : ''} Return only the translation.\n\n${prompt.data}`,
    }
  })
}

/** The end of a chunk, cut at a word, that the next chunk is sent with */
function precedingContext(chunk: string): string {
  if (chunk.length <= PRECEDING_CONTEXT_CHARACTERS) return chunk.trim()
  const tail = chunk.slice(-PRECEDING_CONTEXT_CHARACTERS)
  const wordStart = tail.search(/\s/)
  return (wordStart === -1 ? tail : tail.slice(wordStart)).trim()
}

/** Leave room for an aligned correction when the model can review the text. */
export function reviewableChunkLimit(
  deps: TranslationClientDependencies,
  source: string,
  options: TranslationRunOptions,
  glossary: GlossaryEntry[],
  rules: string
): number | undefined {
  const limit = llmChunkLimit(
    deps,
    options,
    REPAIR_CONTEXT_TOKENS_PER_CHUNK_CHARACTER,
    selectGlossaryForText(glossary, source),
    rules
  )
  return limit >= MIN_LLM_CHUNK_CHARACTERS
    ? Math.min(limit, Math.floor(LLM_REPAIR_COMBINED_LIMIT / 2))
    : undefined
}

export function repairWithLlm(
  deps: TranslationClientDependencies,
  first: FirstPass,
  problems: TranslationProblem[],
  options: TranslationRunOptions,
  glossary: GlossaryEntry[],
  qualityGateRules: string
): Promise<FirstPass> {
  const { pairs } = first
  const requests = pairs.map((pair) => {
    const applicable = selectGlossaryForText(glossary, pair.source)
    const protectedChunks = chunkProtectedTranslationText(
      pair.source,
      Math.max(128, pair.source.length),
      applicable
        .filter((entry) => entry.doNotTranslate)
        .map((entry) => entry.term)
    )
    if (
      protectedChunks.every(({ context }) => !context.trim()) &&
      pair.source === pair.translated
    )
      return {
        source: pair.source,
        isProtectedOnly: true,
        system: '',
        user: '',
      }
    const chunkProblems =
      pairs.length > 1
        ? detectTranslationProblems({
            source: pair.source,
            translated: pair.translated,
            sourceLang: options.sourceLanguage ?? first.detectedSourceLanguage,
            targetLang: options.targetLanguage,
            glossary: applicable,
          })
        : problems
    const extraInstructions = [
      qualityGateRules.trim()
        ? `User instructions for the correction pass:\n${qualityGateRules.trim()}`
        : '',
      renderProblemsForPrompt(chunkProblems),
    ]
      .filter(Boolean)
      .join('\n\n')
    const limit = Math.min(
      LLM_REPAIR_COMBINED_LIMIT,
      llmChunkLimit(
        deps,
        options,
        REPAIR_CONTEXT_TOKENS_PER_CHUNK_CHARACTER,
        applicable,
        extraInstructions
      ) * 2
    )
    const combinedLength = pair.source.length + pair.translated.length
    if (Math.max(combinedLength, pair.translated.length * 2) > limit) {
      throw new AiError(
        'context_length',
        'An aligned translation chunk is too large to review'
      )
    }
    const prompt = buildPrompt({
      system: [translationSystem(options, applicable), extraInstructions]
        .filter(Boolean)
        .join('\n\n'),
      data: [
        { source: 'source_text', content: pair.source },
        { source: 'translation', content: pair.translated },
      ],
    })
    return {
      source: pair.source,
      system: prompt.system,
      user: `The translation block is a translation of the source_text block into ${translationLanguageLabel(options.targetLanguage, 'en')} (${normalizeLanguage(options.targetLanguage)}). ${repairInstruction(chunkProblems)} Preserve everything that is already correct and return only the repaired translation.\n\n${prompt.data}`,
    }
  })
  return runLlmChunks(deps, options, requests, (request) => request)
}

function translationSystem(
  options: TranslationRunOptions,
  glossary: GlossaryEntry[]
): string {
  return [
    'Translate faithfully while preserving meaning and tone. Translate only natural-language text; preserve all source formatting and document structure.',
    'Preserve Markdown syntax exactly: heading levels, emphasis markers, strikethrough, blockquotes, list markers and numbering, task checkboxes, tables and separators, links, images, and code fences with their language tags. Keep line breaks, blank lines, indentation and whitespace used for formatting. Do not remove, normalize or render markup, and do not add formatting or wrap the translation in a new code fence.',
    'Keep code blocks, inline code, URLs, link destinations, placeholders, HTML tags and attributes unchanged. Translate human-readable link labels and image descriptions while preserving their surrounding syntax. During correction, restore any source formatting missing from the translation.',
    options.sourceLanguage && options.sourceLanguage !== 'auto'
      ? `Source language: ${translationLanguageLabel(options.sourceLanguage, 'en')} (${options.sourceLanguage}).`
      : '',
    options.instructions?.trim() ?? '',
    options.rules?.trim() ? `User instructions:\n${options.rules.trim()}` : '',
    renderGlossaryForPrompt(
      glossary,
      normalizeLanguage(options.targetLanguage)
    ),
  ]
    .filter(Boolean)
    .join('\n\n')
}

function ensureTranslationOutput(result: string, source: string): void {
  if (source.trim() && !result.trim()) {
    throw new AiError(
      'invalid_output',
      'The translation provider returned an empty result'
    )
  }
}

function repairInstruction(problems: TranslationProblem[]): string {
  return problems.length > 0
    ? 'Fix only the listed problems.'
    : 'Review it once and fix any translation errors you find.'
}

/** Reserve context for instructions and an expanded translation, conservatively. */
function llmChunkLimit(
  deps: TranslationClientDependencies,
  options: TranslationRunOptions,
  contextTokensPerCharacter: number,
  glossary: GlossaryEntry[] = [],
  extraInstructions = ''
): number {
  if (!deps.getLlmLimits) return LLM_CHUNK_LIMIT_CHARACTERS
  const { contextWindowTokens: context, maxOutputTokens } = deps.getLlmLimits()
  const baseInstructions =
    translationSystem(options, glossary).length +
    (options.dialogContext?.length ?? 0) +
    extraInstructions.length
  const estimatedInstructionTokens =
    Math.ceil(
      (baseInstructions + PRECEDING_CONTEXT_CHARACTERS) /
        ESTIMATED_CHARACTERS_PER_TOKEN
    ) + 200
  const availableContextTokens =
    context - estimatedInstructionTokens - CHUNK_MARGIN_TOKENS
  const characters = Math.floor(
    availableContextTokens / contextTokensPerCharacter
  )
  return Math.min(
    LLM_CHUNK_LIMIT_CHARACTERS,
    characters,
    Math.floor(maxOutputTokens / OUTPUT_TOKENS_PER_CHUNK_CHARACTER)
  )
}
