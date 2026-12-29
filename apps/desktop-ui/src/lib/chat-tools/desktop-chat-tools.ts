import {
  type AddressClass,
  type AiAttachedFile,
  type AiFileChangePreview,
  type AiFileRoot,
  type AiFileToolOutput,
  type AiFileToolRequest,
  type AiProject,
  type AiWebToolOutput,
  type AiWebToolRequest,
  type CommandConfig,
  type HttpPreparedInfo,
  type HttpCommandSettings,
  type HttpSettings,
  type HttpToolOutput,
  type HttpToolRequest,
  type ProfileChatApprovals,
  type ProfileFilesAccess,
  type ProfileMemoryChange,
  type ProfileMemoryMode,
  type ProfileMemorySearchResult,
  type ProfileMemoryTopic,
  type ProfileToolSettings,
  type ToolCallContext,
  type ToolCatalogSettings,
  type UserConfig,
  sensitiveFileRules,
} from '@tyco/shared'

import {
  deviceProfileHttpSettings,
  mergedProfileHttpApprovals,
} from '../ai-profiles/profile-chat-approvals'
import { createReplyBlocksToolProvider } from '../reply-blocks/reply-blocks-tool'
import type { OperationLookup } from '../operations/operation-types'
import type { CommandEnvironment } from '../variables/command-variables'
import type { ChatToolPermissionsState } from './chat-tool-policy'
import type {
  ChatToolAlwaysAllowTarget,
  ChatToolProvider,
} from './chat-tool-registry'
import {
  createChatToolsSession,
  type ChatToolResultRecord,
} from './chat-tools-session'
import { createCommandToolProvider } from './command-tools'
import {
  createDebugChatToolProvider,
  isDebugChatToolsEnabled,
} from './debug-chat-tools'
import { readDocumentText } from './file-document-text'
import { createFileToolProvider, type FileToolScope } from './file-tools'
import { deviceHttpAccess, mergedHttpAccess } from './http-access'
import { createHttpToolProvider } from './http-tools'
import { createMemoryToolProvider } from './memory-tools'
import {
  createPluginChatToolProvider,
  type PluginChatToolsDependencies,
} from './plugin-chat-tools'
import type { SystemContext } from '../system-context/system-context'
import { createProjectToolProvider } from './project-tools'
import { createSystemToolProvider } from './system-tools'
import { toolCallContextOf, type ToolScope } from './tool-catalog'
import { createWebToolProvider } from './web-tools'

interface FileToolArgs {
  context: ToolCallContext
  attachments: AiAttachedFile[]
}

const fileToolArgs = (scope: FileToolScope): FileToolArgs => ({
  context: scope.context,
  attachments: [...scope.attachments],
})

export interface DesktopChatToolsInvoke {
  (
    command: 'run_ai_project_create',
    args: { context: ToolCallContext; name: string; requestId: string }
  ): Promise<AiProject>
  (command: 'list_ai_file_roots', args: FileToolArgs): Promise<AiFileRoot[]>
  (
    command: 'run_ai_file_tool',
    args: FileToolArgs & { request: AiFileToolRequest }
  ): Promise<AiFileToolOutput>
  (
    command: 'preview_ai_file_change',
    args: FileToolArgs & { request: AiFileToolRequest }
  ): Promise<AiFileChangePreview>
  (
    command: 'read_ai_file_bytes',
    args: FileToolArgs & { path: string }
  ): Promise<ArrayBuffer | number[]>
  (
    command: 'read_ai_profile_memory',
    args: { profileId: string; chatId?: string | null; file: string }
  ): Promise<string>
  (
    command: 'peek_ai_profile_memory',
    args: { profileId: string; file: string }
  ): Promise<string>
  (
    command: 'search_ai_profile_memory',
    args: { profileId: string; query: string }
  ): Promise<ProfileMemorySearchResult[]>
  (
    command: 'add_ai_profile_memory_fact',
    args: {
      context: ToolCallContext
      chatId?: string | null
      file: string
      fact: string
      section?: string | null
      description?: string | null
    }
  ): Promise<ProfileMemoryChange>
  (
    command: 'replace_ai_profile_memory',
    args: {
      context: ToolCallContext
      chatId?: string | null
      file: string
      oldText: string
      newText: string
      forget?: boolean | null
    }
  ): Promise<ProfileMemoryChange>
  (
    command: 'rewrite_ai_profile_memory',
    args: {
      context: ToolCallContext
      chatId?: string | null
      file: string
      content: string
    }
  ): Promise<ProfileMemoryChange>
  (
    command: 'list_ai_profile_memory_topics',
    args: { profileId: string }
  ): Promise<ProfileMemoryTopic[]>
  (
    command: 'run_ai_web_tool',
    args: {
      context: ToolCallContext
      request: AiWebToolRequest
      runId?: string
    }
  ): Promise<AiWebToolOutput>
  (command: 'cancel_ai_web_tool', args: { runId: string }): Promise<boolean>
  (
    command: 'prepare_ai_http_request',
    args: {
      context: ToolCallContext
      request: HttpToolRequest
      assumedClass: AddressClass
    }
  ): Promise<HttpPreparedInfo>
  (
    command: 'run_ai_http_request',
    args: {
      context: ToolCallContext
      handle: string
      outputLimitCharacters: number
      runId?: string
    }
  ): Promise<HttpToolOutput>
  (command: 'cancel_ai_http_request', args: { runId: string }): Promise<boolean>
}

