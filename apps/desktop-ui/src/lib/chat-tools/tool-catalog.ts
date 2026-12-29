import type {
  CommandRunSource,
  HttpOriginApproval,
  ProfileCommandFilesAccess,
  ProfileCommandProjectAccess,
  ProfileToolSettings,
  ToolCatalogSettings,
  ToolPolicy,
  ToolAnnotations,
  ToolRef,
  ToolSourceKind,
  ToolCallContext,
  ToolState,
} from '@tyco/shared'

import type { RegisteredOperation } from '../operations/operation-types'

/**
 * Tool sources, their MCP annotations and the permissions to them: which tools
 * a profile, the "Ask AI" chat or an AI command gets, and how freely they run.
 * Rust mirrors the keys and the defaults in `services/ai_tools/permissions.rs`.
 * See `dev_docs/architecture.md`, "Tool sources and permissions"
 */

/** Profile tool settings as they may be read, from a readonly profile too */
export interface ProfileToolSettingsView {
  readonly sources: Readonly<Record<string, { readonly isEnabled: boolean }>>
  readonly tools: Readonly<Record<string, ToolState>>
  /** The only commands offered; all of them when unset */
  readonly pickedCommandIds?: readonly string[]
}

/** A tool source: its kind and id */
export interface ToolSourceRef {
  kind: ToolSourceKind
  id: string
}

/** The built-in sources */
export const CORE_SOURCE_IDS = {
  files: 'files',
  projects: 'projects',
  web: 'web',
  http: 'http',
  memory: 'memory',
  replyBlocks: 'replyBlocks',
  attachments: 'attachments',
  system: 'system',
  debug: 'debug',
} as const

export const coreSource = (
  id: (typeof CORE_SOURCE_IDS)[keyof typeof CORE_SOURCE_IDS]
): ToolSourceRef => ({ kind: 'core', id })

export const PROJECTS_SOURCE = coreSource(CORE_SOURCE_IDS.projects)
export const FILES_SOURCE = coreSource(CORE_SOURCE_IDS.files)
export const WEB_SOURCE = coreSource(CORE_SOURCE_IDS.web)
export const HTTP_SOURCE = coreSource(CORE_SOURCE_IDS.http)
export const MEMORY_SOURCE = coreSource(CORE_SOURCE_IDS.memory)
export const REPLY_BLOCKS_SOURCE = coreSource(CORE_SOURCE_IDS.replyBlocks)
export const ATTACHMENTS_SOURCE = coreSource(CORE_SOURCE_IDS.attachments)
export const SYSTEM_SOURCE = coreSource(CORE_SOURCE_IDS.system)
export const DEBUG_SOURCE = coreSource(CORE_SOURCE_IDS.debug)
/** The user's commands, one tool each */
export const COMMANDS_SOURCE: ToolSourceRef = {
  kind: 'commands',
  id: 'commands',
}

/**
 * The core sources a profile always has, with no switch: memory follows the
 * profile's memory mode, the rest is part of every chat
 */
const ALWAYS_ON_CORE_IDS: ReadonlySet<string> = new Set([
  CORE_SOURCE_IDS.memory,
  CORE_SOURCE_IDS.replyBlocks,
  CORE_SOURCE_IDS.attachments,
  CORE_SOURCE_IDS.debug,
])

/** Whether a source is always on where it is offered, without settings */
export const isAlwaysOnSource = (source: ToolSourceRef) =>
  source.kind === 'core' && ALWAYS_ON_CORE_IDS.has(source.id)

/** The sources "Ask AI" may get: the web by its switch, and the helpers */
const ASK_AI_CORE_IDS: ReadonlySet<string> = new Set([
  CORE_SOURCE_IDS.web,
  CORE_SOURCE_IDS.replyBlocks,
  CORE_SOURCE_IDS.attachments,
  CORE_SOURCE_IDS.debug,
])

/** Escapes the separator of the keys; Rust has the same in `key_part` */
const keyPart = (part: string) =>
  part.replaceAll('%', '%25').replaceAll(':', '%3A')

