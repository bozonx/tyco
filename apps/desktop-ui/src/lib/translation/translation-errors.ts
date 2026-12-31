import { AiError } from '@bozonx/ai-kit'
import { withErrorDetail } from '../errors/error-detail'
import { LlmError } from '../llm/llm-client'
import { llmErrorKey } from '../llm/llm-errors'

/** DeepL answers this when the character quota of the plan is used up */
const QUOTA_EXCEEDED_STATUS = 456
/**
 * How providers word a used up quota or a plan that does not pay for more:
 * Google answers 403 with "Daily Limit Exceeded" or "Quota exceeded", or that
 * the API "requires billing to be enabled"
 */
const QUOTA_PATTERN =
  /(?:^|[^a-z])quota(?:$|[^a-z])|character limit|limit exceeded|resource[_ ]exhausted|\bbilling\b/i
const UNSUPPORTED_LANGUAGE_PATTERN =
  /(?:unsupported|not supported|does not support).*\blanguage\b|\blanguage\b.*(?:unsupported|not supported)/i

/**
 * A failed translation; keeps the provider's own error, so the message can say
 * what the translator, not just any LLM, ran into
 */
export class TranslationError extends Error {
  constructor(readonly failure: unknown) {
    super(failure instanceof Error ? failure.message : String(failure), {
      cause: failure,
    })
    this.name = 'TranslationError'
  }
}

export class SameTranslationLanguageError extends Error {
  constructor() {
    super('The source and target languages are the same')
    this.name = 'SameTranslationLanguageError'
  }
}

/** The chosen provider cannot translate from or into the picked language */
export class UnsupportedTranslationLanguageError extends AiError {
  constructor(provider: string) {
    super(
      'invalid_request',
      'The translation provider does not support the selected language',
      { provider }
    )
    this.name = 'UnsupportedTranslationLanguageError'
  }
}

export function translationErrorKey(error: unknown): string {
  if (error instanceof TranslationError)
    return translationErrorKey(error.failure)
  if (error instanceof SameTranslationLanguageError)
    return 'toast.sameTranslationLanguage'
  // An answer that is no translation, e.g. with its protected parts broken
  if (
    (error instanceof LlmError || error instanceof AiError) &&
    error.kind === 'invalid_output'
  )
    return 'translationErrors.invalidOutput'
  // The LLM translator fails like any other LLM task, and says why the same way
  if (error instanceof LlmError) return llmErrorKey(error.kind)
  if (error instanceof UnsupportedTranslationLanguageError)
    return 'translationErrors.unsupportedLanguage'
  if (!(error instanceof AiError)) return 'translationErrors.unknown'
  // A used up quota comes as 456 (DeepL), 429 or even 403 (Google): told by
  // its wording before a 403 is taken for a bad key or a 429 for a burst
  if (
    (error.kind === 'auth' ||
      error.kind === 'rate_limit' ||
      error.kind === 'invalid_request' ||
      error.kind === 'unknown') &&
    (error.status === QUOTA_EXCEEDED_STATUS ||
      QUOTA_PATTERN.test(error.message))
  )
    return 'translationErrors.quotaExceeded'

  switch (error.kind) {
    case 'auth':
      return 'translationErrors.auth'
    case 'rate_limit':
      return llmErrorKey(error.kind)
    case 'provider_unavailable':
    case 'stream_interrupted':
    case 'timeout':
      return 'translationErrors.unavailable'
    case 'context_length':
    case 'content_filter':
      return llmErrorKey(error.kind)
    default:
      break
  }
  if (UNSUPPORTED_LANGUAGE_PATTERN.test(error.message))
    return 'translationErrors.unsupportedLanguage'
  if (error.kind === 'invalid_request')
    return 'translationErrors.invalidRequest'
  return 'translationErrors.unknown'
}

export function formatTranslationError(
  error: unknown,
  translate: (key: string) => string
): string {
  const key = translationErrorKey(error)
  const failure = error instanceof TranslationError ? error.failure : error
  if (failure instanceof SameTranslationLanguageError) return translate(key)
  const detail = failure instanceof Error ? failure.message : String(failure)
  return withErrorDetail(translate(key), detail)
}
