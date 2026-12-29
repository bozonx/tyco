import {
  isVariableSecretRef,
  missingVariables,
  renameVariableReferences,
  resolveVariables,
  SECRET_REF_PREFIX,
  substituteVariables,
  variableReferences,
  variableValuesOf,
  type AiProfile,
  type CommandConfig,
  type HttpCommandSettings,
  type LlmConfig,
  type LlmProvider,
  type UserConfig,
  type UserDataState,
  type VariableSubstitution,
  type VariableValues,
} from '@tyco/shared'

/** Minimal profile shape for variable usage tracking */
export type VariableUsageProfile = Pick<
  AiProfile,
  'id' | 'name' | 'http' | 'chatApprovals'
>

/**
 * What decides whether a command runs on this device: the platform, for the
 * `platforms` of a command, and the values of the variables here
 */
export interface CommandEnvironment {
  platform: string
  variables: VariableValues
  /** Secret ids (`var.<id>`, etc.) that have a value on this device, when known */
  secretIds?: ReadonlySet<string>
}

/** The fields of a tool's settings that take `{{var:NAME}}` */
const VARIABLE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  script: ['command', 'workingDirectory'],
  webhook: ['url', 'payloadTemplate'],
  'core.aiTask': ['prompt'],
  'core.profileTask': ['prompt'],
}

/** The names of the fields of `operationId` that take variables */
const variableFieldsOf = (operationId: string): readonly string[] =>
  VARIABLE_FIELDS[operationId] ?? []

/**
 * The texts of a command's settings that may refer to variables: those the run
 * fills. A webhook's body counts only for a POST request
 */
function commandVariableTemplates(
  operationId: string,
  operationConfig: Record<string, unknown>
): string[] {
  const texts: string[] = []
  for (const field of variableFieldsOf(operationId)) {
    if (
      operationId === 'webhook' &&
      field === 'payloadTemplate' &&
      operationConfig.method === 'GET'
    )
      continue
    const value = operationConfig[field]
    if (typeof value === 'string') texts.push(value)
  }
  if (operationId === 'webhook' && operationConfig.headers) {
    for (const value of Object.values(
      operationConfig.headers as Record<string, unknown>
    ))
      if (typeof value === 'string') texts.push(value)
  }
  return texts
}

/** The fields of a command that accept secret variables directly */
function commandTemplateEntries(
  operationId: string,
  operationConfig: Record<string, unknown>
): Array<{ template: string; canUseSecrets: boolean }> {
  const entries: Array<{ template: string; canUseSecrets: boolean }> = []
  for (const field of variableFieldsOf(operationId)) {
    if (
      operationId === 'webhook' &&
      field === 'payloadTemplate' &&
      operationConfig.method === 'GET'
    )
      continue
    const value = operationConfig[field]
    if (typeof value === 'string') {
      entries.push({
        template: value,
        canUseSecrets:
          operationId === 'webhook' ||
          (operationId === 'script' && field === 'command'),
      })
    }
  }
  if (operationId === 'webhook' && operationConfig.headers) {
    for (const value of Object.values(
      operationConfig.headers as Record<string, unknown>
    ))
      if (typeof value === 'string')
        entries.push({ template: value, canUseSecrets: true })
  }
  return entries
}

export interface CommandVariableIssues {
  missing: string[]
  cycles: string[]
  secretNames: string[]
}

/**
 * Variable issues that prevent `command` from running on this device: missing
 * values (including unset secrets when `secretIds` is given), cyclic
 * references, and misplaced or nested secret variables.
 */
