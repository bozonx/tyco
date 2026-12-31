import { AiError } from '@bozonx/ai-kit'
import {
  selectGlossaryForText,
  type GlossaryEntry,
} from '@bozonx/ai-kit/translate'
import { llmSecretId, type TranslationConfig } from '@tyco/shared'

import {
  DEFAULT_BILLING_MT_MODELS,
  type MachineTranslationProvider,
} from './billing-mt-models'
import { LlmError } from '../llm/llm-client'
import { chunkProtectedTranslationText } from './protected-text'
import {
  normalizeLanguage,
  restoreChunkWhitespace,
  type FirstPass,
  type TranslationClientDependencies,
  type TranslationRunOptions,
  type TranslationPair,
} from './translation-pass'

const MT_CHUNK_LIMIT_CHARACTERS = 4_500
/** Matches Billing `translateRequestSchema` `texts.max(128)` */
const MAX_BILLING_MT_TEXTS = 128
/** A protected token of a chunk, kept whole when the chunk is split */
const PROTECTED_TOKEN_PATTERN = /(_*__TYCO_PROTECTED_\d+__)/
/** A piece between protected tokens worth sending: it holds a word */
const isTranslatablePiece = (piece: string) =>
  !PROTECTED_TOKEN_PATTERN.test(piece) && /[\p{L}\p{N}]/u.test(piece)

/** The secret used for machine translation requests (always Billing) */
export const translationKitSecretId = (): string => llmSecretId('billing')

function normalizeBillingBaseUrl(value: string | undefined): string | null {
  try {
    const url = new URL(value?.trim() ?? '')
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username || url.password || url.search || url.hash) return null
    return url.href.replace(/\/$/, '')
  } catch {
    return null
  }
}

interface BillingTranslateResponse {
  translations: string[]
  detectedSourceLanguage?: string
  provider?: string
  model?: string
}

function toBillingMtError(
  status: number,
  bodyText: string,
  provider: string
): Error {
  let code = ''
  let detail = ''
  try {
    const parsed = JSON.parse(bodyText) as { code?: unknown; message?: unknown }
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.code === 'string') code = parsed.code
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        detail = parsed.message.trim()
      }
    }
  } catch {
    // Non-JSON error body
  }
  const message = detail || code || bodyText.trim() || `HTTP ${status}`

  if (status === 402 || code === 'INSUFFICIENT_CREDITS') {
    return new LlmError('insufficient_credits', message)
  }
  if (code === 'EMAIL_NOT_VERIFIED') {
    return new LlmError('email_not_verified', message)
  }
  if (code === 'ACCOUNT_SUSPENDED' || code === 'ACCOUNT_DELETED') {
    return new LlmError('account_suspended', message)
  }
  if (status === 403 || code === 'ENTITLEMENT_DENIED') {
    return new LlmError('entitlement_denied', message)
  }
  if (
    status === 429 ||
    code === 'LIMIT_EXCEEDED' ||
    code === 'PROVIDER_RATE_LIMITED' ||
    code === 'RATE_LIMITED' ||
    code === 'BYOK_PROVIDER_QUOTA_EXCEEDED'
  ) {
    return new AiError('rate_limit', message, { provider, status })
  }
  if (
    status === 401 ||
    code === 'INVALID_API_KEY' ||
    code === 'UNAUTHORIZED' ||
    code === 'BYOK_PROVIDER_AUTH_FAILED'
  ) {
    return new AiError('auth', message, { provider, status })
  }
  if (
    status === 400 ||
    code === 'INVALID_REQUEST' ||
    code === 'MODEL_NOT_FOUND'
  ) {
    return new AiError('invalid_request', message, { provider, status })
  }
  return new AiError('provider_unavailable', message, { provider, status })
}