const withoutKey = <T>(record: Record<string, T>, key: string) => {
  const { [key]: _removed, ...rest } = record
  return rest
}

/** The key of a source in the settings: `<kind>:<id>` */
export const sourceKey = (source: ToolSourceRef) =>
  `${keyPart(source.kind)}:${keyPart(source.id)}`

/** The key of a tool in the settings: `<kind>:<id>:<tool>` */
export const toolKey = (source: ToolSourceRef, toolName: string) =>
  `${sourceKey(source)}:${keyPart(toolName)}`

/** Persisted and session grants distinguish changes to a command's recipient. */
export const toolApprovalTargetKey = (
  tool: Pick<CatalogTool, 'source' | 'name' | 'recipientRevision'>
): string => {
  const key = toolKey(tool.source, tool.name)
  return tool.recipientRevision ? `${key}:${tool.recipientRevision}` : key
}

/** It changes nothing; MCP assumes a tool may */
export const isReadOnlyTool = (annotations: ToolAnnotations) =>
  annotations.readOnlyHint === true

/**
 * A change it makes deletes or cannot be undone; MCP assumes so of a tool that
 * is not read-only
 */
export const isDestructiveTool = (annotations: ToolAnnotations) =>
  !isReadOnlyTool(annotations) && annotations.destructiveHint !== false

/**
 * It reaches outside the app: the network, a script, another program; MCP
 * assumes so. The chat asks before such a call once it holds personal data
 */
export const isOpenWorldTool = (annotations: ToolAnnotations) =>
  annotations.openWorldHint !== false

/** A tool that only reads the app's data */
export const READ_ONLY_TOOL: ToolAnnotations = {
  readOnlyHint: true,
  openWorldHint: false,
}

/** A tool that changes the app's data and can be undone */
export const WRITE_TOOL: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
}

/** A tool that deletes the app's data */
export const DELETE_TOOL: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
}

/**
 * A user command called as a tool: Tyco cannot know what it does, a script or
 * an AI command with a model of its own, so it reaches out and changes data;
 * that it deletes is not claimed, the user wrote it
 */
export const COMMAND_TOOL: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
}

/**
 * `web_search` and `web_fetch`: they read the network and change nothing, so
 * they run freely; the chat asks before they carry personal data out
 */
export const WEB_READ_TOOL: ToolAnnotations = {
  readOnlyHint: true,
  openWorldHint: true,
}

/** `http_request`: any method of any API, a DELETE too */
export const HTTP_REQUEST_TOOL: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: true,
}

/**
 * The annotations the host goes by: as MCP has it, those of a party it does not
 * trust are left out, so a third-party plugin's tool takes the cautious
 * defaults whatever it declares
 */
export const trustedAnnotations = (
  annotations: ToolAnnotations,
  isThirdParty: boolean
): ToolAnnotations => (isThirdParty ? {} : annotations)

/** What the catalog knows of a tool to decide on it */
export interface CatalogTool {
  source: ToolSourceRef
  name: string
  recipientRevision?: string
  /** What it may do; see `isReadOnlyTool` and the others for the defaults */
  annotations: ToolAnnotations
  /**
   * The policy when the user set none, over the one of its annotations: the
   * file tools take theirs from the project permissions, say
   */
  defaultPolicy?: ToolPolicy
  /** A tool of a plugin that does not come with Tyco */
  isThirdParty?: boolean
}

/**
 * The policy of a tool the user set none for: a read-only tool runs freely, the
 * rest asks. As MCP has it, the annotations of a third party decide nothing:
 * its tools ask
 */
export function defaultToolPolicy(tool: CatalogTool): ToolPolicy {
  if (tool.defaultPolicy) return tool.defaultPolicy
  if (tool.source.kind === 'commands') return 'ask'
  if (tool.source.kind === 'plugin' && tool.isThirdParty) return 'ask'
  return isReadOnlyTool(tool.annotations) ? 'allow' : 'ask'
}