/** The IPC commands the chat tools call: none of them changes a setting */
export const CHAT_TOOL_COMMANDS = [
  'list_ai_file_roots',
  'run_ai_file_tool',
  'run_ai_project_create',
  'preview_ai_file_change',
  'read_ai_file_bytes',
  'run_ai_web_tool',
  'cancel_ai_web_tool',
  'prepare_ai_http_request',
  'run_ai_http_request',
  'cancel_ai_http_request',
  'read_ai_profile_memory',
  'peek_ai_profile_memory',
  'search_ai_profile_memory',
  'list_ai_profile_memory_topics',
  'add_ai_profile_memory_fact',
  'replace_ai_profile_memory',
  'rewrite_ai_profile_memory',
] as const

export interface DesktopWebToolsDependencies {
  invoke: DesktopChatToolsInvoke
  warn: (message: string) => void
}

/** The web tools as the desktop runs them, for the chats and AI commands */
export function createDesktopWebToolProvider(
  deps: DesktopWebToolsDependencies
) {
  return createWebToolProvider({
    run: (context, request, runId) =>
      deps.invoke('run_ai_web_tool', { context, request, runId }),
    cancel: (runId) => {
      deps.invoke('cancel_ai_web_tool', { runId }).catch((error: unknown) => {
        deps.warn(`Could not cancel the web tool call: ${String(error)}`)
      })
    },
  })
}

export interface DesktopHttpToolsDependencies {
  invoke: DesktopChatToolsInvoke
  warn: (message: string) => void
  getUserConfig: () => UserConfig | undefined
  /** The shared HTTP settings of a profile, from its `profile.json` */
  getProfileHttp?: (profileId: string) => HttpSettings | undefined
  /** The shared remembered chat approvals of a profile, from its `profile.json` */
  getProfileChatApprovals?: (
    profileId: string
  ) => ProfileChatApprovals | undefined
}