export async function translateWithMachine(
  deps: TranslationClientDependencies,
  config: TranslationConfig,
  text: string,
  options: TranslationRunOptions,
  glossary: GlossaryEntry[],
  reviewChunkLimit?: number
): Promise<FirstPass> {
  const machineProvider: MachineTranslationProvider =
    config.provider === 'deepl' ? 'deepl' : 'google'
  const billingProvider =
    machineProvider === 'deepl' ? 'deepl' : 'google_translate'
  const billingModel =
    deps.getBillingMtModel?.(machineProvider) ??
    DEFAULT_BILLING_MT_MODELS[machineProvider]
  const baseUrl = normalizeBillingBaseUrl(deps.getBillingBaseUrl?.())
  if (!baseUrl) {
    throw new LlmError('config', 'Billing gateway URL is not configured')
  }
  let apiKey: string
  try {
    apiKey = await deps.keys.get('billing')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new AiError('auth', message || 'Not signed in to Billing', {
      provider: billingProvider,
      status: 401,
    })
  }
  if (!apiKey) {
    throw new AiError('auth', 'Not signed in to Billing', {
      provider: billingProvider,
      status: 401,
    })
  }

  const applicableGlossary = selectGlossaryForText(glossary, text)
  const keptTerms = applicableGlossary
    .filter((entry) => entry.doNotTranslate)
    .map((entry) => entry.term)
  const chunks = chunkProtectedTranslationText(
    text,
    Math.min(
      MT_CHUNK_LIMIT_CHARACTERS,
      reviewChunkLimit ?? MT_CHUNK_LIMIT_CHARACTERS
    ),
    keptTerms
  )
  const pairs: TranslationPair[] = []
  let detectedSourceLanguage: string | undefined
  let resultProvider: string = billingProvider
  let resultModel = config.provider === 'deepl' ? 'quality_optimized' : 'nmt'

  const translateChunk = async (
    texts: string[]
  ): Promise<BillingTranslateResponse> => {
    const translations: string[] = []
    let batchDetected: string | undefined
    let batchProvider: string | undefined
    let batchModel: string | undefined

    for (
      let offset = 0;
      offset < texts.length;
      offset += MAX_BILLING_MT_TEXTS
    ) {
      options.signal?.throwIfAborted()
      const batch = texts.slice(offset, offset + MAX_BILLING_MT_TEXTS)
      const response = await deps.transport.fetch(`${baseUrl}/translate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'X-Billing-Byok-Mode': 'auto',
        },
        body: JSON.stringify({
          model: billingModel,
          texts: batch,
          targetLanguage: normalizeLanguage(options.targetLanguage),
          ...(options.sourceLanguage && options.sourceLanguage !== 'auto'
            ? { sourceLanguage: normalizeLanguage(options.sourceLanguage) }
            : {}),
          // Tags, code and placeholders are protected already; HTML mode would
          // fold the line breaks and decode entities of a plain text
          format: 'text',
        }),
        ...(options.signal ? { signal: options.signal } : {}),
      })
      if (!response.ok) {
        const rawText = await response.text().catch(() => '')
        throw toBillingMtError(response.status, rawText, billingProvider)
      }
      const payload = (await response.json()) as {
        translations?: unknown
        detectedSourceLanguage?: unknown
        provider?: unknown
        model?: unknown
      }
      if (
        !payload ||
        typeof payload !== 'object' ||
        !Array.isArray(payload.translations) ||
        payload.translations.length !== batch.length ||
        !payload.translations.every((item) => typeof item === 'string')
      ) {
        throw new AiError(
          'invalid_output',
          'The translation provider returned an invalid response',
          { provider: billingProvider }
        )
      }
      translations.push(...(payload.translations as string[]))
      if (
        !batchDetected &&
        typeof payload.detectedSourceLanguage === 'string' &&
        payload.detectedSourceLanguage.trim()
      ) {
        batchDetected = payload.detectedSourceLanguage.trim()
      }
      if (typeof payload.provider === 'string' && payload.provider.trim()) {
        batchProvider = payload.provider.trim()
      }
      if (typeof payload.model === 'string' && payload.model.trim()) {
        batchModel = payload.model.trim()
      }
    }

    return {
      translations,
      ...(batchDetected ? { detectedSourceLanguage: batchDetected } : {}),
      ...(batchProvider ? { provider: batchProvider } : {}),
      ...(batchModel ? { model: batchModel } : {}),
    }
  }

  for (const chunk of chunks) {
    options.signal?.throwIfAborted()
    if (!chunk.context.trim()) {
      pairs.push({ source: chunk.source, translated: chunk.source })
      continue
    }
    const result = await translateChunk([chunk.text])
    options.signal?.throwIfAborted()
    detectedSourceLanguage ??= result.detectedSourceLanguage
    if (result.provider) resultProvider = result.provider
    if (result.model) resultModel = result.model
    let translated: string
    try {
      translated = chunk.restore(result.translations[0] ?? '')
    } catch (error) {
      if (!(error instanceof AiError) || error.kind !== 'invalid_output')
        throw error
      // the service mangled a protected token: the pieces between the tokens
      // go one by one, and the tokens never leave
      const pieces = chunk.text.split(PROTECTED_TOKEN_PATTERN)
      const sent = pieces.filter(isTranslatablePiece)
      const answer = sent.length ? await translateChunk(sent) : undefined
      options.signal?.throwIfAborted()
      let next = 0
      translated = chunk.restore(
        pieces
          .map((piece) =>
            isTranslatablePiece(piece)
              ? restoreChunkWhitespace(
                  piece,
                  answer?.translations[next++] ?? piece
                )
              : piece
          )
          .join('')
      )
    }
    pairs.push({
      source: chunk.source,
      translated: restoreChunkWhitespace(chunk.source, translated),
    })
  }

  return {
    translation: pairs.map(({ translated }) => translated).join(''),
    pairs,
    provider: resultProvider,
    model: resultModel,
    ...(detectedSourceLanguage ? { detectedSourceLanguage } : {}),
  }
}
