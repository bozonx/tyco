import type {
  AiFileRoot,
  AiProfile,
  CommandConfig,
  CoreOperationId,
  HttpCommandSettings,
  ProfileCommandFilesAccess,
  ProfileCommandMemoryMode,
  ProfileCommandOperationConfig,
  ProfileCommandProjectAccess,
  ProfileToolSettings,
  ProjectPermission,
  SensitiveFileAccess,
  ToolCatalogSettings,
  ToolRef,
} from '@tyco/shared'
import { isRecord } from '@tyco/shared/value-guards'

import {
  configProfileFields,
  configProfileKey,
} from '../ai-profiles/profile-ref'
import { toolRefOf } from '../ai-commands/ai-command-config'
import {
  PROFILE_FILES_ROOT,
  PROJECT_ROOT_PREFIX,
} from '../chat-tools/file-location'
import {
  CORE_SOURCE_IDS,
  canGrantProfileCommandTool,
  commandToolRef,
  effectiveToolState,
  isSameToolRef,
  whitelistHas,
  type CatalogTool,
  type ToolScope,
} from '../chat-tools/tool-catalog'

export const PROFILE_COMMAND_OPERATION_ID =
  'core.profileTask' satisfies CoreOperationId

export const PROFILE_COMMAND_FILES_ACCESS_LEVELS: readonly ProfileCommandFilesAccess[] =
  ['none', 'read', 'readAndCreate', 'write', 'full']

export const PROFILE_COMMAND_PROJECT_ACCESS_LEVELS: readonly ProfileCommandProjectAccess[] =
  ['read', 'write', 'full']

export const PROFILE_COMMAND_MEMORY_MODES: readonly ProfileCommandMemoryMode[] =
  ['read-only', 'off']

/**
 * The access to `workspace/` of a command that does not set it: read-only,
 * since a command's input is untrusted text and the profile's chats read what
 * it writes there. Rust mirrors it (`ProfileCommandFilesAccess::default`).
 */
export function effectiveProfileCommandFilesAccess(
  access: ProfileCommandFilesAccess | undefined | null
): ProfileCommandFilesAccess {
  return access ?? 'read'
}

/** The memory a run gets: none when the command or its profile turns it off. */
export function profileCommandMemoryMode(
  config: Pick<ProfileCommandOperationConfig, 'memoryMode'>,
  profile: Pick<AiProfile, 'memoryMode'>
): 'read-only' | 'off' {
  return config.memoryMode === 'off' || profile.memoryMode === 'off'
    ? 'off'
    : 'read-only'
}

/**
 * Moves a command to another profile. The file and project access were granted
 * for the files of the old profile and do not carry over; the prompt, model,
 * tools, HTTP settings and memory choice belong to the command and stay.
 */
export function withProfileCommandProfile(
  operationConfig: Record<string, unknown>,
  profileKey: string
): Record<string, unknown> {
  const {
    vaultId: _workspace,
    profileId: _profile,
    profileFilesAccess: _files,
    projectPermissions: _projects,
    ...rest
  } = operationConfig
  return { ...rest, ...configProfileFields(profileKey) }
}

export function profileCommandOperationConfigOf(
  config: Record<string, unknown>
): ProfileCommandOperationConfig {
  const tools: ToolRef[] = []
  for (const value of Array.isArray(config.tools) ? config.tools : []) {
    const ref = toolRefOf(value)
    if (
      !ref ||
      !canGrantProfileCommandTool({ kind: ref.sourceKind, id: ref.sourceId })
    )
      continue
    if (!tools.some((item) => isSameToolRef(item, ref))) tools.push(ref)
  }
  const readId = (value: unknown) =>
    typeof value === 'string' && !value.includes(':') ? value.trim() : ''
  const vaultId = readId(config.vaultId)
  const modelId =
    typeof config.modelId === 'string' ? config.modelId.trim() : ''
  // A malformed workspace reference must never fall back to the main workspace.
  const profileId =
    config.vaultId != null && config.vaultId !== '' && !vaultId
      ? ''
      : readId(config.profileId)
  const http =
    config.http &&
    typeof config.http === 'object' &&
    !Array.isArray(config.http)
      ? (config.http as HttpCommandSettings)
      : undefined
  const profileFilesAccess =
    typeof config.profileFilesAccess === 'string' &&
    (PROFILE_COMMAND_FILES_ACCESS_LEVELS as readonly string[]).includes(
      config.profileFilesAccess
    )
      ? (config.profileFilesAccess as ProfileCommandFilesAccess)
      : undefined
  const memoryMode =
    typeof config.memoryMode === 'string' &&
    (PROFILE_COMMAND_MEMORY_MODES as readonly string[]).includes(
      config.memoryMode
    )
      ? (config.memoryMode as ProfileCommandMemoryMode)
      : undefined
  let projectPermissions:
    Record<string, ProfileCommandProjectAccess> | undefined
  if (isRecord(config.projectPermissions)) {
    const valid: Record<string, ProfileCommandProjectAccess> = {}
    for (const [projectId, value] of Object.entries(
      config.projectPermissions
    )) {
      if (
        typeof value === 'string' &&
        (PROFILE_COMMAND_PROJECT_ACCESS_LEVELS as readonly string[]).includes(
          value
        )
      ) {
        valid[projectId] = value as ProfileCommandProjectAccess
      }
    }
    if (Object.keys(valid).length > 0) projectPermissions = valid
  }
  return {
    profileId,
    ...(vaultId ? { vaultId } : {}),
    prompt: typeof config.prompt === 'string' ? config.prompt : '',
    ...(modelId ? { modelId } : {}),
    tools,
    ...(http ? { http } : {}),
    ...(profileFilesAccess ? { profileFilesAccess } : {}),
    ...(memoryMode ? { memoryMode } : {}),
    ...(projectPermissions ? { projectPermissions } : {}),
  }
}

