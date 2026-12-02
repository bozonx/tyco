import type {
  AiFileRoot,
  CommandConfig,
  CoreOperationId,
  HttpCommandSettings,
  ProfileCommandFilesAccess,
  ProfileCommandOperationConfig,
  ProfileCommandProjectAccess,
  SensitiveFileAccess,
  ToolCatalogSettings,
  ToolRef,
} from '@tyco/shared'
import { isRecord } from '@tyco/shared/value-guards'

import { configProfileKey } from '../ai-profiles/profile-ref'
import { toolRefOf } from '../ai-commands/ai-command-config'
import {
  PROFILE_FILES_ROOT,
  PROJECT_ROOT_PREFIX,
} from '../chat-tools/file-location'
import {
  canGrantProfileCommandTool,
  isSameToolRef,
  type ToolScope,
} from '../chat-tools/tool-catalog'

export const PROFILE_COMMAND_OPERATION_ID =
  'core.profileTask' satisfies CoreOperationId

export const PROFILE_COMMAND_FILES_ACCESS_LEVELS: readonly ProfileCommandFilesAccess[] =
  ['none', 'read', 'readAndCreate', 'write', 'full']

export const PROFILE_COMMAND_PROJECT_ACCESS_LEVELS: readonly ProfileCommandProjectAccess[] =
  ['read', 'write', 'full']

export function effectiveProfileCommandFilesAccess(
  access: ProfileCommandFilesAccess | undefined
): ProfileCommandFilesAccess {
  return access ?? 'readAndCreate'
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
    ...(projectPermissions ? { projectPermissions } : {}),
  }
}

export const profileCommandProfileKey = (
  config: ProfileCommandOperationConfig
): string => (config.profileId ? configProfileKey(config) : '')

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
    const access = policy.projectPermissions?.[projectId]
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