export function commandVariableIssues(
  command: Pick<CommandConfig, 'operationId' | 'operationConfig'>,
  variables: VariableValues,
  secretIds?: ReadonlySet<string>
): CommandVariableIssues {
  const entries = commandTemplateEntries(
    command.operationId,
    command.operationConfig
  )
  const missing = new Set<string>()
  const cycles = new Set<string>()
  const secretNames = new Set<string>()
  for (const { template, canUseSecrets } of entries) {
    const names = variableReferences(template)
    for (const name of names) {
      const raw = variables[name]
      if (raw !== undefined && isVariableSecretRef(raw)) {
        if (!canUseSecrets) {
          secretNames.add(name)
        } else if (
          secretIds &&
          !secretIds.has(raw.slice(SECRET_REF_PREFIX.length))
        ) {
          missing.add(name)
        }
      }
    }
    const resolved = resolveVariables(names, variables)
    for (const name of resolved.missing) missing.add(name)
    for (const name of resolved.cycles) cycles.add(name)
    for (const name of resolved.nestedSecrets) secretNames.add(name)
  }
  return {
    missing: [...missing],
    cycles: [...cycles],
    secretNames: [...secretNames],
  }
}

/** The variables the command refers to that have no value on this device */
export const commandMissingVariables = (
  command: Pick<CommandConfig, 'operationId' | 'operationConfig'>,
  variables: VariableValues,
  secretIds?: ReadonlySet<string>
): string[] => {
  if (secretIds) {
    const issues = commandVariableIssues(command, variables, secretIds)
    return [...new Set([...issues.missing, ...issues.cycles])]
  }
  return missingVariables(
    commandVariableTemplates(command.operationId, command.operationConfig),
    variables
  )
}

/** Whether the command runs on `platform`: it names none, or that one */
export const isOnPlatform = (
  platforms: readonly string[] | undefined,
  platform: string
): boolean => !platforms?.length || platforms.includes(platform)

/** The fields `{{var:from}}` is renamed in, see `renameVariable` */
function renameInOperationConfig(
  operationId: string,
  operationConfig: Record<string, unknown>,
  from: string,
  to: string
): Record<string, unknown> {
  const fields = variableFieldsOf(operationId)
  if (!fields.length) return operationConfig
  const next = { ...operationConfig }
  for (const field of fields)
    if (typeof next[field] === 'string')
      next[field] = renameVariableReferences(next[field], from, to)
  if (operationId === 'webhook' && next.headers) {
    next.headers = Object.fromEntries(
      Object.entries(next.headers as Record<string, unknown>).map(
        ([name, value]) => [
          name,
          typeof value === 'string'
            ? renameVariableReferences(value, from, to)
            : value,
        ]
      )
    )
  }
  return next
}

/**
 * The parts of `config` that change when the variable `from` is renamed to
 * `to`: its declaration, and the references of the commands and of the base
 * URLs of the providers, which refer to it by name
 */
export function renameVariable(
  config: Pick<UserConfig, 'variables' | 'commands' | 'llm'> &
    Partial<Pick<UserConfig, 'variableValues'>>,
  id: string,
  to: string
): Pick<UserConfig, 'variables' | 'commands'> & {
  llm: LlmConfig
  variableValues?: Record<string, string>
} {
  const from = config.variables.find((variable) => variable.id === id)?.name
  const variables = config.variables.map((variable) =>
    variable.id === id && from && from !== to
      ? {
          ...variable,
          name: to,
          previousNames: [
            ...new Set([...(variable.previousNames ?? []), from]),
          ].filter((name) => name !== to),
        }
      : variable
  )
  if (!from || from === to)
    return {
      variables,
      commands: config.commands,
      llm: config.llm,
      ...(config.variableValues
        ? { variableValues: config.variableValues }
        : {}),
    }
  return {
    variables,
    ...(config.variableValues
      ? {
          variableValues: Object.fromEntries(
            Object.entries(config.variableValues).map(([key, value]) => [
              key,
              renameVariableReferences(value, from, to),
            ])
          ),
        }
      : {}),
    commands: config.commands.map((command) => {
      const operationConfig = renameInOperationConfig(
        command.operationId,
        command.operationConfig,
        from,
        to
      )
      return operationConfig === command.operationConfig
        ? command
        : { ...command, operationConfig }
    }),
    llm: {
      ...config.llm,
      providers: config.llm.providers.map((provider) => ({
        ...provider,
        baseUrl: renameVariableReferences(provider.baseUrl ?? '', from, to),
      })),
    },
  }
}