/** Whether a profile has a source when it set nothing for it */
export const isSourceEnabledByDefault = (kind: ToolSourceKind) =>
  kind === 'core' || kind === 'plugin' || kind === 'commands'

/**
 * Whether a source is available at all; the user may switch any source of the
 * catalog off everywhere. The always-on helpers are never switched
 */
export function isSourceAvailable(
  catalog: ToolCatalogSettings | undefined,
  source: ToolSourceRef
): boolean {
  if (isAlwaysOnSource(source)) return true
  return catalog?.sources[sourceKey(source)]?.isEnabled !== false
}

/**
 * Whether a tool is available to profiles and AI commands: its source is and
 * the user did not switch the tool off everywhere. Nothing offers an
 * unavailable tool
 */
export function isToolAvailable(
  catalog: ToolCatalogSettings | undefined,
  tool: Pick<CatalogTool, 'source' | 'name'>
): boolean {
  if (!isSourceAvailable(catalog, tool.source)) return false
  if (isAlwaysOnSource(tool.source)) return true
  return catalog?.tools?.[toolKey(tool.source, tool.name)]?.isEnabled !== false
}

/** The catalog with a source switched everywhere; only "off" is kept */
export function withSourceAvailable(
  catalog: ToolCatalogSettings | undefined,
  source: ToolSourceRef,
  isEnabled: boolean
): ToolCatalogSettings {
  const sources = withoutKey(catalog?.sources ?? {}, sourceKey(source))
  return {
    ...catalog,
    sources: isEnabled
      ? sources
      : { ...sources, [sourceKey(source)]: { isEnabled } },
  }
}

/** The catalog with a tool switched everywhere; only "off" is kept */
export function withToolAvailable(
  catalog: ToolCatalogSettings | undefined,
  tool: Pick<CatalogTool, 'source' | 'name'>,
  isEnabled: boolean
): ToolCatalogSettings {
  const key = toolKey(tool.source, tool.name)
  const tools = withoutKey(catalog?.tools ?? {}, key)
  return {
    sources: catalog?.sources ?? {},
    ...catalog,
    tools: isEnabled ? tools : { ...tools, [key]: { isEnabled } },
  }
}

/**
 * Whether a profile sets the tools of a source one by one. The file tools it
 * does not: the permissions of each project decide, the source is one switch
 */
export const hasPerToolSettings = (source: ToolSourceRef) =>
  !(source.kind === 'core' && source.id === CORE_SOURCE_IDS.files)

/** Whether the profile has the source on; commands are picked one by one */
export function isSourceEnabledInProfile(
  settings: ProfileToolSettingsView | undefined,
  source: ToolSourceRef
): boolean {
  if (isAlwaysOnSource(source)) return true
  // a profile has no switch for its files: the project permissions decide
  if (source.kind === 'core' && source.id === CORE_SOURCE_IDS.files) return true
  return (
    settings?.sources[sourceKey(source)]?.isEnabled ??
    isSourceEnabledByDefault(source.kind)
  )
}

/** Whether a saved command's operation may be exposed to a model. */
export function canOfferCommandOperation(
  operation: RegisteredOperation | undefined,
  catalog: ToolCatalogSettings | undefined,
  settings?: ProfileToolSettingsView
): boolean {
  if (!operation || operation.canRunFromChat === false) return false
  if (operation.owner.kind === 'core') return true
  const source = { kind: 'plugin', id: operation.owner.pluginId } as const
  return (
    isSourceAvailable(catalog, source) &&
    isSourceEnabledInProfile(settings, source)
  )
}

/**
 * The state of a tool in a profile: off when its source is unavailable or off
 * in the profile, or the tool itself is; otherwise the profile's policy for it
 * or the default one
 */