export const profileCommandProfileKey = (
  config: ProfileCommandOperationConfig
): string => (config.profileId ? configProfileKey(config) : '')

/** The project levels a command can use, ordered from least to most access. */
export function profileCommandProjectAccessLevels(
  permission: ProjectPermission
): readonly ProfileCommandProjectAccess[] {
  if (permission.read !== 'allow') return []
  if (permission.write !== 'allow') return ['read']
  if (permission.delete !== 'allow') return ['read', 'write']
  return PROFILE_COMMAND_PROJECT_ACCESS_LEVELS
}

export function effectiveProfileCommandProjectAccess(
  permission: ProjectPermission,
  requested: ProfileCommandProjectAccess | undefined
): ProfileCommandProjectAccess | undefined {
  const requestedIndex = requested
    ? PROFILE_COMMAND_PROJECT_ACCESS_LEVELS.indexOf(requested)
    : -1
  if (requestedIndex < 0) return undefined
  const levels = profileCommandProjectAccessLevels(permission)
  return levels[Math.min(requestedIndex, levels.length - 1)]
}

export interface ProfileCommandFileAccessPolicy {
  profileFilesAccess?: ProfileCommandFilesAccess
  projectPermissions?: Readonly<Record<string, ProfileCommandProjectAccess>>
}

/** The roots visible to the model and their non-interactive permissions. */
export function profileCommandFileRoots(
  roots: readonly AiFileRoot[],
  policy: ProfileCommandFileAccessPolicy = {}
): AiFileRoot[] {
  const filesAccess = effectiveProfileCommandFilesAccess(
    policy.profileFilesAccess
  )
  const result: AiFileRoot[] = []
  for (const root of roots) {
    if (root.path === 'attachments' || root.unavailable) continue
    if (root.path === PROFILE_FILES_ROOT) {
      if (filesAccess === 'none') continue
      result.push({
        ...root,
        read: 'allow',
        write: filesAccess === 'read' ? 'deny' : 'allow',
        delete: filesAccess === 'full' ? 'allow' : 'deny',
      })
      continue
    }
    if (!root.path.startsWith(PROJECT_ROOT_PREFIX)) continue
    const projectId = root.path.slice(PROJECT_ROOT_PREFIX.length)
    const access = effectiveProfileCommandProjectAccess(
      root,
      policy.projectPermissions?.[projectId]
    )
    if (!access) continue
    result.push({
      ...root,
      read: 'allow',
      write: access === 'read' ? 'deny' : 'allow',
      delete: access === 'full' ? 'allow' : 'deny',
    })
  }
  return result
}

export const profileCommandSensitiveAccess = (
  access: SensitiveFileAccess
): SensitiveFileAccess => (access === 'ask' ? 'deny' : access)

/** Commands keep the original reference when a profile moves or is deleted. */
export function commandsForProfile(
  commands: readonly CommandConfig[],
  profileId: string
): CommandConfig[] {
  return commands.filter(
    (command) =>
      command.operationId === PROFILE_COMMAND_OPERATION_ID &&
      profileCommandProfileKey(
        profileCommandOperationConfigOf(command.operationConfig)
      ) === profileId
  )
}

export function profileCommandScope(
  config: ProfileCommandOperationConfig,
  commandId: string,
  catalog: ToolCatalogSettings | undefined
): Extract<ToolScope, { kind: 'profileCommand' }> {
  return {
    kind: 'profileCommand',
    profileId: profileCommandProfileKey(config),
    commandId,
    tools: config.tools,
    catalog,
    profileFilesAccess: config.profileFilesAccess,
    projectPermissions: config.projectPermissions,
  }
}

/**
 * The tools of `tools` the profile runs without asking and the command does not
 * have yet: a one-time copy into the command's own whitelist, so a change of
 * the profile later never widens the command. `http_request` is left out: its
 * network rows and secrets are set for the command on their own.
 */
export function profileAllowedToolsToAdd(
  config: Pick<ProfileCommandOperationConfig, 'tools'>,
  commandId: string,
  profileTools: ProfileToolSettings | undefined,
  catalog: ToolCatalogSettings | undefined,
  tools: readonly CatalogTool[]
): ToolRef[] {
  const result: ToolRef[] = []
  for (const tool of tools) {
    if (!canGrantProfileCommandTool(tool.source)) continue
    if (tool.source.kind === 'core' && tool.source.id === CORE_SOURCE_IDS.http)
      continue
    if (tool.source.kind === 'commands' && tool.name === commandId) continue
    if (effectiveToolState(catalog, profileTools, tool) !== 'allow') continue
    if (
      whitelistHas(config.tools, tool.source, tool.name, tool.recipientRevision)
    )
      continue
    const ref: ToolRef =
      tool.source.kind === 'commands'
        ? commandToolRef(tool.name, tool.recipientRevision)
        : {
            sourceKind: tool.source.kind,
            sourceId: tool.source.id,
            toolName: tool.name,
            ...(tool.recipientRevision
              ? { recipientRevision: tool.recipientRevision }
              : {}),
          }
    if (!result.some((item) => isSameToolRef(item, ref))) result.push(ref)
  }
  return result
}
