import { AiError, Catalog, createAiKit } from '@bozonx/ai-kit'
import {
  selectGlossaryForText,
  type GlossaryEntry,
} from '@bozonx/ai-kit/translate'
import { TRANSLATION_SECRET_IDS, type TranslationConfig } from '@tyco/shared'

import {
  createDeepLProvider,
  createGoogleTranslationProvider,
} from './machine-providers'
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
/** A protected token of a chunk, kept whole when the chunk is split */
const PROTECTED_TOKEN_PATTERN = /(_*__TYCO_PROTECTED_\d+__)/
/** A piece between protected tokens worth sending: it holds a word */
const isTranslatablePiece = (piece: string) =>
  !PROTECTED_TOKEN_PATTERN.test(piece) && /[\p{L}\p{N}]/u.test(piece)
/** The machine translation models asked for */
const DEEPL_MODEL = 'quality_optimized'
const GOOGLE_TRANSLATE_MODEL = 'nmt'
/** DeepL serves the keys of its free plan from a separate host */
const DEEPL_FREE_ENDPOINT = 'https://api-free.deepl.com/v2/translate'
/** The secret of a machine translation service as ai-kit names it */
export const translationKitSecretId = (kitProvider: string): string =>
  kitProvider === 'deepl'
    ? TRANSLATION_SECRET_IDS.deepl
    : TRANSLATION_SECRET_IDS.google

type MachineProvider = 'deepl' | 'google-translate'
type MachineKit = ReturnType<typeof createAiKit>

/** One kit per client and endpoint, built on the first translation */
const machineKits = new WeakMap<
  TranslationClientDependencies,
  Map<string, MachineKit>
>()

function machineKit(
  deps: TranslationClientDependencies,
  provider: MachineProvider,
  model: string,
  baseUrl: string | undefined
): MachineKit {
  let kits = machineKits.get(deps)
  if (!kits) {
    kits = new Map()
    machineKits.set(deps, kits)
  }
  const key = `${provider} ${baseUrl ?? ''}`
  const cached = kits.get(key)
  if (cached) return cached
  const catalog = Catalog.fromObject({
    requirePricing: false,
    models: [
      {
        name: provider,
        kind: 'mt',
        provider,
        model,
        tier: 'standard',
        ...(baseUrl ? { baseUrl } : {}),
        mtCapabilities: { html: true, languageDetection: true },
      },
    ],
    taskClasses: { machineTranslate: [provider] },
  })
  const kit = createAiKit({
    catalog,
    keys: deps.keys,
    transport: deps.transport,
    mtProviders: {
      deepl: createDeepLProvider,
      'google-translate': createGoogleTranslationProvider,
    },
  })
  kits.set(key, kit)
  return kit
}

export async function translateWithMachine(
  deps: TranslationClientDependencies,
  config: TranslationConfig,
  text: string,
  options: TranslationRunOptions,
  glossary: GlossaryEntry[],
  reviewChunkLimit?: number
): Promise<FirstPass> {
  const provider: MachineProvider =
    config.provider === 'deepl' ? 'deepl' : 'google-translate'
  const model = provider === 'deepl' ? DEEPL_MODEL : GOOGLE_TRANSLATE_MODEL
  const baseUrl =
    provider === 'deepl' && config.providers.deepl.endpoint === 'free'
      ? DEEPL_FREE_ENDPOINT
      : undefined
  const kit = machineKit(deps, provider, model, baseUrl)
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
  let resultProvider: string = provider
  let resultModel = model

  const translateChunk = async (texts: string[]) =>
    kit.translate({
      policy: { taskClass: 'machineTranslate' },
      texts,
      targetLanguage: normalizeLanguage(options.targetLanguage),
      ...(options.sourceLanguage && options.sourceLanguage !== 'auto'
        ? { sourceLanguage: normalizeLanguage(options.sourceLanguage) }
        : {}),
      // Tags, code and placeholders are protected already; HTML mode would
      // fold the line breaks and decode entities of a plain text
      format: 'text',
      ...(options.signal ? { abortSignal: options.signal } : {}),
    })

  for (const chunk of chunks) {
    options.signal?.throwIfAborted()
    if (!chunk.context.trim()) {
      pairs.push({ source: chunk.source, translated: chunk.source })
      continue
    }
    const result = await translateChunk([chunk.text])
    options.signal?.throwIfAborted()
    detectedSourceLanguage ??= result.detectedSourceLanguage
    resultProvider = result.provider
    resultModel = result.model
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
