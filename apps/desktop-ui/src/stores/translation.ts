import { defineStore } from 'pinia'
import { llmSecretId, type TranslationConfig } from '@tyco/shared'
import { markRaw, ref } from 'vue'

import { translate } from '../lib/i18n'
import { normalizeLlmConfig } from '../lib/llm/llm-config'
import { taskModelLimits } from '../lib/llm/llm-limits'
import { clientLogger } from '../lib/logger'
import { createSecretKeyProvider, isSecretUsable } from '../lib/net/secrets'
import { createTauriTransport, tauriNetIpc } from '../lib/net/tauri-net'
import { resolveBillingBaseUrl } from '../lib/stt/billing-stt-models'
import {
  fetchBillingMtModels,
  resolveBillingMtModelId,
  type BillingMtModel,
} from '../lib/translation/billing-mt-models'
import { createTranslationActions } from '../lib/translation/translation-actions'
import {
  createTranslationClient,
  translationKitSecretId,
} from '../lib/translation/translation-client'
import { normalizeTranslationConfig } from '../lib/translation/translation-config'
import { useDesktopStore } from './desktop'
import { useLlmStore } from './llm'
import { useSecretsStore } from './secrets'
import { useToastStore } from './toast'

/** The LLM tasks that translate */
type TranslationLlmTask = 'translation' | 'dialogTranslation'

export const useTranslationStore = defineStore('translation', () => {
  const desktopStore = useDesktopStore()
  const llmStore = useLlmStore()
  const secretsStore = useSecretsStore()
  const toast = useToastStore()
  const transport = createTauriTransport(tauriNetIpc)
  const billingModels = ref<BillingMtModel[]>([])
  const hasSyncedBillingModels = ref(false)

  async function syncBillingModels(): Promise<void> {
    const baseUrl = resolveBillingBaseUrl(
      desktopStore.userConfig,
      desktopStore.userData
    )
    if (!baseUrl) return
    const hasKey = isSecretUsable(secretsStore.secrets, llmSecretId('billing'))
    if (!hasKey) return
    try {
      const synced = await fetchBillingMtModels({
        fetch: transport.fetch,
        baseUrl,
        hasKey,
      })
      billingModels.value = synced
      hasSyncedBillingModels.value = true
    } catch (error) {
      clientLogger.error(
        'Could not sync billing MT models',
        error,
        'translation'
      )
    }
  }

  /**
   * A client of the translation settings; `overrides` replaces some of them and
   * `task` is the LLM task that answers, e.g. for the dialog
   */
  const createClient = (
    options: {
      task?: TranslationLlmTask
      overrides?: Partial<TranslationConfig>
    } = {}
  ) => {
    const task = options.task ?? 'translation'
    return createTranslationClient({
      getConfig: () => ({
        ...normalizeTranslationConfig(desktopStore.userConfig?.translation),
        ...options.overrides,
      }),
      getBillingBaseUrl: () =>
        resolveBillingBaseUrl(desktopStore.userConfig, desktopStore.userData),
      getBillingMtModel: (provider) =>
        resolveBillingMtModelId(provider, billingModels.value),
      getLlmLimits: () =>
        taskModelLimits(normalizeLlmConfig(desktopStore.userConfig?.llm), task),
      transport,
      keys: createSecretKeyProvider(
        () => secretsStore.client.status(),
        translationKitSecretId
      ),
      runLlm: (prompt, signal, runOptions = {}) =>
        llmStore.client.run(task, prompt, { signal, ...runOptions }),
    })
  }
  const client = createClient()
  const actions = createTranslationActions({
    client,
    getUserConfig: () => desktopStore.userConfig,
    translate,
    logError: (message, failure) =>
      clientLogger.error(message, failure, 'translation'),
    notifyError: (message) => toast.addToast(message, 'error'),
    notifyEmptyText: () =>
      toast.addToast(translate('toast.textNotSelected'), 'warn'),
  })

  return {
    client: markRaw(client),
    actions: markRaw(actions),
    createClient,
    billingModels,
    hasSyncedBillingModels,
    syncBillingModels,
  }
})
