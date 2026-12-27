import {
  APP_CONFIG,
  llmSecretId,
  maxToolStepsOf,
  type AiProfile,
  type ProfileMemoryTopic,
  type UserConfig,
  type WorkspaceChatHistory,
} from '@tyco/shared'
import { computed } from 'vue'

import { createDesktopMemoryAutoCompaction } from '../ai-profiles/memory-auto-compaction'
import {
  alwaysAllowedDeviceToolsPatchOf,
  alwaysAllowedProfilePatchOf,
} from '../ai-profiles/profile-always-allow'
import { createDesktopChatTools } from '../chat-tools/desktop-chat-tools'
import type { PluginChatToolsDependencies } from '../chat-tools/plugin-chat-tools'
import type { ChatToolApprovalRequest } from '../chat-tools/chat-tool-loop'
import { isQuickRequestSavingEnabled } from '../chat/chat-history-settings'
import { chatModelOptions, pickChatModel } from '../chat/chat-llm-selection'
import { resolveProfileInstructions } from '../chat/chat-profile-runtime'
import { profileTurnOptions } from '../chat/chat-profile-turn'
import type { invokeDesktop } from '../desktop/invoke'
import { describeError } from '../errors/describe-error'
import { resultOrThrow, type DesktopCall } from '../ipc/ipc-model'
import type { createLlmActions } from '../llm/llm-actions'
import { LlmError } from '../llm/llm-client'
import { normalizeLlmConfig } from '../llm/llm-config'
import { formatLlmError } from '../llm/llm-errors'
import type { LlmPrompt } from '../llm/llm-prompt'
import { isSecretUsable, type SecretsStatus } from '../net/secrets'
import type { OperationLookup } from '../operations/operation-types'
import type { SystemContext } from '../system-context/system-context'
import type { CommandEnvironment } from '../variables/command-variables'
import {
  createQuickAiRequestModel,
  type QuickAiRequestContext,
  type QuickAiRequestChatLink,
} from './quick-ai-request-model'
import { createQuickAiRequestSession } from './quick-ai-request-session'

export interface QuickAiRequestRuntimeDependencies {
  context: QuickAiRequestContext
  initialInputMode: 'text' | 'voice'
  initialProfileId: string | null

  invoke: typeof invokeDesktop
  /** Desktop calls that act for the activation, see `createIpcModel` */
  call: DesktopCall
  callOrNotify: DesktopCall
  llmActions: Pick<
    ReturnType<typeof createLlmActions>,
    'sendChatMessage' | 'generateChatTitle'
  >
  loadImage: (id: string) => Promise<Uint8Array<ArrayBuffer>>
  /**
   * Runs a prompt of the app itself, such as a memory compaction, on the model
   * `modelId`; without it the memory of a profile is not compacted
   */
  runModel?: (prompt: LlmPrompt, modelId?: string) => Promise<string>

  getUserConfig: () => UserConfig
  /** The chat history settings of the workspace of a profile */
  getWorkspaceChatHistory?: (
    profileId: string
  ) => WorkspaceChatHistory | undefined
  updateUserConfig: (
    patch: Partial<UserConfig>
  ) => Promise<{ success: boolean; error?: unknown }>
  getSecrets: () => SecretsStatus

  getProfile: (id: string) => AiProfile | undefined
  updateProfile: (id: string, patch: Partial<AiProfile>) => Promise<unknown>
  refreshProfile: (id: string) => Promise<AiProfile | undefined>
  readSoul: (id: string) => Promise<string>
  readMemory: (id: string, file: string) => Promise<string>
  listMemoryTopics: (id: string) => Promise<ProfileMemoryTopic[]>

  operations?: OperationLookup
  /** The chat tools of the plugins */
  pluginTools?: PluginChatToolsDependencies
  /** For `get_system_info` in profile quick requests */
  systemContext?: Pick<SystemContext, 'details'>
  environment?: () => CommandEnvironment

  /** Keeps an answer the user took in the editor history */
  saveOutput: (text: string, chat?: QuickAiRequestChatLink) => void
  toEditor: (text: string, sourceText?: string) => void
  closeOverlay: () => void

  translate: (key: string, params?: Record<string, string | number>) => string
  toastError: (message: string) => void
  warn: (message: string, scope: string) => void
  createId: () => string
}

/**
 * Composes one quick request: its session of tools, its model and the desktop
 * calls behind them. The turns are asked the way the main chat asks them, see
 * `profileTurnOptions` and `dev_docs/chat-files.md`
 */
