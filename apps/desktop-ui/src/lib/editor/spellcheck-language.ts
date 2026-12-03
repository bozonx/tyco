export const SPELLCHECK_LANGUAGES = ['en', 'es', 'ru'] as const
export type SpellcheckLanguage = (typeof SPELLCHECK_LANGUAGES)[number]
export type SpellcheckPreference = SpellcheckLanguage | 'auto' | 'off'

export function isSpellcheckLanguage(
  language: string
): language is SpellcheckLanguage {
  return SPELLCHECK_LANGUAGES.some((supported) => supported === language)
}

export function spellcheckLanguage(
  preference: SpellcheckPreference,
  locale: string
): SpellcheckLanguage | undefined {
  const language = preference === 'auto' ? locale.split('-')[0]! : preference
  return isSpellcheckLanguage(language) ? language : undefined
}

export function isSpellcheckWord(
  word: string,
  language: SpellcheckLanguage
): boolean {
  const pattern =
    language === 'ru'
      ? /^\p{Script=Cyrillic}+(?:[-’']\p{Script=Cyrillic}+)*$/u
      : /^\p{Script=Latin}+(?:[-’']\p{Script=Latin}+)*$/u
  return word.length >= 2 && word.length <= 64 && pattern.test(word)
}
