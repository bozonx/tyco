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
import {
  areBillingSttModelsEqual,
  fetchBillingSttModels,
  mergeBillingSttModels,
} from '../lib/stt/billing-stt-models'
import { normalizeLlmConfig } from '../lib/llm/llm-config'
import {
  deviceVariableValues,
  withProviderVariables,
} from '../lib/variables/command-variables'
import { createSecretKeyProvider, secretRef } from '../lib/net/secrets'
import { createTauriTransport, tauriNetIpc } from '../lib/net/tauri-net'
import { useBillingAuthStore } from './billing-auth'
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
    onBillingRequestSettled: () =>
      useBillingAuthStore().scheduleBalanceRefresh(),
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
    const patch: {
      llm?: ReturnType<typeof mergeBillingModels>
      stt?: ReturnType<typeof mergeBillingSttModels>
    } = {}
    if (!areBillingModelsEqual(current.models, synced)) {
      patch.llm = mergeBillingModels(current, synced)
    }
    try {
      const syncedStt = await fetchBillingSttModels({
        fetch: transport.fetch,
        baseUrl: billing.baseUrl,
        hasKey,
      })
      const currentStt = desktopStore.userConfig?.stt
      if (
        currentStt &&
        !areBillingSttModelsEqual(
          currentStt.providers.billing.models,
          syncedStt
        )
      ) {
        patch.stt = mergeBillingSttModels(currentStt, syncedStt)
      }
    } catch (error) {
      clientLogger.error('Could not sync billing STT models', error, 'stt')
    }
    if (!patch.llm && !patch.stt) return
    await desktopStore.updateUserConfig(patch)
  }

  async function fetchBillingReceipt(
    id: string,
    signal: AbortSignal
  ): Promise<
    | { state: 'pending' | 'released' }
    | { state: 'charged'; chargedMilli: string }
  > {
    const baseUrl = getConfig().providers.find(
      (item) => item.id === 'billing'
    )?.baseUrl
    if (!baseUrl) throw new Error('Billing is not configured')
    const response = await transport.fetch(
      `${baseUrl.replace(/\/+$/, '')}/requests/${encodeURIComponent(id)}`,
      {
        signal,
        headers: {
          Authorization: `Bearer ${secretRef(llmSecretId('billing'))}`,
        },
      }
    )
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('Billing receipt is unavailable')
    }
    const receipt: { state?: string; chargedMilli?: string } =
      await response.json()
    if (receipt.state === 'released' || receipt.state === 'pending')
      return { state: receipt.state }
    if (
      receipt.state === 'charged' &&
      typeof receipt.chargedMilli === 'string' &&
      /^\d+$/.test(receipt.chargedMilli)
    )
      return { state: 'charged', chargedMilli: receipt.chargedMilli }
    throw new Error('Invalid billing receipt')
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
    fetchBillingReceipt,
  }
})