/** The HTTP tool as the desktop runs it, for profile chats and AI commands */
export function createDesktopHttpToolProvider(
  deps: DesktopHttpToolsDependencies
) {
  return createHttpToolProvider({
    prepare: (context, request, assumedClass) =>
      deps.invoke('prepare_ai_http_request', {
        context,
        request,
        assumedClass,
      }),
    run: (context, handle, outputLimitCharacters, runId) =>
      deps.invoke('run_ai_http_request', {
        context,
        handle,
        outputLimitCharacters,
        runId,
      }),
    cancel: (runId) => {
      deps
        .invoke('cancel_ai_http_request', { runId })
        .catch((error: unknown) => {
          deps.warn(`Could not cancel the HTTP request: ${String(error)}`)
        })
    },
    settingsOf: (context) => {
      const config = deps.getUserConfig()
      const scope = context.scope
      const secretName = (variableId: string) => {
        const variable = config?.variables.find(
          (item) => item.id === variableId
        )
        return variable?.isSecret ? variable.name : undefined
      }
      if (scope.kind === 'profile') {
        const shared = deps.getProfileHttp?.(scope.profileId)
        const allSecrets = (config?.variables ?? []).filter(
          (item) => item.isSecret
        )
        // only the picked ones: a profile gets no secret by default
        const picked = shared?.pickedSecretVariableIds ?? []
        const granted = allSecrets.filter((item) => picked.includes(item.id))
        const chatApprovals = mergedProfileHttpApprovals(
          deps.getProfileChatApprovals?.(scope.profileId),
          deviceProfileHttpSettings(config?.tools, scope.profileId)
        )
        return {
          access: mergedHttpAccess(
            shared?.access,
            deviceHttpAccess(config?.tools, 'profiles', scope.profileId)
          ),
          variables: granted.map((item) => ({ id: item.id, name: item.name })),
          ...(chatApprovals.length ? { chatApprovals } : {}),
        }
      }
      if (scope.kind === 'aiCommand' || scope.kind === 'profileCommand') {
        const command = config?.commands.find(
          (item) => item.id === scope.commandId
        )
        const shared =
          command?.operationId === 'core.aiTask' ||
          command?.operationId === 'core.profileTask'
            ? (command.operationConfig as { http?: HttpCommandSettings }).http
            : undefined
        return {
          access: mergedHttpAccess(
            shared?.access,
            deviceHttpAccess(config?.tools, 'commands', scope.commandId)
          ),
          variables: (shared?.secretVariables ?? []).flatMap((grant) => {
            const name = secretName(grant.variableId)
            return name
              ? [{ id: grant.variableId, name, origin: grant.origin }]
              : []
          }),
        }
      }
      return undefined
    },
  })
}

export interface DesktopChatToolsDependencies {
  profileId: string | null
  profileCommandScope?: Extract<ToolScope, { kind: 'profileCommand' }>
  invoke: DesktopChatToolsInvoke
  canUseTools: () => boolean
  getMemoryMode?: () => ProfileMemoryMode | undefined
  getChatId?: () => string | null | undefined
  getProjectId?: () => string | undefined
  /** Hears each change the model made to the profile's memory */
  onMemoryChange?: (profileId: string, change: ProfileMemoryChange) => void
  /** The originals attached to the conversation, for the file tools */
  getAttachedFiles?: () => readonly AiAttachedFile[]
  /** Model steps one answer may take, see `llm.maxToolSteps` */
  getMaxStepCount: () => number
  /** Whether the "Ask AI" chat has the web, used when `profileId` is null */
  isAskAiWebEnabled?: () => boolean | undefined
  /** The sources switched off everywhere */
  getProfileTools?: () => ProfileToolSettings | undefined
  getToolCatalog?: () => ToolCatalogSettings | undefined
  /** What the user wrote in the conversation, for the URLs it names */
  getHasPersonalData?: () => boolean
  getConversationText?: () => string | undefined
  /** Writes "always allow" into the chat's profile */
  alwaysAllow?: (targets: readonly ChatToolAlwaysAllowTarget[]) => Promise<void>
  /** The tool results the conversation already holds */
  getPreviousToolResults?: () => readonly ChatToolResultRecord[]
  /** The chat tools of the plugins */
  pluginTools?: PluginChatToolsDependencies
  /** Keeps the permissions "in this chat" with the chat */
  onPermissionsChange?: (state: ChatToolPermissionsState) => void
  warn: (message: string) => void
  extractDocumentText?: typeof readDocumentText
  isDebugEnabled?: () => boolean
  commandToolProvider?: ChatToolProvider
  commands?: () => readonly CommandConfig[]
  operations?: OperationLookup
  environment?: () => CommandEnvironment
  /** `commandRunTimeoutSec`, the limit shared by all command runs */
  commandRunLimitSec?: () => number | undefined
  /** For `get_system_info`; the tool is not offered without it */
  systemContext?: Pick<SystemContext, 'details'>
  /** The config, for the HTTP tool; the tool is not offered without it */
  getUserConfig?: () => UserConfig | undefined
  /** The shared HTTP settings of the chat's profile */
  getProfileHttp?: () => HttpSettings | undefined
  /** How freely the chat's profile may change its `workspace/` files */
  getProfileFilesAccess?: () => ProfileFilesAccess | undefined
  /** The shared remembered chat approvals of the chat's profile */
  getProfileChatApprovals?: () => ProfileChatApprovals | undefined
}

