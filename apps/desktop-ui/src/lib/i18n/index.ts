import { createI18n } from 'vue-i18n'

import { adaptModShortcuts } from '../hotkeys/mod-shortcuts'
import {
  isRtlLanguage,
  resolveUiLanguagePreference,
  toHtmlLang,
} from '../locale/language'
import { DEFAULT_UI_LOCALE, type UiLocale, messages } from './messages'

export const i18n = createI18n({
  legacy: false,
  locale: DEFAULT_UI_LOCALE,
  fallbackLocale: false,
  messages,
  missingWarn: false,
  ...(import.meta.env.MODE === 'browser-test'
    ? {
        missing: (locale: string, key: string) => {
          // eslint-disable-next-line no-console -- Browser tests must reject missing translations.
          console.error(`[intlify] Missing translation in ${locale}: ${key}`)
        },
      }
    : {}),
  fallbackWarn: false,
})

type GlobalI18n = {
  locale: { value: UiLocale }
  t: (key: string, params?: Record<string, string | number>) => string
}

const globalI18n = i18n.global as GlobalI18n

function resolveUiLocale(configuredAppLanguage?: string | null): UiLocale {
  const resolved = resolveUiLanguagePreference(configuredAppLanguage)
  return (resolved in messages ? resolved : DEFAULT_UI_LOCALE) as UiLocale
}

export function setI18nLocale(locale: UiLocale) {
  globalI18n.locale.value = locale

  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('lang', toHtmlLang(locale))
    document.documentElement.setAttribute(
      'dir',
      isRtlLanguage(locale) ? 'rtl' : 'ltr'
    )
  }
}

export function syncI18nLocale(
  configuredAppLanguage?: string | null
): UiLocale {
  const locale = resolveUiLocale(configuredAppLanguage)
  setI18nLocale(locale)
  return locale
}

export function translate(
  key: string,
  params?: Record<string, string | number>
): string {
  return adaptModShortcuts(globalI18n.t(key, params))
}

/**
 * The message of the key in every locale, the messages of the plugins included;
 * a locale without it adds nothing
 */
export function messageInEveryLocale(key: string): string[] {
  return Object.keys(messages).flatMap((locale) => {
    let value: unknown = i18n.global.getLocaleMessage(locale as UiLocale)
    for (const part of key.split('.')) {
      if (!value || typeof value !== 'object') return []
      value = (value as Record<string, unknown>)[part]
    }
    return typeof value === 'string' ? [value] : []
  })
}
