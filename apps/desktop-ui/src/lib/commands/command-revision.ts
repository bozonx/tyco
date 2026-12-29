import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
  isVariableSecretRef,
  resolveVariables,
  SECRET_REF_PREFIX,
  variableReferences,
  type CommandConfig,
  type LlmTask,
  type UserConfig,
  type UserDataState,
} from '@tyco/shared'
import type { SecretsStatus } from '../net/secrets'
import {
  deviceVariableValues,
  providerBaseUrl,
} from '../variables/command-variables'

/** A canonical representation of JSON, independent of the order of object keys. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0
          )
        )
      : item
  )
}

/**
 * Binds an approval to the configured behavior, with no command content in the
 * key.
 */
export function commandRecipientRevision(
  command: CommandConfig,
  config?: Pick<
    UserConfig,
    'llm' | 'translation' | 'variables' | 'variableValues' | 'tools'
  >,
  device?: Pick<UserDataState, 'path' | 'deviceId'>,
  secrets?: SecretsStatus,
  operationRevision?: string
): string {
  const variables = deviceVariableValues(config, device)
  const task = (kind: LlmTask, override?: unknown) => {
    const llm = config?.llm
    const modelId =
      (typeof override === 'string' && override.trim()) ||
      llm?.tasks[kind].modelId
    const model = llm?.models.find((item) => item.id === modelId)
    const provider = llm?.providers.find(
      (item) => item.id === model?.providerId
    )
    return provider
      ? [
          provider.type,
          providerBaseUrl(provider, variables),
          model?.providerModelId,
        ]
      : undefined
  }
  const operationId = command.operationId
  const destinations = {
    preprocess: command.isLlmPreTransformEnabled ? task('rewrite') : undefined,
    arguments: command.isLlmArgumentParsingEnabled
      ? task('rewrite')
      : undefined,
    model:
      operationId === 'core.aiTask' || operationId === 'core.profileTask'
        ? task('aiTask', command.operationConfig.modelId)
        : operationId === 'core.correct'
          ? task('correction')
          : operationId === 'core.styling' ||
              operationId === 'core.transformation'
            ? task('rewrite')
            : undefined,
    translation:
      operationId === 'core.translate'
        ? [config?.translation.provider, task('translation')]
        : undefined,
  }
  const localHttp =
    operationId === 'core.aiTask' || operationId === 'core.profileTask'
      ? config?.tools?.httpLocal?.commands?.[command.id]?.access
      : undefined
  const toolRefs = command.operationConfig.tools
  // The list of tools affects behavior. The proofs for individual calls are
  // checked at each edge, independently of the command's own revision.
  const operationConfig =
    (operationId === 'core.aiTask' || operationId === 'core.profileTask') &&
    Array.isArray(toolRefs)
      ? {
          ...command.operationConfig,
          tools: [
            ...new Set(
              toolRefs.map((ref: unknown) => {
                if (!ref || typeof ref !== 'object' || Array.isArray(ref))
                  return canonicalJson(ref)
                const { recipientRevision: _proof, ...identity } =
                  ref as Record<string, unknown>
                return canonicalJson(identity)
              })
            ),
          ].sort(),
        }
      : command.operationConfig
  const names = variableReferences(JSON.stringify(operationConfig))
  // Saved scripts also receive resolved plain variables as environment entries.
  if (operationId === 'script') {
    names.push(
      ...Object.keys(variables).filter(
        (name) => !isVariableSecretRef(variables[name] ?? '')
      )
    )
  }
  const resolved = resolveVariables(names, variables).values
  const secretIds = new Set(
    Object.values(resolved)
      .filter(isVariableSecretRef)
      .map((ref) => ref.slice(SECRET_REF_PREFIX.length))
  )
  const secretRevisions = [...secretIds]
    .sort()
    .map((id) => [id, secrets?.[id]?.revision ?? device?.deviceId ?? null])
  const value = canonicalJson({
    operationId,
    destinations,
    localHttp,
    operationRevision,
    variables: resolved,
    ...(secretRevisions.length ? { secretRevisions } : {}),
    operationConfig,
    platforms: command.platforms,
    isLlmPreTransformEnabled: command.isLlmPreTransformEnabled,
    llmPreTransformPrompt: command.isLlmPreTransformEnabled
      ? command.llmPreTransformPrompt
      : undefined,
    isLlmArgumentParsingEnabled: command.isLlmArgumentParsingEnabled,
  })
  return bytesToHex(sha256(new TextEncoder().encode(value)))
}
