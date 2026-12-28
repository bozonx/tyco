import type { SttProvider } from './user-config/stt-config'

/**
 * A secret is named by what it is for, `<namespace>.<name>`: an LLM provider, a
 * machine translation service, a speech service or a secret variable. The Rust
 * store binds the well-known ids to their origins, see `secrets/origins.rs`
 */
export const llmSecretId = (providerId: string): string => `llm.${providerId}`

export const TRANSLATION_SECRET_IDS = {
  deepl: 'translation.deepl',
  google: 'translation.google',
} as const

export const sttSecretId = (provider: SttProvider): string =>
  provider === 'billing' ? llmSecretId('billing') : `stt.${provider}`

export const WEB_SECRET_IDS = { jina: 'web.jina' } as const

/** Stands in for a key; the Rust proxy substitutes the value on the way out */
export const SECRET_REF_PREFIX = 'tyco-secret:'

/**
 * The value of a secret variable on this device. It has no origins of its own:
 * the proxy sends it only to the webhooks that refer to the variable
 */
export const variableSecretId = (variableId: string): string =>
  `var.${variableId}`

/** What a secret variable stands for in the webview: its secret reference */
export const variableSecretRef = (variableId: string): string =>
  `${SECRET_REF_PREFIX}${variableSecretId(variableId)}`

/** Whether `value` is the reference of a secret variable */
export const isVariableSecretRef = (value: string): boolean =>
  value.startsWith(`${SECRET_REF_PREFIX}var.`)
