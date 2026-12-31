import type { FetchFunction } from '@bozonx/ai-kit'
import { llmSecretId, type LlmConfig, type LlmModel } from '@tyco/shared'

import { secretRef } from '../net/secrets'

export interface BillingModelResponseItem {
  id: string
  owned_by?: string
  variant?: string
  status?: string
  billing_model_id?: string
  configured?: boolean
  display_name?: string | null
  context_window_tokens?: number | null
  max_output_tokens?: number | null
  capabilities?: { images?: boolean; tools?: boolean; reasoning?: boolean }
}

const MAX_MODEL_ID_LENGTH = 64

/**
 * Deterministic slug matching `user-config-schema.json`:
 * `^[a-z0-9][a-z0-9._-]{0,63}$`
 */
export function billingModelId(providerModelId: string): string {
  const sanitized = providerModelId
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
  const base = sanitized ? `billing-${sanitized}` : 'billing-model'
  if (base.length <= MAX_MODEL_ID_LENGTH) return base
  const hash = shortHash(providerModelId)
  const prefix = base
    .slice(0, MAX_MODEL_ID_LENGTH - hash.length - 1)
    .replace(/[^a-z0-9]+$/, '')
  return `${prefix}-${hash}`
}

function shortHash(value: string): string {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

function uniqueId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) {
    taken.add(base)
    return base
  }
  for (let index = 2; ; index += 1) {
    const suffix = `-${index}`
    const candidate = `${base.slice(0, MAX_MODEL_ID_LENGTH - suffix.length)}${suffix}`
    if (!taken.has(candidate)) {
      taken.add(candidate)
      return candidate
    }
  }
}

function normalizeBaseUrl(value: string | undefined): string | null {
  try {
    const url = new URL(value?.trim() ?? '')
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username || url.password || url.search || url.hash) return null
    return url.href.replace(/\/$/, '')
  } catch {
    return null
  }
}

export async function fetchBillingModels(options: {
  fetch: FetchFunction
  baseUrl: string
  hasKey: boolean
  signal?: AbortSignal
}): Promise<LlmModel[]> {
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  if (!baseUrl) {
    throw new Error('Invalid billing gateway base URL')
  }
  const headers = options.hasKey
    ? { Authorization: `Bearer ${secretRef(llmSecretId('billing'))}` }
    : undefined
  const response = await options.fetch(`${baseUrl}/models`, {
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
  const taken = new Set<string>()
  const models: LlmModel[] = []
  for (const raw of payload.data) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as BillingModelResponseItem
    if (typeof item.id !== 'string' || !item.id.trim()) continue
    if (item.configured === false) continue
    if (item.status === 'disabled') continue
    const providerModelId = item.id.trim()
    const isReasoning =
      item.capabilities?.reasoning === true ||
      item.variant === 'reasoning' ||
      providerModelId === 'deepseek/deepseek-reasoner'
    const model: LlmModel = {
      id: uniqueId(billingModelId(providerModelId), taken),
      providerId: 'billing',
      providerModelId,
      name: item.display_name?.trim() || providerModelId,
      canUseImages: item.capabilities?.images === true,
      canUseTools: item.capabilities?.tools === true,
      ...(typeof item.context_window_tokens === 'number' &&
      item.context_window_tokens > 0
        ? { contextWindowTokens: item.context_window_tokens }
        : {}),
      ...(typeof item.max_output_tokens === 'number' &&
      item.max_output_tokens > 0
        ? { maxOutputTokens: item.max_output_tokens }
        : {}),
      ...(isReasoning ? { isThinkingEnabled: true } : {}),
      ...(item.status === 'deprecated' ? { isDeprecated: true } : {}),
    }
    models.push(model)
  }
  return models
}

/**
 * Replaces `billing` models with `synced`, keeping all `ollama` models intact
 * and clearing any references to removed models.
 */
export function mergeBillingModels(
  config: LlmConfig,
  synced: LlmModel[]
): LlmConfig {
  const localModels = config.models.filter(
    (model) => model.providerId !== 'billing'
  )
  const models = [...synced, ...localModels]
  const validIds = new Set(models.map((model) => model.id))
  const clearMissing = <T extends { modelId: string }>(task: T): T =>
    task.modelId && !validIds.has(task.modelId)
      ? { ...task, modelId: '' }
      : task
  const nextTasks: LlmConfig['tasks'] = {
    ...config.tasks,
    chat: clearMissing(config.tasks.chat),
    correction: clearMissing(config.tasks.correction),
    translation: clearMissing(config.tasks.translation),
    dialogTranslation: clearMissing(config.tasks.dialogTranslation),
    aiTask: clearMissing(config.tasks.aiTask),
    rewrite: clearMissing(config.tasks.rewrite),
  }
  const nextCustomTaskModels = config.customTaskModels
    ? Object.fromEntries(
        Object.entries(config.customTaskModels).map(([task, modelId]) => [
          task,
          modelId && validIds.has(modelId) ? modelId : '',
        ])
      )
    : undefined
  return {
    ...config,
    models,
    tasks: nextTasks,
    ...(config.commonModelId && !validIds.has(config.commonModelId)
      ? { commonModelId: '' }
      : {}),
    ...(nextCustomTaskModels ? { customTaskModels: nextCustomTaskModels } : {}),
    ...(config.quickRequestModelId && !validIds.has(config.quickRequestModelId)
      ? { quickRequestModelId: undefined }
      : {}),
  }
}

export function areBillingModelsEqual(
  current: LlmModel[],
  synced: LlmModel[]
): boolean {
  const currentBilling = current.filter((m) => m.providerId === 'billing')
  return JSON.stringify(currentBilling) === JSON.stringify(synced)
}
