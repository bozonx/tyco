import { Catalog, createAiKit } from '@bozonx/ai-kit'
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

export async function translateWithMachine(
  deps: TranslationClientDependencies,
  config: TranslationConfig,
  text: string,
  options: TranslationRunOptions,
  glossary: GlossaryEntry[],
  reviewChunkLimit?: number
): Promise<FirstPass> {
  const provider = config.provider === 'deepl' ? 'deepl' : 'google-translate'
  const model = provider === 'deepl' ? DEEPL_MODEL : GOOGLE_TRANSLATE_MODEL
  const baseUrl =
    provider === 'deepl' && config.providers.deepl.endpoint === 'free'
      ? DEEPL_FREE_ENDPOINT
      : undefined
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
  let resultProvider = provider
  let resultModel = model

  const translateChunk = async (chunkTextToSend: string) =>
    kit.translate({
      policy: { taskClass: 'machineTranslate' },
      texts: [chunkTextToSend],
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
    const result = await translateChunk(chunk.text)
    options.signal?.throwIfAborted()
    detectedSourceLanguage ??= result.detectedSourceLanguage
    resultProvider = result.provider
    resultModel = result.model
    pairs.push({
      source: chunk.source,
      translated: restoreChunkWhitespace(
        chunk.source,
        chunk.restore(result.translations[0] ?? '')
      ),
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
