import type {
  AiFileRoot,
  AiProfile,
  CommandConfig,
  ToolCatalogSettings,
  CoreOperationId,
  SensitiveFileAccess,
  ProfileCommandOperationConfig,
  ToolRef,
} from '@tyco/shared'

import { configProfileKey } from '../ai-profiles/profile-ref'
import { PROFILE_FILES_ROOT } from '../chat-tools/file-location'
import { toolRefOf } from '../ai-commands/ai-command-config'
import {
  canGrantProfileCommandTool,
  isSameToolRef,
  type ToolScope,
} from '../chat-tools/tool-catalog'

export const PROFILE_COMMAND_OPERATION_ID =
  'core.profileTask' satisfies CoreOperationId

export function profileCommandOperationConfigOf(
  config: Record<string, unknown>
): ProfileCommandOperationConfig {
  const extraTools: ToolRef[] = []
  for (const value of Array.isArray(config.extraTools)
    ? config.extraTools
    : []) {
    const ref = toolRefOf(value)
    if (
      !ref ||
      !canGrantProfileCommandTool({ kind: ref.sourceKind, id: ref.sourceId })
    )
      continue
    if (!extraTools.some((item) => isSameToolRef(item, ref)))
      extraTools.push(ref)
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
  return {
    profileId,
    ...(vaultId ? { vaultId } : {}),
    prompt: typeof config.prompt === 'string' ? config.prompt : '',
    ...(modelId ? { modelId } : {}),
    extraTools,
  }
}

export const profileCommandProfileKey = (
  config: ProfileCommandOperationConfig
): string => (config.profileId ? configProfileKey(config) : '')

/** The roots visible to the model and their non-interactive permissions. */
export function profileCommandFileRoots(
  roots: readonly AiFileRoot[]
): AiFileRoot[] {
  return roots
    .filter(
      (root) =>
        root.path !== 'attachments' &&
        root.read === 'allow' &&
        !root.unavailable
    )
    .map((root) => ({
      ...root,
      write: root.write === 'allow' ? 'allow' : 'deny',
      delete:
        root.write === 'allow' &&
        root.delete === 'allow' &&
        root.path !== PROFILE_FILES_ROOT
          ? 'allow'
          : 'deny',
    }))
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
  profile: AiProfile,
  catalog: ToolCatalogSettings | undefined
): Extract<ToolScope, { kind: 'profileCommand' }> {
  return {
    kind: 'profileCommand',
    profileId: profileCommandProfileKey(config),
    commandId,
    settings: profile.tools,
    catalog,
    extraTools: config.extraTools,
  }
}
