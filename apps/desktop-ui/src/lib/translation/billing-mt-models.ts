import type { FetchFunction } from '@bozonx/ai-kit'
import { llmSecretId } from '@tyco/shared'

import { secretRef } from '../net/secrets'

export type MachineTranslationProvider = 'deepl' | 'google'

export interface BillingMtModel {
  id: string
  provider: MachineTranslationProvider
  name: string
  isDeprecated?: boolean
}

export interface BillingMtModelResponseItem {
  id?: unknown
  owned_by?: unknown
  kind?: unknown
  status?: unknown
  configured?: unknown
  display_name?: unknown
}

export const DEFAULT_BILLING_MT_MODELS: Record<
  MachineTranslationProvider,
  string
> = { deepl: 'deepl/quality_optimized', google: 'google_translate/nmt' }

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

function asMachineProvider(
  ownedBy: unknown
): MachineTranslationProvider | null {
  if (ownedBy === 'deepl') return 'deepl'
  if (ownedBy === 'google_translate' || ownedBy === 'google') return 'google'
  return null
}

export async function fetchBillingMtModels(options: {
  fetch: FetchFunction
  baseUrl: string
  hasKey: boolean
  signal?: AbortSignal
}): Promise<BillingMtModel[]> {
  const baseUrl = normalizeHttpBaseUrl(options.baseUrl)
  if (!baseUrl) {
    throw new Error('Invalid billing gateway base URL')
  }
  const headers = options.hasKey
    ? { Authorization: `Bearer ${secretRef(llmSecretId('billing'))}` }
    : undefined
  const response = await options.fetch(`${baseUrl}/models?kind=mt`, {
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
  const models: BillingMtModel[] = []
  for (const raw of payload.data) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as BillingMtModelResponseItem
    if (typeof item.id !== 'string' || !item.id.trim()) continue
    if (item.configured === false) continue
    if (item.status === 'disabled') continue
    const provider = asMachineProvider(item.owned_by)
    if (!provider) continue
    const id = item.id.trim()
    if (seen.has(id)) continue
    seen.add(id)
    const displayName =
      typeof item.display_name === 'string' && item.display_name.trim()
        ? item.display_name.trim()
        : id
    models.push({
      id,
      provider,
      name: displayName,
      ...(item.status === 'deprecated' ? { isDeprecated: true } : {}),
    })
  }
  return models
}

export function resolveBillingMtModelId(
  provider: MachineTranslationProvider,
  models: readonly BillingMtModel[]
): string {
  const matching = models.filter((model) => model.provider === provider)
  return (
    matching.find((model) => !model.isDeprecated)?.id ??
    matching[0]?.id ??
    DEFAULT_BILLING_MT_MODELS[provider]
  )
}
