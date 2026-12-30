import { type SttConfig, sttSecretId, type SttProvider } from '@tyco/shared'

import { isSecretUsable, type SecretsStatus } from '../net/secrets'
import { DictationError } from './dictation-error'
import { buildSttCatalog, isKeyRequiredForSttProvider } from './stt-client'
import { activeSttModel, type SttModel } from './stt-config'

type Translate = (
  key: string,
  params?: Record<string, string | number>
) => string

/** How the user knows the providers that take a key */
const STT_PROVIDER_LABELS: Record<SttProvider, string> = {
  billing: 'Billing',
  sherpaOnnx: 'sherpa-onnx',
}

/** Checks credentials before opening the microphone or contacting the provider. */
export function assertSttKeyAvailable(
  secrets: SecretsStatus,
  provider: SttProvider,
  translate: Translate
): void {
  if (!isKeyRequiredForSttProvider(provider)) return
  const id = sttSecretId(provider)
  if (isSecretUsable(secrets, id)) return
  const hasSaved = Object.hasOwn(secrets, id)
  if (provider === 'billing') {
    const key = hasSaved
      ? 'settings.billingVaultUnavailable'
      : 'settings.billingNotSignedIn'
    throw new DictationError(
      hasSaved ? 'keyUnavailable' : 'missingKey',
      translate(key)
    )
  }
  const key = hasSaved ? 'toast.voiceKeyUnavailable' : 'toast.voiceKeyMissing'
  const providerLabel = Object.hasOwn(STT_PROVIDER_LABELS, provider)
    ? STT_PROVIDER_LABELS[provider]
    : provider
  throw new DictationError(
    hasSaved ? 'keyUnavailable' : 'missingKey',
    translate(key, { provider: providerLabel })
  )
}

export interface SttReadinessDependencies {
  refreshSecrets: () => Promise<unknown>
  getSecrets: () => SecretsStatus
  getBillingBaseUrl?: () => string | undefined
  translate: Translate
}

/** The speech model of the settings, ready to transcribe */
export interface ReadySttModel {
  model: SttModel
  /** Whether the provider is sent the key saved for it */
  hasApiKey: boolean
}

/**
 * The model of `config`, checked before the microphone opens: a key it can use
 * where it takes one, and a complete model. `undefined` once `isCurrent` says
 * the start it is for was given up meanwhile.
 */
export async function resolveReadySttModel(
  config: SttConfig,
  deps: SttReadinessDependencies,
  isCurrent: () => boolean = () => true
): Promise<ReadySttModel | undefined> {
  const hasApiKey = isKeyRequiredForSttProvider(config.provider)
  if (hasApiKey) {
    try {
      await deps.refreshSecrets()
    } catch (error) {
      if (!isCurrent()) return undefined
      // the keychain could not be read: the saved key is out of reach
      throw new DictationError(
        'keyUnavailable',
        deps.translate('toast.voiceKeyCheckFailed'),
        error instanceof Error ? error.message : String(error)
      )
    }
    if (!isCurrent()) return undefined
    assertSttKeyAvailable(deps.getSecrets(), config.provider, deps.translate)
  }
  const model = activeSttModel(config, deps.getBillingBaseUrl?.())
  try {
    buildSttCatalog(model)
  } catch {
    throw new DictationError(
      'incompleteConfig',
      deps.translate('toast.sttModelIncomplete')
    )
  }
  return isCurrent() ? { model, hasApiKey } : undefined
}