export function effectiveToolState(
  catalog: ToolCatalogSettings | undefined,
  settings: ProfileToolSettingsView | undefined,
  tool: CatalogTool
): ToolState {
  if (!isToolAvailable(catalog, tool)) return 'off'
  if (!isSourceEnabledInProfile(settings, tool.source)) return 'off'
  if (tool.source.kind === 'commands' && !isCommandPicked(settings, tool.name))
    return 'off'
  if (!hasPerToolSettings(tool.source)) return defaultToolPolicy(tool)
  const byName = settings?.tools[toolKey(tool.source, tool.name)]
  if (byName === 'off' || byName === 'ask') return byName
  return settings?.tools[toolApprovalTargetKey(tool)] ?? defaultToolPolicy(tool)
}

/** The policy a profile runs a tool with; undefined when it is off */
export function effectiveToolPolicy(
  catalog: ToolCatalogSettings | undefined,
  settings: ProfileToolSettingsView | undefined,
  tool: CatalogTool
): ToolPolicy | undefined {
  const state = effectiveToolState(catalog, settings, tool)
  return state === 'off' ? undefined : state
}

/** Settings with nothing changed from the defaults */
export const emptyProfileToolSettings = (): ProfileToolSettings => ({
  sources: {},
  tools: {},
})

/** The settings with a source switched; only a change from the default is kept */
export function withSourceEnabled(
  settings: ProfileToolSettings | undefined,
  source: ToolSourceRef,
  isEnabled: boolean
): ProfileToolSettings {
  const current = settings ?? emptyProfileToolSettings()
  const key = sourceKey(source)
  return {
    ...current,
    sources:
      isEnabled === isSourceEnabledByDefault(source.kind)
        ? withoutKey(current.sources, key)
        : { ...current.sources, [key]: { isEnabled } },
  }
}

/** The settings with a tool's state; only a change from the default is kept */
export function withToolState(
  settings: ProfileToolSettings | undefined,
  tool: CatalogTool,
  state: ToolState
): ProfileToolSettings {
  const current = settings ?? emptyProfileToolSettings()
  const key = toolKey(tool.source, tool.name)
  const tools = Object.fromEntries(
    Object.entries(current.tools).filter(
      ([stored]) =>
        stored !== key &&
        !(
          state !== 'allow' &&
          tool.recipientRevision !== undefined &&
          stored.startsWith(`${key}:`)
        )
    )
  )
  if (state !== defaultToolPolicy(tool)) {
    tools[state === 'allow' ? toolApprovalTargetKey(tool) : key] = state
  }
  return { ...current, tools }
}

/** Whether the profile offers a command: all are, unless it picks some */
export const isCommandPicked = (
  settings: ProfileToolSettingsView | undefined,
  commandId: string
) => settings?.pickedCommandIds?.includes(commandId) ?? true

/**
 * The settings offering only the `commandIds` picked, or every command, new
 * ones too, when undefined
 */
export function withPickedCommands(
  settings: ProfileToolSettings | undefined,
  commandIds: readonly string[] | undefined
): ProfileToolSettings {
  const { pickedCommandIds: _previous, ...current } =
    settings ?? emptyProfileToolSettings()
  return commandIds
    ? { ...current, pickedCommandIds: [...commandIds] }
    : current
}

/**
 * The settings with the state of a whole source: `off` switches it off, the
 * rest switch it on with every tool of `tools` at that state
 */
export function withSourceState(
  settings: ProfileToolSettings | undefined,
  tools: readonly CatalogTool[],
  state: ToolState
): ProfileToolSettings | undefined {
  const source = tools[0]?.source
  if (!source) return settings
  if (state === 'off') return withSourceEnabled(settings, source, false)
  return tools.reduce(
    (current, tool) => withToolState(current, tool, state),
    withSourceEnabled(settings, source, true)
  )
}

/**
 * The state of a whole source shown on its header: `off` when it is off, the
 * state its tools share, or `mixed`
 */
export function sourceState(
  catalog: ToolCatalogSettings | undefined,
  settings: ProfileToolSettingsView | undefined,
  tools: readonly CatalogTool[]
): ToolState | 'mixed' {
  const source = tools[0]?.source
  if (!source || !isSourceEnabledInProfile(settings, source)) return 'off'
  const states = new Set(
    tools
      .filter((tool) => isToolAvailable(catalog, tool))
      .map((tool) => effectiveToolState(catalog, settings, tool))
  )
  if (states.size === 0) return 'off'
  return states.size === 1 ? [...states][0] : 'mixed'
}

