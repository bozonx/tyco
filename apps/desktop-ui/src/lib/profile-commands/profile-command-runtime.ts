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
import {
  catalogToolOf,
  type ChatToolContext,
  type ChatToolProvider,
} from '../chat-tools/chat-tool-registry'
import {
  COMMANDS_SOURCE,
  toolCallContextOf,
  type CatalogTool,
  type ToolScope,
} from '../chat-tools/tool-catalog'
import {
  PROFILE_COMMAND_OPERATION_ID,
  profileCommandCapabilities,
  profileCommandOperationConfigOf,
  profileCommandProfileKey,
} from './profile-command-config'

interface ProfileCommandRuntimeDependencies extends ProfileInstructionsContext {
  loadProfile: (id: string) => Promise<AiProfile>
  commands: () => readonly CommandConfig[]
  catalog: () => ToolCatalogSettings | undefined
  isWorkspaceAttached: (workspaceId: string) => boolean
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
    const scope: Extract<ToolScope, { kind: 'profileCommand' }> = {
      kind: 'profileCommand',
      profileId,
      commandId,
      settings: profile.tools,
      catalog: deps.catalog(),
      extraTools: config.extraTools,
    }
    return {
      scope,
      profile,
      memoryMode:
        profile.memoryMode === 'off'
          ? ('off' as const)
          : ('read-only' as const),
      modelId: deps.modelId(config),
      providers: deps.providers(scope, profile),
    }
  }

  const operation: ProfileCommandOperationDependencies = {
    getUnavailableReasonKey: (config) => {
      if (!profileCommandProfileKey(config))
        return 'operations.profileTaskUnavailable'
      if (config.vaultId && !deps.isWorkspaceAttached(config.vaultId))
        return 'desktopErrors.workspaceUnavailable'
      return deps.modelId(config) ? undefined : 'operations.noLlm'
    },
    async prepare(config, call) {
      const commandId = call.command?.id ?? ''
      const loaded = await load(config, commandId)
      if (!loaded) return undefined
      const { scope, profile, modelId, memoryMode, providers } = loaded
      const instructions = await resolveProfileInstructions(scope.profileId, {
        ...deps,
        refreshProfile: async () => profile,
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
            catalog: deps.catalog(),
            isAvailable:
              saved !== undefined &&
              profileCommandProfileKey(saved) === scope.profileId,
            extraTools: saved?.extraTools ?? [],
          }
        },
      }
    },
  }

  const toolsOf = async (
    command: CommandConfig
  ): Promise<CatalogTool[] | undefined> => {
    const loaded = await load(
      profileCommandOperationConfigOf(command.operationConfig),
      command.id
    )
    if (!loaded) return undefined
    const { scope, memoryMode, modelId, providers } = loaded
    const context: ChatToolContext = {
      profileId: scope.profileId,
      modelId: modelId ?? '',
      scope,
      callContext: toolCallContextOf(scope),
      memoryMode,
    }
    const definitions = (
      await Promise.all(providers.map((provider) => provider.tools(context)))
    ).flat()
    const tools: CatalogTool[] = definitions.map(catalogToolOf)
    for (const item of deps.commands()) {
      if (item.id !== command.id && item.isEnabled)
        tools.push({ source: COMMANDS_SOURCE, name: item.id, risk: 'external' })
    }
    return profileCommandCapabilities(scope, tools)
  }

  return { operation, toolsOf }
}