function commandUsesVariableId(
  command: CommandConfig,
  variableId: string | undefined
): boolean {
  if (!variableId) return false
  if (
    command.operationId !== 'core.aiTask' &&
    command.operationId !== 'core.profileTask'
  )
    return false
  const http = (command.operationConfig as { http?: HttpCommandSettings }).http
  return Boolean(
    http?.secretVariables?.some((grant) => grant.variableId === variableId)
  )
}

function profileUsesVariableId(
  profile: VariableUsageProfile,
  variableId: string | undefined
): boolean {
  if (!variableId) return false
  if (profile.http?.pickedSecretVariableIds?.includes(variableId)) return true
  return Boolean(
    profile.chatApprovals?.http?.some((approval) =>
      approval.secretVariableIds?.includes(variableId)
    )
  )
}

/** The commands, providers, profiles and variables that refer to `name` */
export function variableUsage(
  config: Pick<UserConfig, 'commands' | 'llm'> &
    Partial<Pick<UserConfig, 'variables' | 'variableValues'>>,
  name: string,
  profiles: readonly VariableUsageProfile[] = []
): {
  commandIds: string[]
  providerIds: string[]
  variableIds: string[]
  profileIds: string[]
} {
  const declaration = config.variables?.find(
    (variable) => variable.name === name
  )
  const refers = (text: string) => text.includes(`{{var:${name}}}`)
  const refersInDeviceValue = (text: string) =>
    refers(text) ||
    declaration?.previousNames?.some((old) => text.includes(`{{var:${old}}}`))
  const variableId = declaration?.id
  return {
    variableIds: (config.variables ?? [])
      .filter(
        (variable) =>
          variable.name !== name &&
          refersInDeviceValue(config.variableValues?.[variable.id] ?? '')
      )
      .map((variable) => variable.id),
    commandIds: config.commands
      .filter(
        (command) =>
          commandVariableTemplates(
            command.operationId,
            command.operationConfig
          ).some(refers) || commandUsesVariableId(command, variableId)
      )
      .map((command) => command.id),
    providerIds: config.llm.providers
      .filter((provider) => refers(provider.baseUrl ?? ''))
      .map((provider) => provider.id),
    profileIds: profiles
      .filter((profile) => profileUsesVariableId(profile, variableId))
      .map((profile) => profile.id),
  }
}

/**
 * The values of the variables on this device, from the joined config and the
 * user data state of the backend
 */
export const deviceVariableValues = (
  config: Pick<UserConfig, 'variables' | 'variableValues'> | undefined,
  userData: Pick<UserDataState, 'path' | 'deviceId'> | undefined
): VariableValues =>
  variableValuesOf(
    {
      variables: config?.variables ?? [],
      variableValues: config?.variableValues ?? {},
    },
    { userDir: userData?.path ?? '', deviceId: userData?.deviceId ?? '' }
  )

/**
 * The base URL of a custom provider as it is on this device; see
 * `substituteVariables`
 */
export const providerBaseUrl = (
  provider: LlmProvider,
  variables: VariableValues
): VariableSubstitution =>
  substituteVariables((provider.baseUrl ?? '').trim(), variables, 'url')

/**
 * The LLM settings with the base URLs of this device. A provider whose URL
 * refers to a variable without a value here gets none, so that its models are
 * not offered rather than sent to a wrong address
 */
export function withProviderVariables(
  llm: LlmConfig,
  variables: VariableValues
): LlmConfig {
  return {
    ...llm,
    providers: llm.providers.map((provider) => {
      const url = providerBaseUrl(provider, variables)
      return { ...provider, baseUrl: url.ok ? url.value : '' }
    }),
  }
}