/** Whether a whitelist has a tool: its whole source or the tool itself */
export function whitelistHas(
  refs: readonly ToolRef[],
  source: ToolSourceRef,
  toolName: string,
  recipientRevision?: string
): boolean {
  return refs.some(
    (ref) =>
      ref.sourceKind === source.kind &&
      ref.sourceId === source.id &&
      (recipientRevision === undefined
        ? ref.toolName === undefined || ref.toolName === toolName
        : ref.toolName === toolName &&
          ref.recipientRevision === recipientRevision)
  )
}

/** Whether two references name the same tool or source */
export const isSameToolRef = (a: ToolRef, b: ToolRef) =>
  a.sourceKind === b.sourceKind &&
  a.sourceId === b.sourceId &&
  a.toolName === b.toolName &&
  a.recipientRevision === b.recipientRevision

/** The reference of a command in a whitelist */
export const commandToolRef = (
  commandId: string,
  recipientRevision?: string
): ToolRef => ({
  sourceKind: 'commands',
  sourceId: COMMANDS_SOURCE.id,
  toolName: commandId,
  ...(recipientRevision ? { recipientRevision } : {}),
})

/** How deep AI commands may nest */
export const AI_COMMAND_MAX_DEPTH = 3

const PROFILE_COMMAND_RESERVED_SOURCES = new Set<string>([
  CORE_SOURCE_IDS.files,
  CORE_SOURCE_IDS.memory,
  CORE_SOURCE_IDS.attachments,
])

export function canGrantProfileCommandTool(source: ToolSourceRef): boolean {
  return (
    source.kind !== 'core' || !PROFILE_COMMAND_RESERVED_SOURCES.has(source.id)
  )
}

/** Combined profile-level remembered chat approvals (shared + device-local) */
export interface ResolvedProfileChatApprovals {
  http?: readonly HttpOriginApproval[]
  leakTargets?: readonly string[]
}

/**
 * Whether `tool` was explicitly set to `allow` in `AiProfile.tools` (as opposed
 * to only being `allow` by default). An explicit `allow` covers a static tool's
 * own `leakTarget`.
 */
export function isExplicitProfileToolAllow(
  scope: ToolScope,
  tool: Pick<CatalogTool, 'source' | 'name' | 'recipientRevision'>
): boolean {
  if (scope.kind !== 'profile') return false
  return scope.settings?.tools?.[toolApprovalTargetKey(tool)] === 'allow'
}

/** Where tools are offered, and what decides about them */
export type ToolScope =
  /** The "Ask AI" chat: the web by its switch and the helpers, never asking */
  | { kind: 'askAi'; isWebEnabled: boolean }
  /** A profile's chat: its settings, its memory mode */
  | {
      kind: 'profile'
      profileId: string
      settings: ProfileToolSettings | undefined
      catalog: ToolCatalogSettings | undefined
      chatApprovals?: ResolvedProfileChatApprovals
    }
  /** An AI command: its whitelist, every tool on it runs without asking */
  | {
      kind: 'aiCommand'
      commandId: string
      isQuiet?: boolean
      callerCommandIds?: readonly string[]
      runSource?: CommandRunSource
      tools: readonly ToolRef[]
      catalog: ToolCatalogSettings | undefined
    }
  | {
      kind: 'profileCommand'
      profileId: string
      commandId: string
      isQuiet?: boolean
      callerCommandIds?: readonly string[]
      runSource?: CommandRunSource
      tools: readonly ToolRef[]
      catalog: ToolCatalogSettings | undefined
      isAvailable?: boolean
      profileFilesAccess?: ProfileCommandFilesAccess
      projectPermissions?: Readonly<Record<string, ProfileCommandProjectAccess>>
    }

