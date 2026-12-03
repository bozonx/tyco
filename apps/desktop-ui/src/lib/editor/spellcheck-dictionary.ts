import type { SpellcheckLanguage } from './spellcheck-language'

const dictionaryAssets = {
  en: () =>
    Promise.all([
      import('../../../node_modules/dictionary-en/index.aff?url&no-inline'),
      import('../../../node_modules/dictionary-en/index.dic?url&no-inline'),
    ]),
  es: () =>
    Promise.all([
      import('../../../node_modules/dictionary-es/index.aff?url&no-inline'),
      import('../../../node_modules/dictionary-es/index.dic?url&no-inline'),
    ]),
  ru: () =>
    Promise.all([
      import('../../../node_modules/dictionary-ru/index.aff?url&no-inline'),
      import('../../../node_modules/dictionary-ru/index.dic?url&no-inline'),
    ]),
}

export async function loadSpellingDictionary(
  language: SpellcheckLanguage,
  signal: AbortSignal
) {
  const assets = await dictionaryAssets[language]()
  const [aff, dic] = await Promise.all(
    assets.map(async ({ default: url }) => {
      const response = await fetch(url, { signal })
      if (!response.ok)
        throw new Error('Spelling dictionary could not be loaded')
      return new Uint8Array(await response.arrayBuffer())
    })
  )
  return { aff: aff!, dic: dic! }
}