type DesktopChatToolProviderDependencies = Omit<
  DesktopChatToolsDependencies,
  'profileId' | 'canUseTools' | 'getMaxStepCount'
>

/** The desktop tool sources used by chats and profile commands. */
export function createDesktopChatToolProviders(
  deps: DesktopChatToolProviderDependencies
) {
  const extractText = deps.extractDocumentText ?? readDocumentText
  const checkDebug = deps.isDebugEnabled ?? isDebugChatToolsEnabled
  const debugToolProvider = createDebugChatToolProvider()
  const replyBlocksToolProvider = createReplyBlocksToolProvider()
  const fileToolProvider = createFileToolProvider({
    listRoots: (scope) =>
      deps.invoke('list_ai_file_roots', fileToolArgs(scope)),
    run: (scope, request, preview) =>
      deps.invoke('run_ai_file_tool', {
        ...fileToolArgs(scope),
        request,
        ...(preview ? { preview } : {}),
      }),
    preview: (scope, request) =>
      deps.invoke('preview_ai_file_change', {
        ...fileToolArgs(scope),
        request,
      }),
    readDocumentText: async (scope, path, mediaType) =>
      extractText(
        new Uint8Array(
          await deps.invoke('read_ai_file_bytes', {
            ...fileToolArgs(scope),
            path,
          })
        ),
        path,
        mediaType
      ),
    getConversationId: deps.getChatId,
    getProjectId: deps.getProjectId,
    getSensitiveFiles: () =>
      sensitiveFileRules(deps.getToolCatalog?.()?.sensitiveFiles),
    getProfileFilesAccess: deps.getProfileFilesAccess,
    warn: deps.warn,
  })
  const memoryContext = (profileId: string): ToolCallContext =>
    deps.profileCommandScope
      ? toolCallContextOf(deps.profileCommandScope)
      : { kind: 'profile', profileId }
  const memoryToolProvider = createMemoryToolProvider({
    readMemory: (id, file, chatId) =>
      deps.invoke('read_ai_profile_memory', { profileId: id, chatId, file }),
    peekMemory: (id, file) =>
      deps.invoke('peek_ai_profile_memory', { profileId: id, file }),
    searchMemory: (id, query) =>
      deps.invoke('search_ai_profile_memory', { profileId: id, query }),
    addFact: (id, file, fact, chatId, placement) =>
      deps.invoke('add_ai_profile_memory_fact', {
        context: memoryContext(id),
        chatId,
        file,
        fact,
        section: placement?.section ?? null,
        description: placement?.description ?? null,
      }),
    replaceMemory: (id, file, oldText, newText, chatId, forget) =>
      deps.invoke('replace_ai_profile_memory', {
        context: memoryContext(id),
        chatId,
        file,
        oldText,
        newText,
        forget: forget || null,
      }),
    rewriteMemory: (id, file, content, chatId) =>
      deps.invoke('rewrite_ai_profile_memory', {
        context: memoryContext(id),
        chatId,
        file,
        content,
      }),
    getMemoryMode: () => deps.getMemoryMode?.(),
    getChatId: deps.getChatId,
    onChange: deps.onMemoryChange,
    warn: deps.warn,
  })
  const webToolProvider = createDesktopWebToolProvider(deps)
  const getUserConfig = deps.getUserConfig
  const httpToolProvider = getUserConfig
    ? createDesktopHttpToolProvider({
        invoke: deps.invoke,
        warn: deps.warn,
        getUserConfig,
        getProfileHttp: () => deps.getProfileHttp?.(),
        getProfileChatApprovals: () => deps.getProfileChatApprovals?.(),
      })
    : undefined
  const systemToolProvider = deps.systemContext
    ? createSystemToolProvider(deps.systemContext)
    : undefined
  const commandToolProvider =
    deps.commandToolProvider ??
    (deps.commands && deps.operations
      ? createCommandToolProvider({
          commands: deps.commands,
          operations: deps.operations,
          revision: deps.operations.recipientRevision,
          environment: deps.environment,
          language: () => deps.getUserConfig?.()?.language.ui,
          warn: deps.warn,
          runLimitSec: deps.commandRunLimitSec,
          isBuiltinPlugin: deps.pluginTools?.isBuiltin,
        })
      : undefined)

  const pluginToolProvider = deps.pluginTools
    ? createPluginChatToolProvider(deps.pluginTools)
    : undefined

  const projectToolProvider = createProjectToolProvider(
    (context, name, requestId) =>
      deps.invoke('run_ai_project_create', { context, name, requestId })
  )

  return () => [
    replyBlocksToolProvider,
    fileToolProvider,
    projectToolProvider,
    memoryToolProvider,
    webToolProvider,
    ...(httpToolProvider ? [httpToolProvider] : []),
    ...(systemToolProvider ? [systemToolProvider] : []),
    ...(commandToolProvider ? [commandToolProvider] : []),
    ...(pluginToolProvider ? [pluginToolProvider] : []),
    ...(checkDebug() ? [debugToolProvider] : []),
  ]
}

