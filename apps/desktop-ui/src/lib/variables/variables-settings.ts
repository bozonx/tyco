import {
  BUILTIN_VARIABLES,
  variableNameIssue,
  variableReferences,
  resolveVariables,
  variableSecretRef,
  type CommandConfig,
  type HttpCommandSettings,
  type LlmProvider,
  type UserConfig,
  type VariableConfig,
  type VariableNameIssue,
} from '@tyco/shared'

import {
  renameVariable,
  variableUsage,
  type VariableUsageProfile,
} from './command-variables'

type VariablesConfig = Pick<
  UserConfig,
  'variables' | 'variableValues' | 'commands' | 'llm'
>

/** What the user is told about a name that cannot be taken */
const NAME_ISSUE_KEYS: Readonly<Record<VariableNameIssue, string>> = {
  noName: 'variables.errorNoName',
  invalidName: 'variables.errorInvalidName',
  builtinName: 'variables.errorBuiltinName',
  nameTaken: 'variables.errorNameTaken',
}

/** Why `name` cannot be taken, as an i18n key */
export const nameIssueKey = (
  name: string,
  variables: readonly VariableConfig[],
  ownId?: string
): string | undefined => {
  const issue = variableNameIssue(name, variables, ownId)
  return issue && NAME_ISSUE_KEYS[issue]
}

/** The longest variable id, as for every entity id */
const MAX_ID_LENGTH = 64