export function isQuietTool(source: ToolSourceRef, name?: string): boolean {
  return (
    source.kind === 'commands' ||
    (source.kind === 'core' &&
      (source.id === CORE_SOURCE_IDS.web ||
        source.id === CORE_SOURCE_IDS.http ||
        source.id === CORE_SOURCE_IDS.system ||
        (source.id === CORE_SOURCE_IDS.debug && name === 'get_current_time')))
  )
}

/**
 * The state of a tool where it is offered. Each caller decides how it handles a
 * tool that requests confirmation.
 */
export function toolStateIn(scope: ToolScope, tool: CatalogTool): ToolState {
  if (
    tool.source.kind === 'core' &&
    tool.source.id === CORE_SOURCE_IDS.projects &&
    scope.kind !== 'profile'
  )
    return 'off'
  switch (scope.kind) {
    case 'askAi':
      if (tool.source.kind !== 'core' || !ASK_AI_CORE_IDS.has(tool.source.id))
        return 'off'
      if (tool.source.id === CORE_SOURCE_IDS.web && !scope.isWebEnabled)
        return 'off'
      // its own web switch decides, not the catalog of profiles and commands
      return 'allow'
    case 'profile':
      if (isAlwaysOnSource(tool.source)) return tool.defaultPolicy ?? 'allow'
      return effectiveToolState(scope.catalog, scope.settings, tool)
    case 'profileCommand':
      if (scope.isAvailable === false || !isToolAvailable(scope.catalog, tool))
        return 'off'
      if (
        tool.source.kind === 'core' &&
        (tool.source.id === CORE_SOURCE_IDS.attachments ||
          tool.source.id === CORE_SOURCE_IDS.replyBlocks)
      )
        return 'off'
      if (
        tool.source.kind === 'core' &&
        (tool.source.id === CORE_SOURCE_IDS.files ||
          tool.source.id === CORE_SOURCE_IDS.memory)
      )
        return 'allow'
      if (scope.isQuiet && !isQuietTool(tool.source, tool.name)) return 'off'
      return canGrantProfileCommandTool(tool.source) &&
        whitelistHas(
          scope.tools,
          tool.source,
          tool.name,
          tool.recipientRevision
        )
        ? 'allow'
        : 'off'
    case 'aiCommand':
      if (!isToolAvailable(scope.catalog, tool)) return 'off'
      if (scope.isQuiet && !isQuietTool(tool.source, tool.name)) return 'off'
      return whitelistHas(
        scope.tools,
        tool.source,
        tool.name,
        tool.recipientRevision
      )
        ? 'allow'
        : 'off'
  }
}

/**
 * Whether a run nobody answers was given the tool by name: on an AI command's
 * or a profile command's whitelist.
 */
export function isGrantedByCommand(
  scope: ToolScope,
  tool: Pick<CatalogTool, 'source' | 'name' | 'recipientRevision'>
): boolean {
  switch (scope.kind) {
    case 'aiCommand':
      return whitelistHas(
        scope.tools,
        tool.source,
        tool.name,
        tool.recipientRevision
      )
    case 'profileCommand':
      return (
        canGrantProfileCommandTool(tool.source) &&
        whitelistHas(
          scope.tools,
          tool.source,
          tool.name,
          tool.recipientRevision
        )
      )
    default:
      return false
  }
}

/** Whether somebody can answer a call that asks where tools are offered */
export const canAskIn = (scope: ToolScope) =>
  scope.kind === 'askAi' || scope.kind === 'profile'

/** Where Rust is told a call comes from, to check it again */
export function toolCallContextOf(scope: ToolScope): ToolCallContext {
  switch (scope.kind) {
    case 'askAi':
      return { kind: 'askAi' }
    case 'profile':
      return { kind: 'profile', profileId: scope.profileId }
    case 'profileCommand':
      return {
        kind: 'profileCommand',
        profileId: scope.profileId,
        commandId: scope.commandId,
      }
    case 'aiCommand':
      return { kind: 'aiCommand', commandId: scope.commandId }
  }
}
