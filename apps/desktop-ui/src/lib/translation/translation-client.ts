import { AiError } from '@bozonx/ai-kit'
import {
  detectTranslationProblems,
  runTranslationPipeline,
  type GlossaryEntry,
} from '@bozonx/ai-kit/translate'
import {
  glossaryTranslationFor,
  type TranslationConfig,
  type TranslationGlossaryEntry,
} from '@tyco/shared'

import {
  repairWithLlm,
  reviewableChunkLimit,
  translateWithLlm,
} from './llm-translation'
import { protectedTranslationValues } from './protected-text'
import { translateWithMachine } from './machine-translation'
import {
  SameTranslationLanguageError,
  UnsupportedTranslationLanguageError,
} from './translation-errors'
import {
  resolveTranslationLanguage,
  translatesIntoItself,
} from './translation-languages'
import type {
  TranslationRunOptions,
  TranslationRunResult,
  TranslationClientDependencies,
} from './translation-pass'

export { translationKitSecretId } from './machine-translation'
export type {
  TranslationClientDependencies,
  TranslationRunOptions,
  TranslationRunResult,
} from './translation-pass'

export function createTranslationClient(deps: TranslationClientDependencies): {
  translate: (
    text: string,
    options: TranslationRunOptions
  ) => Promise<TranslationRunResult>
} {
  return {
    async translate(text, options) {
      options.signal?.throwIfAborted()
      const config = deps.getConfig()
      const requestedTarget = options.targetLanguage
      const sourceLanguageCode = options.sourceLanguage?.trim()
      options = {
        ...options,
        sourceLanguage:
          sourceLanguageCode?.toLowerCase() === 'auto'
            ? undefined
            : sourceLanguageCode || undefined,
        targetLanguage: requestedTarget.trim(),
      }
      if (!options.targetLanguage)
        throw new UnsupportedTranslationLanguageError(config.provider)
      assertDistinctLanguages(
        config.provider,
        options.sourceLanguage,
        options.targetLanguage
      )
      if (config.provider !== 'llm') {
        const targetLanguage = resolveTranslationLanguage(
          options.targetLanguage,
          config.provider,
          'target'
        )
        const sourceLanguage = options.sourceLanguage
          ? resolveTranslationLanguage(
              options.sourceLanguage,
              config.provider,
              'source'
            )
          : undefined
        if (!targetLanguage || (options.sourceLanguage && !sourceLanguage))
          throw new UnsupportedTranslationLanguageError(config.provider)
        options = { ...options, targetLanguage, sourceLanguage }
        assertDistinctLanguages(
          config.provider,
          options.sourceLanguage,
          options.targetLanguage
        )
      }
      const glossary = toKitGlossary(
        config.glossary,
        requestedTarget,
        options.targetLanguage
      )
      const reviewRules =
        config.qualityGate === 'always' ? (options.qualityGateRules ?? '') : ''
      const reviewChunkLimit =
        config.qualityGate === 'off'
          ? undefined
          : reviewableChunkLimit(deps, text, options, glossary, reviewRules)
      options.onStage?.('translating')
      const pipeline = await runTranslationPipeline({
        source: text,
        sourceLanguage: options.sourceLanguage,
        targetLanguage: options.targetLanguage,
        glossary,
        qualityGate:
          config.qualityGate === 'onProblems'
            ? 'on_problems'
            : config.qualityGate,
        repairFailure: 'keep_first',
        firstPass: async () => {
          const result =
            config.provider === 'llm'
              ? await translateWithLlm(
                  deps,
                  text,
                  options,
                  glossary,
                  reviewChunkLimit
                )
              : await translateWithMachine(
                  deps,
                  config,
                  text,
                  options,
                  glossary,
                  reviewChunkLimit
                )
          options.onStage?.('checking')
          return result
        },
        repair:
          config.qualityGate === 'off'
            ? undefined
            : async ({ translation, problems, first }) => {
                options.onStage?.('repairing')
                const repaired = await repairWithLlm(
                  deps,
                  first,
                  problems,
                  options,
                  glossary,
                  reviewRules
                )
                const remaining = detectTranslationProblems({
                  source: text,
                  translated: repaired.translation,
                  sourceLang:
                    options.sourceLanguage ?? first.detectedSourceLanguage,
                  targetLang: options.targetLanguage,
                  glossary,
                })
                if (
                  remaining.some(
                    (problem) =>
                      !problems.some(
                        (previous) =>
                          previous.code === problem.code &&
                          previous.detail === problem.detail
                      )
                  ) ||
                  protectedTextRegressed(
                    text,
                    translation,
                    repaired.translation,
                    glossary
                      .filter((entry) => entry.doNotTranslate)
                      .map((entry) => entry.term)
                  )
                ) {
                  throw new AiError(
                    'invalid_output',
                    'Translation review introduced new problems'
                  )
                }
                return repaired
              },
      })
      options.signal?.throwIfAborted()
      return {
        text: pipeline.translation,
        provider: pipeline.repair?.provider ?? pipeline.first.provider,
        kind: pipeline.repair || config.provider === 'llm' ? 'llm' : 'machine',
        ...(pipeline.repair?.model || pipeline.first.model
          ? { model: pipeline.repair?.model ?? pipeline.first.model }
          : {}),
        ...(pipeline.first.detectedSourceLanguage
          ? { detectedSourceLanguage: pipeline.first.detectedSourceLanguage }
          : {}),
        quality: pipeline.quality,
      }
    },
  }
}

/**
 * The glossary for one target language as ai-kit spells it; entries without a
 * translation into that language are left out
 */
function toKitGlossary(
  entries: TranslationGlossaryEntry[],
  targetLanguage: string,
  providerTarget: string
): GlossaryEntry[] {
  return entries.flatMap((entry) => {
    const languageRules = { ...entry, translation: '' }
    const use =
      glossaryTranslationFor(languageRules, targetLanguage) ??
      glossaryTranslationFor(entry, providerTarget)
    if (!use) return []
    return [{ term: entry.term, use, doNotTranslate: use === entry.term }]
  })
}

function assertDistinctLanguages(
  provider: TranslationConfig['provider'],
  source: string | undefined,
  target: string
) {
  if (translatesIntoItself(provider, source, target))
    throw new SameTranslationLanguageError()
}

function protectedTextRegressed(
  source: string,
  before: string,
  after: string,
  keptTerms: string[]
): boolean {
  const count = (text: string) => {
    const counts = new Map<string, number>()
    for (const value of protectedTranslationValues(text, keptTerms)) {
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
    return counts
  }
  const expected = count(source)
  const first = count(before)
  const repaired = count(after)
  return [...new Set([...expected.keys(), ...repaired.keys()])].some(
    (value) => {
      const want = expected.get(value) ?? 0
      return (
        Math.abs(want - (repaired.get(value) ?? 0)) >
        Math.abs(want - (first.get(value) ?? 0))
      )
    }
  )
}