/** Connects the desktop tool sources to the approvals and state of one chat. */
export function createDesktopChatTools(deps: DesktopChatToolsDependencies) {
  const session = createChatToolsSession({
    providers: createDesktopChatToolProviders(deps),
    getMaxStepCount: deps.getMaxStepCount,
    alwaysAllow: deps.alwaysAllow,
    onPermissionsChange: deps.onPermissionsChange,
    warn: deps.warn,
  })

  /** Where the chat's tools are offered: "Ask AI" or the profile */
  const toolScope = (
    profileTools: ProfileToolSettings | undefined
  ): ToolScope => {
    if (deps.profileId === null) {
      return {
        kind: 'askAi',
        isWebEnabled: deps.isAskAiWebEnabled?.() !== false,
      }
    }
    const catalog = deps.getToolCatalog?.()
    const sharedApprovals = deps.getProfileChatApprovals?.()
    const httpApprovals = mergedProfileHttpApprovals(
      sharedApprovals,
      deviceProfileHttpSettings(catalog, deps.profileId)
    )
    const leakTargets = sharedApprovals?.leakTargets ?? []
    return {
      kind: 'profile',
      profileId: deps.profileId,
      settings: profileTools,
      catalog,
      ...(httpApprovals.length || leakTargets.length
        ? {
            chatApprovals: {
              ...(httpApprovals.length ? { http: httpApprovals } : {}),
              ...(leakTargets.length ? { leakTargets } : {}),
            },
          }
        : {}),
    }
  }

  /** The tools of a turn on the model picked in the chat */
  const turnTools = async (
    modelId: string,
    outputBudgetCharacters: number | undefined,
    profileTools?: ProfileToolSettings,
    memoryMode?: ProfileMemoryMode
  ) => {
    const canUseTools = deps.canUseTools()
    const resolvedMode = memoryMode ?? deps.getMemoryMode?.()
    return {
      canUseTools,
      tools: await session.toolsFor({
        profileId: deps.profileId,
        modelId,
        canUseTools,
        scope: toolScope(profileTools),
        getCurrentScope: () =>
          toolScope(
            deps.getProfileTools ? deps.getProfileTools() : profileTools
          ),
        memoryMode: resolvedMode,
        outputBudgetCharacters,
        attachedFiles: deps.getAttachedFiles?.(),
        conversationText: deps.getConversationText?.(),
        hasPersonalData: deps.getHasPersonalData?.(),
        previousToolResults: deps.getPreviousToolResults?.(),
      }),
    }
  }

  const mayOfferTools = (request: { canUseTools: boolean }) =>
    session.mayOfferTools({ canUseTools: request.canUseTools })

  return { ...session, turnTools, mayOfferTools }
}
