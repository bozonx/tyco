import type { FetchFunction } from '@bozonx/ai-kit'
import {
  llmSecretId,
  normalizeLlmConfig,
  type BillingSttModel,
  type BillingSttProtocol,
  type SttConfig,
  type UserConfig,
  type UserDataState,
} from '@tyco/shared'

import { secretRef } from '../net/secrets'
import {
  deviceVariableValues,
  withProviderVariables,
} from '../variables/command-variables'

export interface BillingSttModelResponseItem {
  id?: unknown
  owned_by?: unknown
  kind?: unknown
  status?: unknown
  configured?: unknown
  display_name?: unknown
}

function normalizeHttpBaseUrl(value: string | undefined): string | null {
  try {
    const url = new URL(value?.trim() ?? '')
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username || url.password || url.search || url.hash) return null
    return url.href.replace(/\/$/, '')
  } catch {
    return null
  }
}

export function toBillingWsBaseUrl(httpBaseUrl: string): string | undefined {
  const normalized = normalizeHttpBaseUrl(httpBaseUrl)
  if (!normalized) return undefined
  return normalized
    .replace(/^https:\/\//i, 'wss://')
    .replace(/^http:\/\//i, 'ws://')
}

export function billingSttEndpointUrl(
  httpBaseUrl: string,
  protocol: BillingSttProtocol
): string | undefined {
  const wsBase = toBillingWsBaseUrl(httpBaseUrl)
  if (!wsBase) return undefined
  return protocol === 'deepgram'
    ? `${wsBase}/stt/deepgram`
    : `${wsBase}/live/google`
}

export function resolveBillingBaseUrl(
  userConfig:
    Pick<UserConfig, 'llm' | 'variables' | 'variableValues'> | undefined,
  userData?: Pick<UserDataState, 'path' | 'deviceId'> | undefined
): string | undefined {
  const llm = withProviderVariables(
    normalizeLlmConfig(userConfig?.llm),
    deviceVariableValues(userConfig as UserConfig | undefined, userData)
  )
  const billing = llm.providers.find((provider) => provider.id === 'billing')
  const trimmed = billing?.baseUrl?.trim()
  return trimmed || undefined
}

function asBillingSttProtocol(ownedBy: unknown): BillingSttProtocol | null {
  if (ownedBy === 'deepgram' || ownedBy === 'google') return ownedBy
  return null
}

export async function fetchBillingSttModels(options: {
  fetch: FetchFunction
  baseUrl: string
  hasKey: boolean
  signal?: AbortSignal
}): Promise<BillingSttModel[]> {
  const baseUrl = normalizeHttpBaseUrl(options.baseUrl)
  if (!baseUrl) {
    throw new Error('Invalid billing gateway base URL')
  }
  const headers = options.hasKey
    ? { Authorization: `Bearer ${secretRef(llmSecretId('billing'))}` }
    : undefined
  const response = await options.fetch(`${baseUrl}/models?kind=stt`, {
    headers,
    signal: options.signal ?? AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`HTTP ${response.status}`)
  }
  const payload = (await response.json()) as { data?: unknown }
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.data)) {
    throw new Error('The server did not return an OpenAI-compatible model list')
  }
  const seen = new Set<string>()
  const models: BillingSttModel[] = []
  for (const raw of payload.data) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as BillingSttModelResponseItem
    if (typeof item.id !== 'string' || !item.id.trim()) continue
    if (item.configured === false) continue
    if (item.status === 'disabled') continue
    const protocol = asBillingSttProtocol(item.owned_by)
    if (!protocol) continue
    const id = item.id.trim()
    if (seen.has(id)) continue
    seen.add(id)
    const displayName =
      typeof item.display_name === 'string' && item.display_name.trim()
        ? item.display_name.trim()
        : id
    models.push({
      id,
      protocol,
      name: displayName,
      ...(item.status === 'deprecated' ? { isDeprecated: true } : {}),
    })
  }
  return models
}

export function mergeBillingSttModels(
  stt: SttConfig,
  synced: BillingSttModel[]
): SttConfig {
  const currentId = stt.providers.billing.modelId
  const nextModelId =
    currentId && synced.some((model) => model.id === currentId)
      ? currentId
      : (synced.find((model) => !model.isDeprecated)?.id ?? synced[0]?.id ?? '')
  return {
    ...stt,
    providers: {
      ...stt.providers,
      billing: {
        ...stt.providers.billing,
        modelId: nextModelId,
        models: synced,
      },
    },
  }
}

export function areBillingSttModelsEqual(
  current: BillingSttModel[],
  synced: BillingSttModel[]
): boolean {
  return JSON.stringify(current) === JSON.stringify(synced)
}
