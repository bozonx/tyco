import { APP_CONFIG, llmSecretId } from '@tyco/shared'
import { getChatImage } from '../lib/chat/chat-image-storage'
import { translate } from '../lib/i18n'
import { clientLogger } from '../lib/logger'
import { createLlmActions } from '../lib/llm/llm-actions'
import { createLlmRequest } from '../lib/llm/llm-request'
import { useToastStore } from './toast'
import { defineStore } from 'pinia'
import { markRaw } from 'vue'

import { createLlmClient, isKeylessProvider } from '../lib/llm/llm-client'
import {
  areBillingModelsEqual,
  fetchBillingModels,
  mergeBillingModels,
} from '../lib/llm/billing-models'
import { normalizeLlmConfig } from '../lib/llm/llm-config'
import {
  deviceVariableValues,
  withProviderVariables,
} from '../lib/variables/command-variables'
import { createSecretKeyProvider } from '../lib/net/secrets'
import { createTauriTransport, tauriNetIpc } from '../lib/net/tauri-net'
import { useDesktopStore } from './desktop'
import { useSecretsStore } from './secrets'

export const useLlmStore = defineStore('llm', () => {
  const desktopStore = useDesktopStore()
  const secretsStore = useSecretsStore()
  const transport = createTauriTransport(tauriNetIpc)

  // the base URL of a provider may refer to the variables of a device
  const getConfig = () =>
    withProviderVariables(
      normalizeLlmConfig(desktopStore.userConfig?.llm),
      deviceVariableValues(desktopStore.userConfig, desktopStore.userData)
    )
  const client = createLlmClient({
    getConfig,
    transport,
    keys: createSecretKeyProvider(
      () => secretsStore.client.status(),
      llmSecretId,
      (provider) => isKeylessProvider(getConfig(), provider)
    ),
  })

  async function syncBillingModels(): Promise<void> {
    const config = getConfig()
    const billing = config.providers.find((item) => item.id === 'billing')
    if (!billing?.baseUrl?.trim()) return
    const hasKey = Object.hasOwn(secretsStore.secrets, llmSecretId('billing'))
    if (!hasKey) return
    const synced = await fetchBillingModels({
      fetch: transport.fetch,
      baseUrl: billing.baseUrl,
      hasKey,
    })
    const current = normalizeLlmConfig(desktopStore.userConfig?.llm)
    if (areBillingModelsEqual(current.models, synced)) return
    const merged = mergeBillingModels(current, synced)
    await desktopStore.updateUserConfig({ llm: merged })
  }

  const toast = useToastStore()
  const getAppConfig = () => APP_CONFIG
  const aiRequest = createLlmRequest({
    client,
    getImage: getChatImage,
    rulePrefix: () => getAppConfig().rulePrefix,
    translate,
    logError: (message, error) => clientLogger.error(message, error, 'llm'),
    notifyError: (message) => toast.addToast(message, 'error'),
  })
  const actions = createLlmActions({
    aiRequest,
    getUserConfig: () => desktopStore.userConfig,
    getAppConfig,
    notifyEmptyText: () =>
      toast.addToast(translate('toast.textNotSelected'), 'warn'),
  })
  return {
    client: markRaw(client),
    actions: markRaw(actions),
    syncBillingModels,
  }
})
