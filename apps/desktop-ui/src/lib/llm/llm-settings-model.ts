import { reactive, ref } from 'vue'

import {
  llmSecretId,
  type LlmConfig,
  type LlmModel,
  type LlmProvider,
  type VariableValues,
} from '@tyco/shared'

import { createSecretKeyEditor } from '../settings/secret-key-editor'
import { httpOrigin } from '../net/secrets'
import { mergeBillingModels } from './billing-models'
import { createModel } from './llm-config'
import { InvalidLlmBaseUrlError } from './llm-connection'
import { providerBaseUrl } from '../variables/command-variables'
import { parseModelTemperature, parseModelTokenCount } from './model-number'

export type LlmConnectionCheckStatus = 'checking' | 'success' | 'error'

export function createLlmSettingsModel(deps: {
  getConfig: () => LlmConfig
  setSecret: (id: string, value: string, origins?: string[]) => Promise<void>
  removeSecret: (id: string) => Promise<void>
  checkConnection: (provider: LlmProvider) => Promise<unknown>
  fetchBillingModels?: (provider: LlmProvider) => Promise<LlmModel[]>
  notifyKeyError: (error: unknown) => void
  notifyInvalidUrl: () => void
  formatConnectionError: (error: unknown) => string
  formatSyncError?: (error: unknown) => string
  /** The values of the variables on this device, for the base URLs */
  variables?: () => VariableValues
  /** A base URL refers to variables without a value on this device */
  notifyVariablesNotSet?: (names: string[]) => void
}) {
  const keyDrafts = reactive<Record<string, string>>({})
  const expandedProviderIds = reactive(new Set<string>())
  const expandedModelIds = reactive(new Set<string>())
  /** New models that wait for an id; the config gets a model only with one */
  const draftModels = reactive<LlmModel[]>([])
  const connectionCheckStatusByProviderId = reactive<
    Partial<Record<string, LlmConnectionCheckStatus>>
  >({})
  const connectionErrors = reactive<Record<string, string>>({})
  const isSyncingBillingModels = ref(false)
  const billingSyncError = ref<string | null>(null)
  const numberDrafts = reactive<Record<string, string>>({})
  const numberErrors = reactive<Record<string, boolean>>({})
  const requests = new Map<string, symbol>()
  let syncRequest: symbol | null = null

  function clearConnectionCheck(id: string) {
    requests.delete(id)
    delete connectionCheckStatusByProviderId[id]
    delete connectionErrors[id]
  }
  const keyEditor = (id: string) =>
    createSecretKeyEditor({
      getSecretId: () =>
        deps.getConfig().providers.some((provider) => provider.id === id)
          ? llmSecretId(id)
          : undefined,
      getDraft: () => keyDrafts[id] ?? '',
      setDraft: (value) => {
        keyDrafts[id] = value
      },
      setSecret: deps.setSecret,
      removeSecret: deps.removeSecret,
      reportError: deps.notifyKeyError,
      onSaved: () => clearConnectionCheck(id),
      onRemoved: () => clearConnectionCheck(id),
    })
  /**
   * The provider with its base URL as it is on this device, or `null` when it
   * refers to variables without a value here, which the user is told
   */
  function onThisDevice(provider: LlmProvider): LlmProvider | null {
    const url = providerBaseUrl(provider, deps.variables?.() ?? {})
    if (url.ok) return { ...provider, baseUrl: url.value }
    if (url.missing.length && deps.notifyVariablesNotSet)
      deps.notifyVariablesNotSet(url.missing)
    else deps.notifyInvalidUrl()
    return null
  }
  async function saveKey(saved: LlmProvider) {
    if (!keyDrafts[saved.id]?.trim()) return
    // the key is bound to the address the provider has on this device
    const provider = onThisDevice(saved)
    if (!provider) return
    const origin = httpOrigin(provider.baseUrl)
    if (!origin) {
      deps.notifyInvalidUrl()
      return
    }
    await keyEditor(provider.id).save([origin])
  }
  const removeKey = (id: string) => keyEditor(id).remove()
  function discardDrafts(isDiscarded: (model: LlmModel) => boolean) {
    for (let index = draftModels.length - 1; index >= 0; index -= 1) {
      const model = draftModels[index]
      if (!isDiscarded(model)) continue
      draftModels.splice(index, 1)
      expandedModelIds.delete(model.id)
      for (const key of Object.keys(numberDrafts)) {
        if (key.startsWith(`${model.id}:`)) delete numberDrafts[key]
      }
      for (const key of Object.keys(numberErrors)) {
        if (key.startsWith(`${model.id}:`)) delete numberErrors[key]
      }
    }
  }
  function addModelToProvider(providerId: string) {
    const model = createModel(
      deps.getConfig(),
      providerId,
      draftModels.map((item) => item.id)
    )
    draftModels.unshift(model)
    expandedModelIds.add(model.id)
  }
  const isDraftModel = (id: string) =>
    draftModels.some((model) => model.id === id)
  /** The drafts of a provider first, then its saved models */
  function modelsOf(providerId: string): LlmModel[] {
    return [...draftModels, ...deps.getConfig().models].filter(
      (model) => model.providerId === providerId
    )
  }
  /** Saves a draft with all its fields once its id gets a character */
  function updateModel(model: LlmModel, patch: Partial<LlmModel>) {
    Object.assign(model, patch)
    const index = draftModels.findIndex((item) => item.id === model.id)
    if (index < 0 || !model.providerModelId.trim()) return
    const [draft] = draftModels.splice(index, 1)
    deps.getConfig().models.unshift(draft)
  }
  const discardDraftModel = (id: string) =>
    discardDrafts((model) => model.id === id)
  async function checkConnection(saved: LlmProvider) {
    const provider = onThisDevice(saved)
    if (!provider) return
    const request = Symbol()
    requests.set(provider.id, request)
    connectionCheckStatusByProviderId[provider.id] = 'checking'
    delete connectionErrors[provider.id]
    try {
      await deps.checkConnection({ ...provider })
      if (requests.get(provider.id) === request)
        connectionCheckStatusByProviderId[provider.id] = 'success'
    } catch (error) {
      if (requests.get(provider.id) !== request) return
      if (error instanceof InvalidLlmBaseUrlError) {
        delete connectionCheckStatusByProviderId[provider.id]
        deps.notifyInvalidUrl()
      } else {
        connectionCheckStatusByProviderId[provider.id] = 'error'
        connectionErrors[provider.id] = deps.formatConnectionError(error)
      }
    }
  }
  async function syncBillingModels(saved: LlmProvider) {
    if (!deps.fetchBillingModels) return
    const provider = onThisDevice(saved)
    if (!provider) return
    const request = Symbol()
    syncRequest = request
    isSyncingBillingModels.value = true
    billingSyncError.value = null
    try {
      const synced = await deps.fetchBillingModels({ ...provider })
      if (syncRequest !== request) return
      const merged = mergeBillingModels(deps.getConfig(), synced)
      Object.assign(deps.getConfig(), merged)
    } catch (error) {
      if (syncRequest !== request) return
      billingSyncError.value = deps.formatSyncError
        ? deps.formatSyncError(error)
        : deps.formatConnectionError(error)
    } finally {
      if (syncRequest === request) isSyncingBillingModels.value = false
    }
  }
  function setNumber(
    model: LlmModel,
    field: 'temperature' | 'maxOutputTokens' | 'contextWindowTokens',
    value: string
  ) {
    const key = `${model.id}:${field}`
    numberDrafts[key] = value
    const parsed =
      field === 'temperature'
        ? parseModelTemperature(value)
        : parseModelTokenCount(value)
    if (parsed.isValid && parsed.value === undefined) {
      delete model[field]
      delete numberErrors[key]
      return
    }
    numberErrors[key] = !parsed.isValid
    if (parsed.isValid) model[field] = parsed.value
  }
  function dispose() {
    requests.clear()
    syncRequest = null
    discardDrafts(() => true)
  }
  return {
    keyDrafts,
    expandedProviderIds,
    expandedModelIds,
    connectionCheckStatusByProviderId,
    connectionErrors,
    isSyncingBillingModels,
    billingSyncError,
    numberDrafts,
    numberErrors,
    saveKey,
    removeKey,
    addModelToProvider,
    isDraftModel,
    modelsOf,
    updateModel,
    discardDraftModel,
    checkConnection,
    syncBillingModels,
    setNumber,
    dispose,
  }
}
