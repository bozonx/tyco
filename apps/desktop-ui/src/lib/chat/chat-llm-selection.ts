import type { LlmConfig } from '@tyco/shared'
import { buildLlmPrompt, type LlmPromptOptions } from '../llm/llm-prompt'
import { ESTIMATED_CHARACTERS_PER_TOKEN } from '../llm/token-estimate'

import {
  modelContextWindowTokens,
  modelMaxOutputTokens,
  usableModels,
} from '../llm/llm-catalog'

export interface ChatLlmOption {
  id: string
  name: string
  providerLabel: string
  canUseImages: boolean
  canUseTools: boolean
  contextWindowTokens: number
  maxOutputTokens?: number
  isDeprecated?: boolean
}

/**
 * Models the chat can actually call: complete, and with a key unless their
 * provider is a custom endpoint, which usually takes none
 */
export function chatModelOptions(
  config: LlmConfig,
  hasKey: (providerId: string) => boolean
): ChatLlmOption[] {
  return usableModels(config)
    .filter(({ provider }) => provider.type === 'ollama' || hasKey(provider.id))
    .map(({ model, provider }) => ({
      id: model.id,
      name: model.name?.trim() || model.providerModelId.trim(),
      providerLabel: provider.name?.trim() || provider.type,
      canUseImages: model.canUseImages,
      canUseTools: model.canUseTools,
      contextWindowTokens: modelContextWindowTokens(model, config.providers),
      maxOutputTokens: modelMaxOutputTokens(model, config.providers),
      ...(model.isDeprecated ? { isDeprecated: true } : {}),
    }))
}

/** The model last used in the chat, or the first non-deprecated one when gone */
export function pickChatModel(
  options: ChatLlmOption[],
  lastModelId: string | null | undefined
): ChatLlmOption | null {
  return (
    options.find((option) => option.id === lastModelId) ??
    options.find((option) => !option.isDeprecated) ??
    options[0] ??
    null
  )
}

export interface ScopedChatModelOptions {
  profileId: string | null
  /** The model picked in "Ask AI" */
  chatModelId?: string | null
  profileModelId?: string
  profileMaxOutputTokens?: number
}

/**
 * Resolves the active chat model for "Ask AI" or a specific profile, clamping
 * `maxOutputTokens` when the profile specifies an output token cap.
 */
export function pickScopedChatModel(
  options: ChatLlmOption[],
  scope: ScopedChatModelOptions
): ChatLlmOption | null {
  if (!scope.profileId) {
    return pickChatModel(options, scope.chatModelId)
  }
  const picked = pickChatModel(options, scope.profileModelId)
  const cap = scope.profileMaxOutputTokens
  if (!picked || cap === undefined) return picked
  return {
    ...picked,
    maxOutputTokens: Math.min(picked.maxOutputTokens ?? cap, cap),
  }
}

/**
 * Approximate input budget, reserving at least a quarter of the context for
 * output and subtracting the system prompt before admitting conversation text.
 */
export function contextBudgetCharacters(
  contextWindowTokens: number,
  maxOutputTokens = Math.floor(contextWindowTokens / 4),
  systemCharacters = 0
): number {
  const reservedTokens = Math.max(contextWindowTokens / 4, maxOutputTokens)
  return Math.max(
    0,
    Math.floor(
      (contextWindowTokens - reservedTokens) * ESTIMATED_CHARACTERS_PER_TOKEN
    ) - systemCharacters
  )
}

/** Subtracts the exact system text assembled for the chat request. */
export function chatRequestBudgetCharacters(
  model: ChatLlmOption,
  promptOptions: Pick<LlmPromptOptions, 'instructions' | 'rules' | 'rulePrefix'>
): number {
  const system = buildLlmPrompt([], promptOptions).system || ''
  return contextBudgetCharacters(
    model.contextWindowTokens,
    model.maxOutputTokens,
    system.length
  )
}
