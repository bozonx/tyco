import { browserStorage } from '../ui/browser-storage'
import {
  isSpellcheckLanguage,
  type SpellcheckLanguage,
  type SpellcheckPreference,
} from './spellcheck-language'

const LANGUAGE_KEY = 'tyco.editor.spellcheck.language'

export function readSpellcheckPreference(): SpellcheckPreference {
  try {
    const value = browserStorage()?.getItem(LANGUAGE_KEY)
    if (value && (value === 'off' || isSpellcheckLanguage(value))) return value
  } catch {
    // Use the interface language when local storage is unavailable.
  }
  return 'auto'
}

function storage(): Storage {
  const local = browserStorage()
  if (!local) throw new Error('Spelling preferences are unavailable')
  return local
}

export function writeSpellcheckPreference(value: SpellcheckPreference) {
  storage().setItem(LANGUAGE_KEY, value)
}

export function readSpellcheckWords(language: SpellcheckLanguage): string[] {
  try {
    const words: unknown = JSON.parse(
      browserStorage()?.getItem(`${LANGUAGE_KEY}.${language}`) ?? '[]'
    )
    return Array.isArray(words)
      ? words.filter((word): word is string => typeof word === 'string')
      : []
  } catch {
    return []
  }
}

export function addSpellcheckWord(language: SpellcheckLanguage, word: string) {
  const key = `${LANGUAGE_KEY}.${language}`
  const words = [
    ...new Set([...readSpellcheckWords(language), word.toLowerCase()]),
  ]
  storage().setItem(key, JSON.stringify(words))
  return words
}