export function createQuickAiRequestRuntime(
  deps: QuickAiRequestRuntimeDependencies
) {
  const { translate: t } = deps
  const profileOf = (id: string | null) =>
    id ? deps.getProfile(id) : undefined

  // memory that grew near its limit is compacted once the answer is done, on
  // the model of the last turn
  let lastModelId: string | undefined
  const runModel = deps.runModel
  const memoryCompaction = runModel
    ? createDesktopMemoryAutoCompaction({
        invoke: deps.invoke,
        runModel: (prompt) => runModel(prompt, lastModelId),
        warn: (message) => deps.warn(message, 'profile'),
      })
    : undefined

  /**
   * The conversation: its chat id, kept when it moves to the full chat, and its
   * tools, so that a call allowed "for this session" stays allowed for the
   * follow-up questions
   */
  const soulByProfile = new Map<string, string>()
  const session = createQuickAiRequestSession({
    createId: deps.createId,
    createTools: ({
      chatId,
      profileId,
      profile,
    }: {
      chatId: string
      profileId: string | null
      profile?: AiProfile
    }) =>
      createDesktopChatTools({
        profileId,
        invoke: deps.invoke,
        canUseTools: () => model.selectedModel.value?.canUseTools ?? false,
        getMemoryMode: () => profileOf(profileId)?.memoryMode,
        getChatId: () => chatId,
        onMemoryChange: memoryCompaction?.noteChange,
        getAttachedFiles: () => model.attachedFiles(),
        isAskAiWebEnabled: () =>
          Boolean(
            deps.getUserConfig().isInDevelopment &&
            deps.getUserConfig().llm.tasks.chat.isWebSearchEnabled !== false
          ),
        getProfileTools: () => profileOf(profileId)?.tools,
        getProfileHttp: () => profileOf(profileId)?.http,
        getProfileFilesAccess: () => profileOf(profileId)?.profileFilesAccess,
        getProfileChatApprovals: () => profileOf(profileId)?.chatApprovals,
        getUserConfig: deps.getUserConfig,
        getToolCatalog: () => deps.getUserConfig()?.tools,
        pluginTools: deps.pluginTools,
        systemContext: deps.systemContext,
        getHasPersonalData: () =>
          Boolean(model.sourceText.value || model.sourceImages.value.length),
        getConversationText: () =>
          [
            profileId ? soulByProfile.get(profileId) : undefined,
            model.conversationText(),
          ]
            .filter(Boolean)
            .join('\n'),
        getMaxStepCount: () => maxToolStepsOf(deps.getUserConfig()?.llm),
        warn: (message) => deps.warn(message, 'tools'),
        commands: () =>
          deps.getUserConfig().isInDevelopment
            ? (deps.getUserConfig().commands ?? [])
            : [],
        operations: deps.operations,
        environment: deps.environment,
        commandRunLimitSec: () => deps.getUserConfig()?.commandRunTimeoutSec,
        onPermissionsChange: (toolPermissions) =>
          model.setToolPermissions(toolPermissions),
        ...(profileId
          ? {
              alwaysAllow: async (targets) => {
                const current = deps.getProfile(profileId) ?? profile
                const patch =
                  current && alwaysAllowedProfilePatchOf(current, targets)
                if (patch) await deps.updateProfile(profileId, patch)
                const toolsPatch = alwaysAllowedDeviceToolsPatchOf(
                  deps.getUserConfig()?.tools,
                  profileId,
                  targets
                )
                if (toolsPatch) {
                  const response = await deps.updateUserConfig({
                    tools: toolsPatch,
                  })
                  if (!response.success)
                    throw new Error(describeError(response.error, t))
                }
              },
            }
          : {}),
      }),
  })
  const toolsOf = (profileId: string | null) =>
    session.toolsFor(profileId, profileOf(profileId))

  const rememberModelId = async (profileId: string | null, modelId: string) => {
    if (profileId) {
      try {
        await deps.updateProfile(profileId, { quickRequestModelId: modelId })
      } catch (error) {
        deps.toastError(describeError(error, t))
      }
      return
    }
    const response = await deps.updateUserConfig({
      llm: {
        ...normalizeLlmConfig(deps.getUserConfig()?.llm),
        quickRequestModelId: modelId,
      },
    })
    if (!response.success) deps.toastError(describeError(response.error, t))
  }

  const modelOptions = computed(() =>
    chatModelOptions(normalizeLlmConfig(deps.getUserConfig()?.llm), (id) =>
      isSecretUsable(deps.getSecrets(), llmSecretId(id))
    )
  )
  const model = createQuickAiRequestModel({
    context: deps.context,
    initialInputMode: deps.initialInputMode,
    initialProfileId: deps.initialProfileId,
    getModelOptions: () => modelOptions.value,
    getRememberedModelId: (profileId) => {
      const llm = deps.getUserConfig().llm
      const options = modelOptions.value
      const picks = [
        profileOf(profileId)?.quickRequestModelId,
        llm.quickRequestModelId,
      ]
      return (
        picks.find((id) => options.some((option) => option.id === id)) ??
        pickChatModel(options, llm.tasks.chat.modelId)?.id
      )
    },
    rememberModelId,
    getRules: (profileId) =>
      profileId ? undefined : deps.getUserConfig()?.llm?.tasks.chat.rule,
    resolveInstructions: async (profileId) =>
      [
        APP_CONFIG.aiInstructions.quickRequest,
        profileId
          ? await resolveProfileInstructions(profileId, {
              refreshProfile: deps.refreshProfile,
              readSoul: async (id) => {
                const text = await deps.readSoul(id)
                soulByProfile.set(id, text)
                return text
              },
              readCoreMemory: (id) => deps.readMemory(id, 'core.md'),
              listMemoryTopics: async (id) => {
                const topics = await deps.listMemoryTopics(id)
                if (profileOf(id)?.memoryMode === 'auto')
                  memoryCompaction?.noteTopics(id, topics)
                return topics
              },
              warn: (message) => deps.warn(message, 'profile'),
            })
          : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    mayOfferTools: (profileId) =>
      toolsOf(profileId).mayOfferTools({
        canUseTools: model.selectedModel.value?.canUseTools ?? false,
      }),
    sendTurn: async (
      message,
      prevMessages,
      { profileId, instructions, toolOutputBudgetCharacters, ...options }
    ) => {
      const turn = await profileTurnOptions(
        toolsOf(profileId),
        options.modelId,
        toolOutputBudgetCharacters,
        profileOf(profileId)
      )
      lastModelId = options.modelId
      try {
        return await deps.llmActions.sendChatMessage(
          message,
          prevMessages,
          instructions,
          {
            ...options,
            ...turn,
            rules: profileId
              ? undefined
              : deps.getUserConfig()?.llm?.tasks.chat.rule,
            loadImage: deps.loadImage,
          }
        )
      } finally {
        void memoryCompaction?.flush()
      }
    },
    answerToolApproval: (approvalId, decision) =>
      session.currentTools()?.answerApproval(approvalId, decision),
    cancelToolApprovals: () => session.currentTools()?.dispose(),
    insertText: async (text, chat) => {
      resultOrThrow(
        await deps.callOrNotify('paste_into_target_and_hide', { text }),
        'paste_into_target_and_hide'
      )
      deps.saveOutput(text, chat)
    },
    toEditor: async (text, sourceText, chat) => {
      deps.toEditor(text, sourceText)
      deps.saveOutput(text, chat)
    },
    openMainChat: async (params) => {
      resultOrThrow(
        await deps.callOrNotify('open_main_chat', params),
        'open_main_chat'
      )
    },
    transferChat: async ({ chat, question, profileId }) => {
      resultOrThrow(
        await deps.call('open_transferred_chat', {
          transfer: {
            chat,
            question: question ?? null,
            profileId: profileId ?? null,
          },
        }),
        'open_transferred_chat'
      )
    },
    saveChat: async (chat, profileId) => {
      resultOrThrow(
        await deps.call('save_chat', { profileId, chat }),
        'save_chat'
      )
    },
    renameChat: async (id, title, profileId) => {
      resultOrThrow(
        await deps.call('rename_chat', { id, title, profileId }),
        'rename_chat'
      )
    },
    generateChatTitle: deps.llmActions.generateChatTitle,
    isQuickRequestSavingEnabled: (profileId) =>
      isQuickRequestSavingEnabled(
        deps.getUserConfig(),
        profileId,
        profileId ? deps.getWorkspaceChatHistory?.(profileId) : undefined
      ),
    createId: deps.createId,
    chatId: session.chatId,
    closeOverlay: deps.closeOverlay,
    noModelError: () => t('quickAiRequest.noModel'),
    toolsRequiredError: () => t('llmErrors.toolsRequired'),
    imageModelError: () => t('chat.imageModelRequired'),
    messageTooLongError: () => t('llmErrors.contextLength'),
    emptyResponseError: () => t('selection.emptyResult'),
    imageTitle: () => t('chat.imageTitle'),
    imageOmittedText: () => t('chat.imageOmitted'),
    formatError: (error) =>
      error instanceof LlmError
        ? formatLlmError(error, t)
        : describeError(error, t),
  })

  /** The tool calls that wait for the user now, by their approval id */
  const pendingApprovals = computed(
    () =>
      new Map<string, ChatToolApprovalRequest>(
        (session.currentTools()?.pendingApprovals.value ?? []).map(
          (request) => [request.approvalId, request]
        )
      )
  )

  return {
    model,
    pendingApprovals,
    /** Ends the request: its answer stops, the calls waiting are cancelled */
    dispose: () => {
      if (model.isGenerating.value) model.stopGeneration()
      // a compaction under way finishes: the request ends as soon as its
      // answer is taken, and the quick window stays loaded
      session.dispose()
    },
  }
}

export type QuickAiRequestRuntime = ReturnType<
  typeof createQuickAiRequestRuntime
>
