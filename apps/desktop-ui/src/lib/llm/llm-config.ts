import {
  LLM_TASKS,
  normalizeLlmConfig,
  type LlmConfig,
  type LlmModel,
  type LlmTask,
} from '@tyco/shared'

export { normalizeLlmConfig }

/** A fresh id that is not in `taken`: `prefix`, then `prefix-2`, `prefix-3`… */
export function uniqueLlmId(prefix: string, taken: Iterable<string>): string {
  const used = new Set(taken)
  if (!used.has(prefix)) return prefix

  for (let index = 2; ; index += 1) {
    const candidate = `${prefix}-${index}`
    if (!used.has(candidate)) return candidate
  }
}

/**
 * A fresh model that is not in the config yet; `takenIds` are ids it must not
 * reuse besides the config's own. A new Ollama model starts without tools:
 * local models often cannot call them
 */
export function createModel(
  config: LlmConfig,
  providerId: string,
  takenIds: Iterable<string> = []
): LlmModel {
  const provider = config.providers.find((item) => item.id === providerId)
  return {
    id: uniqueLlmId(`${providerId}-model`, [
      ...config.models.map((item) => item.id),
      ...takenIds,
    ]),
    providerId: providerId,
    providerModelId: '',
    name: '',
    canUseImages: false,
    canUseTools: provider?.type !== 'ollama',
  }
}

/** Removes a model and every place a task used it */
export function removeModel(config: LlmConfig, modelId: string) {
  config.models = config.models.filter((model) => model.id !== modelId)

  if (config.commonModelId === modelId) {
    config.commonModelId = ''
  }

  if (config.customTaskModels) {
    for (const task of LLM_TASKS) {
      if (config.customTaskModels[task] === modelId) {
        config.customTaskModels[task] = ''
      }
    }
  }

  for (const task of LLM_TASKS) {
    if (config.tasks[task].modelId === modelId) config.tasks[task].modelId = ''
  }
  if (config.tasks.chat.modelId === modelId) config.tasks.chat.modelId = ''
  if (config.quickRequestModelId === modelId) delete config.quickRequestModelId
}

/**
 * The name the user gave a model, else its provider's id; empty when neither is
 * set
 */
export function modelDisplayName(
  model: Pick<LlmModel, 'name' | 'providerModelId'>
): string {
  return model.name?.trim() || model.providerModelId.trim()
}

export function modelLabel(
  model: Pick<LlmModel, 'id' | 'name' | 'providerModelId'>
): string {
  return modelDisplayName(model) || model.id
}

/** The model a task answers with, undefined when none is picked */
export function taskModel(
  config: Pick<LlmConfig, 'models' | 'tasks'>,
  task: LlmTask
): LlmModel | undefined {
  const { modelId } = config.tasks[task]
  return modelId
    ? config.models.find((model) => model.id === modelId)
    : undefined
}

/** Records the model picked in the main chat */
export function withPickedChatModel(
  config: LlmConfig,
  modelId: string
): LlmConfig {
  return {
    ...config,
    tasks: { ...config.tasks, chat: { ...config.tasks.chat, modelId } },
  }
}

/** Collects all non-empty model IDs referenced across LLM config settings */
export function referencedLlmModelIds(
  config: Pick<
    LlmConfig,
    'commonModelId' | 'customTaskModels' | 'tasks' | 'quickRequestModelId'
  >
): Set<string> {
  const ids = new Set<string>()
  if (config.commonModelId) ids.add(config.commonModelId)
  if (config.quickRequestModelId) ids.add(config.quickRequestModelId)
  if (config.tasks.chat.modelId) ids.add(config.tasks.chat.modelId)
  for (const task of LLM_TASKS) {
    if (config.tasks[task].modelId) ids.add(config.tasks[task].modelId)
    const customId = config.customTaskModels?.[task]
    if (customId) ids.add(customId)
  }
  return ids
}

/** Keeps active models and the currently selected one even if deprecated */
export function filterSelectableModels<
  T extends { id: string; isDeprecated?: boolean },
>(models: readonly T[], selectedId?: string | null): T[] {
  return models.filter(
    (item) =>
      !item.isDeprecated || (Boolean(selectedId) && item.id === selectedId)
  )
}