/** A stable id for a new variable named `name`, unique among `taken` */
export function newVariableId(name: string, taken: readonly string[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
      .slice(0, MAX_ID_LENGTH) || 'variable'
  let id = base
  for (let index = 2; taken.includes(id); index += 1) {
    const suffix = `-${index}`
    id = `${base.slice(0, MAX_ID_LENGTH - suffix.length)}${suffix}`
  }
  return id
}

/**
 * Declares a variable, with `value` as its value on this device; returns why it
 * cannot be, as an i18n key. Other devices set their own value. Whether it is
 * secret is fixed here: a secret value is never shown back, so it could not
 * become a plain one
 */
export function addVariable(
  config: VariablesConfig,
  name: string,
  value = '',
  isSecret = false
): { ok: true; variable: VariableConfig } | { ok: false; issueKey: string } {
  const trimmed = name.trim()
  const issueKey = nameIssueKey(trimmed, config.variables)
  if (issueKey) return { ok: false, issueKey }
  const variable: VariableConfig = {
    id: newVariableId(
      trimmed,
      config.variables.map((item) => item.id)
    ),
    name: trimmed,
    ...(isSecret ? { isSecret: true } : {}),
  }
  config.variables = [variable, ...config.variables]
  if (!isSecret) setVariableValue(config, variable.id, value)
  return { ok: true, variable }
}

/**
 * Renames the variable `id`, and the references to it in the commands and the
 * base URLs of the providers; returns why it cannot be, as an i18n key
 */
export function renameVariableIn(
  config: VariablesConfig,
  id: string,
  name: string
): string | undefined {
  const trimmed = name.trim()
  const issueKey = nameIssueKey(trimmed, config.variables, id)
  if (issueKey) return issueKey
  const renamed = renameVariable(config, id, trimmed)
  config.variables = renamed.variables
  if (renamed.variableValues) config.variableValues = renamed.variableValues
  config.commands = renamed.commands
  config.llm = renamed.llm
  return undefined
}

/** Removes the declaration, its device value, and HTTP command grants */
export function removeVariable(config: VariablesConfig, id: string): void {
  config.variables = config.variables.filter((variable) => variable.id !== id)
  setVariableValue(config, id, '')
  config.commands = config.commands.map((command) => {
    if (
      command.operationId !== 'core.aiTask' &&
      command.operationId !== 'core.profileTask'
    )
      return command
    const http = (command.operationConfig as { http?: HttpCommandSettings })
      .http
    if (!http?.secretVariables?.some((grant) => grant.variableId === id))
      return command
    return {
      ...command,
      operationConfig: {
        ...command.operationConfig,
        http: {
          ...http,
          secretVariables: http.secretVariables.filter(
            (grant) => grant.variableId !== id
          ),
        },
      },
    }
  })
}

/** Sets the value on this device; a blank one unsets it */
export function setVariableValue(
  config: VariablesConfig,
  id: string,
  value: string
): void {
  const { [id]: _previous, ...rest } = config.variableValues
  config.variableValues = value.trim() ? { ...rest, [id]: value } : rest
}

/**
 * Whether the variable has a value on this device: a secret one in the secret
 * store, see `hasSecretValue`
 */
export const hasVariableValue = (
  variable: VariableConfig,
  config: Pick<UserConfig, 'variableValues'>,
  hasSecretValue: (variableId: string) => boolean
): boolean =>
  variable.isSecret
    ? hasSecretValue(variable.id)
    : Boolean(config.variableValues[variable.id]?.trim())

/**
 * The names of the commands, providers, profiles and variables that refer to
 * `name`
 */
export interface VariableUsers {
  commandLabels: string[]
  providerLabels: string[]
  profileLabels: string[]
  variableNames: string[]
}

/**
 * Who refers to the variable `name`, as the user knows them; `commandLabel`
 * names a command
 */
export function variableUsers(
  config: VariablesConfig,
  name: string,
  commandLabel: (command: CommandConfig) => string,
  profiles: readonly VariableUsageProfile[] = []
): VariableUsers {
  const usage = variableUsage(config, name, profiles)
  const pick = <T extends { id: string }>(
    items: readonly T[],
    ids: readonly string[]
  ): T[] => items.filter((item) => ids.includes(item.id))
  return {
    commandLabels: pick(config.commands, usage.commandIds).map(commandLabel),
    providerLabels: pick(config.llm.providers, usage.providerIds).map(
      (provider: LlmProvider) => provider.name?.trim() || provider.type
    ),
    profileLabels: pick(profiles, usage.profileIds).map(
      (profile) => profile.name?.trim() || profile.id
    ),
    variableNames: pick(config.variables, usage.variableIds).map(
      (variable) => variable.name
    ),
  }
}

/**
 * How many commands, providers, profiles and variables refer to the variable
 * `name`
 */
export function variableUsageCount(
  config: VariablesConfig,
  name: string,
  profiles: readonly VariableUsageProfile[] = []
): number {
  const usage = variableUsage(config, name, profiles)
  return (
    usage.commandIds.length +
    usage.providerIds.length +
    usage.profileIds.length +
    usage.variableIds.length
  )
}

/**
 * The declared variables that something refers to and that have no value on
 * this device: what refers to them does not run here. An unused variable
 * without a value is no problem
 */
export const unsetUsedVariables = (
  config: VariablesConfig,
  hasSecretValue: (variableId: string) => boolean = () => false,
  profiles: readonly VariableUsageProfile[] = []
): VariableConfig[] =>
  config.variables.filter(
    (variable) =>
      !hasVariableValue(variable, config, hasSecretValue) &&
      variableUsageCount(config, variable.name, profiles) > 0
  )

/**
 * What a `{{var:NAME}}` of a template lacks on this device: a value (`notSet`),
 * a declaration (`notDeclared`), a valid name (`invalidName`), or the case of a
 * declared name (`wrongCase`)
 */
export type VariableReferenceIssue =
  | { kind: 'cycle'; name: string }
  /** A secret variable referenced inside another variable's value */
  | { kind: 'nestedSecret'; name: string }
  /** A secret variable where it cannot go */
  | { kind: 'secretNotAllowed'; name: string }
  | { kind: 'notSet'; name: string; variableId: string }
  | { kind: 'notDeclared'; name: string }
  | { kind: 'invalidName'; name: string }
  | { kind: 'wrongCase'; name: string; expected: string }

const builtinNames: readonly string[] = BUILTIN_VARIABLES

/** What the field of `templates` takes, and what this device has */
export interface VariableReferenceOptions {
  /** The field takes secret variables, see `canTakeSecretVariables` */
  canUseSecrets?: boolean
  /** Whether this device has the value of the secret variable */
  hasSecretValue?: (variableId: string) => boolean
}

/** The issues of the references in `templates`, each name once */
export function variableReferenceIssues(
  templates: readonly string[],
  config: Pick<UserConfig, 'variables' | 'variableValues'>,
  options: VariableReferenceOptions = {}
): VariableReferenceIssue[] {
  const hasSecretValue = options.hasSecretValue ?? (() => true)
  const values = Object.fromEntries(
    config.variables.flatMap((variable) => {
      if (variable.isSecret)
        return [[variable.name, variableSecretRef(variable.id)]]
      const value = config.variableValues[variable.id]
      return value?.trim() ? [[variable.name, value]] : []
    })
  )
  for (const name of builtinNames) values[name] = ''
  const referenced = templates.flatMap(variableReferences)
  const resolved = resolveVariables(referenced, values)
  const isSecret = (name: string) =>
    config.variables.some((item) => item.name === name && item.isSecret)
  const nestedSecrets = new Set(resolved.nestedSecrets)
  const misplaced = new Set(
    options.canUseSecrets ? [] : referenced.filter(isSecret)
  )
  const unsetSecrets = config.variables.filter(
    (variable) =>
      variable.isSecret &&
      referenced.includes(variable.name) &&
      !misplaced.has(variable.name) &&
      !nestedSecrets.has(variable.name) &&
      !hasSecretValue(variable.id)
  )
  const names = new Set([
    ...misplaced,
    ...nestedSecrets,
    ...resolved.missing,
    ...resolved.cycles,
    ...unsetSecrets.map((variable) => variable.name),
  ])
  return [...names].flatMap((name): VariableReferenceIssue[] => {
    if (misplaced.has(name)) return [{ kind: 'secretNotAllowed', name }]
    if (nestedSecrets.has(name)) return [{ kind: 'nestedSecret', name }]
    if (resolved.cycles.includes(name)) return [{ kind: 'cycle', name }]
    if (builtinNames.includes(name)) return []
    const variable = config.variables.find((item) => item.name === name)
    if (variable)
      return hasVariableValue(variable, config, hasSecretValue)
        ? []
        : [{ kind: 'notSet', name, variableId: variable.id }]
    const upper = name.toUpperCase()
    const sameName = config.variables.find(
      (item) => item.name.toUpperCase() === upper
    )
    if (sameName) return [{ kind: 'wrongCase', name, expected: sameName.name }]
    return variableNameIssue(name, config.variables) === 'invalidName'
      ? [{ kind: 'invalidName', name }]
      : [{ kind: 'notDeclared', name }]
  })
}
