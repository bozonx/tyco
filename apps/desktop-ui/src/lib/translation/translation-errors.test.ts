import { describe, expect, it } from 'vitest'
import { AiError } from '@bozonx/ai-kit'
import { LlmError } from '../llm/llm-client'
import {
  TranslationError,
  UnsupportedTranslationLanguageError,
  formatTranslationError,
  translationErrorKey,
} from './translation-errors'

describe('translation errors', () => {
  it('maps DeepL quota exceeded to translationErrors.quotaExceeded', () => {
    const error = new AiError(
      'invalid_request',
      'DeepL translation quota is exhausted',
      { status: 456 }
    )
    expect(translationErrorKey(error)).toBe('translationErrors.quotaExceeded')
    expect(
      translationErrorKey(
        new AiError('rate_limit', 'BYOK_PROVIDER_QUOTA_EXCEEDED', {
          status: 429,
        })
      )
    ).toBe('translationErrors.quotaExceeded')
  })

  it('maps unsupported language to translationErrors.unsupportedLanguage', () => {
    const error = new AiError('invalid_request', 'Language xx is not supported')
    expect(translationErrorKey(error)).toBe(
      'translationErrors.unsupportedLanguage'
    )
  })

  it('maps invalid credentials to translationErrors.auth', () => {
    const error = new AiError('auth', 'Invalid API key')
    expect(translationErrorKey(error)).toBe('translationErrors.auth')
  })

  it('formats translation error with translated label and detail', () => {
    const error = new AiError('auth', 'Key rejected')
    const formatted = formatTranslationError(error, (key) => `[${key}]`)
    expect(formatted).toBe('[translationErrors.auth]\nKey rejected')
  })

  it('explains an LLM translator failure like any other LLM task', () => {
    expect(
      translationErrorKey(
        new LlmError('no_model', 'No language model is configured')
      )
    ).toBe('llmErrors.noModel')
    expect(
      translationErrorKey(new LlmError('timeout', 'The request timed out'))
    ).toBe('llmErrors.timeout')
  })

  it('does not take a token or context limit for a quota or a language', () => {
    expect(
      translationErrorKey(
        new AiError(
          'context_length',
          'The translation instructions exceed the language model context'
        )
      )
    ).toBe('llmErrors.contextLength')
    expect(
      translationErrorKey(
        new AiError('invalid_request', 'Request size limit reached')
      )
    ).toBe('translationErrors.invalidRequest')
  })

  it('names a language the provider refuses', () => {
    expect(
      translationErrorKey(
        new AiError(
          'invalid_request',
          'The translation provider does not support the selected language'
        )
      )
    ).toBe('translationErrors.unsupportedLanguage')
  })

  it('keeps the translator failure when wrapped for a tool', () => {
    const error = new TranslationError(
      new AiError('invalid_request', 'quota', { status: 456 })
    )
    expect(translationErrorKey(error)).toBe('translationErrors.quotaExceeded')
    expect(formatTranslationError(error, (key) => key)).toContain('quota')
  })

  it('tells a burst rate limit apart from a used up quota', () => {
    expect(
      translationErrorKey(new AiError('rate_limit', 'Too many requests'))
    ).toBe('llmErrors.rateLimit')
  })

  it('names an unsupported language by the error type', () => {
    expect(
      translationErrorKey(new UnsupportedTranslationLanguageError('deepl'))
    ).toBe('translationErrors.unsupportedLanguage')
  })
  it('takes a Google 403 about a quota or billing for a quota, not a bad key', () => {
    for (const message of [
      'Daily Limit Exceeded',
      'Quota exceeded for quota metric',
      'This API method requires billing to be enabled',
    ])
      expect(
        translationErrorKey(new AiError('auth', message, { status: 403 }))
      ).toBe('translationErrors.quotaExceeded')
    expect(
      translationErrorKey(
        new AiError('auth', 'API key not valid', { status: 403 })
      )
    ).toBe('translationErrors.auth')
  })

  it('does not take any mention of a subscription for a quota', () => {
    expect(
      translationErrorKey(
        new AiError('invalid_request', 'Unknown subscription plan field')
      )
    ).toBe('translationErrors.invalidRequest')
  })

  it('names an unusable answer of a machine or a model', () => {
    expect(
      translationErrorKey(
        new AiError(
          'invalid_output',
          'Translation changed 1 protected token(s)'
        )
      )
    ).toBe('translationErrors.invalidOutput')
    expect(
      translationErrorKey(new LlmError('invalid_output', 'foreign_script'))
    ).toBe('translationErrors.invalidOutput')
  })
})
