import type {
  AiProfile,
  CommandConfig,
  ProfileCommandOperationConfig,
  ToolCatalogSettings,
} from '@tyco/shared'

import type { ProfileCommandOperationDependencies } from '../ai-commands/ai-command-operation'
import {
  resolveProfileInstructions,
  type ProfileInstructionsContext,
} from '../chat/chat-profile-runtime'
import type { ChatToolProvider } from '../chat-tools/chat-tool-registry'
import type { ToolScope } from '../chat-tools/tool-catalog'
import {
  PROFILE_COMMAND_OPERATION_ID,
  profileCommandMemoryMode,
  profileCommandOperationConfigOf,
  profileCommandProfileKey,
  profileCommandScope,
} from './profile-command-config'

interface ProfileCommandRuntimeDependencies extends ProfileInstructionsContext {
  loadProfile: (id: string) => Promise<AiProfile>
  commands: () => readonly CommandConfig[]
  catalog: () => ToolCatalogSettings | undefined
  liveCatalog?: () => ToolCatalogSettings | undefined
  isWorkspaceAttached: (workspaceId: string) => boolean
  isProfileMissing?: (profileId: string) => boolean
  modelId: (config: ProfileCommandOperationConfig) => string | undefined
  providers: (
    scope: Extract<ToolScope, { kind: 'profileCommand' }>,
    profile: AiProfile
  ) => readonly ChatToolProvider[]
}

export function createProfileCommandRuntime(
  deps: ProfileCommandRuntimeDependencies
) {
  const load = async (
    config: ProfileCommandOperationConfig,
    commandId: string
  ) => {
    const profileId = profileCommandProfileKey(config)
    if (!profileId || !commandId) return undefined
    const profile = await deps.loadProfile(profileId).catch(() => undefined)
    if (!profile) return undefined
    const modelId = deps.modelId(config)
    if (!modelId) return undefined
    const scope = profileCommandScope(config, commandId, deps.catalog())
    return {
      scope,
      profile,
      memoryMode: profileCommandMemoryMode(config, profile),
      modelId,
      providers: deps.providers(scope, profile),
    }
  }

  const operation: ProfileCommandOperationDependencies = {
    getUnavailableReasonKey: (config) => {
      if (!profileCommandProfileKey(config))
        return 'operations.profileTaskNoProfile'
      if (config.vaultId && !deps.isWorkspaceAttached(config.vaultId))
        return 'desktopErrors.workspaceUnavailable'
      if (deps.isProfileMissing?.(profileCommandProfileKey(config)))
        return 'operations.profileTaskUnavailable'
      if (deps.modelId(config)) return undefined
      return config.modelId ? 'commands.modelUnavailable' : 'operations.noLlm'
    },
    async prepare(config, call) {
      const commandId = call.command?.id ?? ''
      const loaded = await load(config, commandId)
      if (!loaded) return undefined
      const { scope, profile, modelId, memoryMode, providers } = loaded
      // the memory block follows the command's choice, not only the profile's
      const instructions = await resolveProfileInstructions(scope.profileId, {
        ...deps,
        refreshProfile: async () =>
          memoryMode === 'off' ? { ...profile, memoryMode: 'off' } : profile,
      })
      return {
        profile: { scope, instructions, memoryMode, modelId },
        providers,
        getCurrentScope: () => {
          const current = deps.commands().find((item) => item.id === commandId)
          const saved =
            current?.isEnabled &&
            current.operationId === PROFILE_COMMAND_OPERATION_ID
              ? profileCommandOperationConfigOf(current.operationConfig)
              : undefined
          return {
            ...scope,
            catalog: (deps.liveCatalog ?? deps.catalog)(),
            isAvailable:
              saved !== undefined &&
              profileCommandProfileKey(saved) === scope.profileId,
            tools: saved?.tools ?? [],
            profileFilesAccess: saved?.profileFilesAccess,
            projectPermissions: saved?.projectPermissions,
          }
        },
      }
    },
  }

  return { operation }
}
