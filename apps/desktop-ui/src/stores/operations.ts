import { defineStore } from 'pinia'

import {
  APP_CONFIG,
  commandAiMaxStepsOf,
  TRANSLATION_SECRET_IDS,
  type LlmTask,
} from '@tyco/shared'

import { useLlmStore } from './llm'
import { executeWebhook } from '../lib/custom-actions/webhook-executor'
import { translate } from '../lib/i18n'
import { createDesktopInsertion } from '../lib/ipc/desktop-insertion'
import { resultOrThrow } from '../lib/ipc/ipc-model'
import { usableModels } from '../lib/llm/llm-catalog'
import { normalizeLlmConfig } from '../lib/llm/llm-config'
import { describeError } from '../lib/errors/describe-error'
import { isSecretUsable } from '../lib/net/secrets'
import { createTauriFetch } from '../lib/net/tauri-fetch'
import { tauriNetIpc } from '../lib/net/tauri-net'
import { createScriptAndWebhookOperations } from '../lib/operations/script-and-webhook-operations'
import { createProfileCommandRuntime } from '../lib/profile-commands/profile-command-runtime'
import { canOperationRunQuietly } from '../lib/operations/quiet-operation'
import { runWithinCommandLimit } from '../lib/commands/command-run-limit'
import {
  createAiCommandOperation,
  type AiCommandOperationDependencies,
} from '../lib/ai-commands/ai-command-operation'
import {
  createDebugChatToolProvider,
  isDebugChatToolsEnabled,
} from '../lib/chat-tools/debug-chat-tools'
import {
  createDesktopChatToolProviders,
  createDesktopHttpToolProvider,
  createDesktopWebToolProvider,
} from '../lib/chat-tools/desktop-chat-tools'
import { invokeDesktop } from '../lib/desktop/invoke'
import { clientLogger } from '../lib/logger'
import { createSystemToolProvider } from '../lib/chat-tools/system-tools'
import { useSystemContextStore } from './system-context'
import { createPluginChatToolProvider } from '../lib/chat-tools/plugin-chat-tools'
import { usePluginChatToolsStore } from './plugin-chat-tools'
import { createCommandTransformer } from '../lib/commands/command-runner'
import { invocationUnavailableReason } from '../lib/invocation/invoke-operation'
import { createCoreOperations } from '../lib/operations/core-operations'
import { commandInputSchema } from '../lib/operations/command-parameters'
import { createOperationRegistry } from '../lib/operations/operation-registry'
import type { TranslationMeta } from '../lib/translation/translation-meta'
import { useSecretsStore } from './secrets'
import { useTextCorrectionStore } from './text-correction'
import { useTranslationStore } from './translation'
import { createScriptActionClient } from '../lib/custom-actions/script-action-client'
import { useAiProfilesStore } from './ai-profiles'
import { useDesktopStore } from './desktop'
import {
  deviceVariableValues,
  withProviderVariables,
  type CommandEnvironment,
} from '../lib/variables/command-variables'
import { useIpcStore } from './ipc'

/**
 * The tool registry of the window: the built-in tools of the app and those the
 * enabled plugins register
 */

export const useOperationsStore = defineStore('tools', () => {
  const ipcStore = useIpcStore()
  const desktopStore = useDesktopStore()
  const secretsStore = useSecretsStore()
  const llmStore = useLlmStore()
  const { transformationPrompt, stylingPrompt } = llmStore.actions
  const { translateTo } = useTranslationStore().actions
  const textCorrectionStore = useTextCorrectionStore()
  const { pasteIntoTargetAndHide } = createDesktopInsertion({
    pasteIntoTargetAndHide: (text) =>
      ipcStore.call('paste_into_target_and_hide', { text }),
    notifyDesktop: (summary, body) =>
      ipcStore.call('show_desktop_notification', { summary, body }),
    translateInsertFailed: () => translate('toast.insertFailed'),
  })

  /** The platform and the variable values of this device */
  const environment = (): CommandEnvironment => ({
    platform: desktopStore.userData?.platform ?? '',
    variables: deviceVariableValues(
      desktopStore.userConfig,
      desktopStore.userData
    ),
  })

  const getLlmUnavailableReasonKey = (task: LlmTask) =>
    normalizeLlmConfig(desktopStore.userConfig?.llm).tasks[task].modelId
      ? undefined
      : 'operations.noLlm'

  const commandModelId = (modelId?: string) => {
    const llm = withProviderVariables(
      normalizeLlmConfig(desktopStore.userConfig?.llm),
      environment().variables
    )
    const selectedId = modelId ?? llm.tasks.aiTask.modelId
    return usableModels(llm).find(({ model }) => model.id === selectedId)?.model
      .id
  }

  // the chat hands itself in: the registry does not depend on it
  let askInChatHandler: ((text: string) => Promise<void>) | null = null
  let askInCurrentChatHandler: ((text: string) => Promise<void>) | null = null
  let askInNewChatHandler: ((text: string) => Promise<void>) | null = null

  /**
   * Lets `core.askInChat` and related tools reach the chat; returns the release
   * function
   */
  const provideAskInChat = (
    handlers:
      | ((text: string) => Promise<void>)
      | {
          askInCurrentChat?: (text: string) => Promise<void>
          askInNewChat?: (text: string) => Promise<void>
          askInChat?: (text: string) => Promise<void>
        }
  ) => {
    if (typeof handlers === 'function') {
      askInChatHandler = handlers
      askInCurrentChatHandler = handlers
      askInNewChatHandler = handlers
      return () => {
        if (askInChatHandler === handlers) {
          askInChatHandler = null
          askInCurrentChatHandler = null
          askInNewChatHandler = null
        }
      }
    }
    const current = handlers.askInCurrentChat ?? handlers.askInChat ?? null
    const newChat = handlers.askInNewChat ?? handlers.askInChat ?? null
    const legacy = handlers.askInChat ?? handlers.askInCurrentChat ?? null
    askInCurrentChatHandler = current
    askInNewChatHandler = newChat
    askInChatHandler = legacy
    return () => {
      askInCurrentChatHandler = null
      askInNewChatHandler = null
      askInChatHandler = null
    }
  }

  const coreOperations = createCoreOperations({
    insertText: pasteIntoTargetAndHide,
    copyText: async (text) => {
      resultOrThrow(await ipcStore.call('copy_text', { text }), 'copy_text')
    },
    askInChat: async (text) => {
      const handler = askInChatHandler ?? askInCurrentChatHandler
      if (!handler) throw new Error('The chat is not available')
      await handler(text)
    },
    askInCurrentChat: async (text) => {
      const handler = askInCurrentChatHandler ?? askInChatHandler
      if (!handler) throw new Error('The chat is not available')
      await handler(text)
    },
    askInNewChat: async (text) => {
      const handler = askInNewChatHandler ?? askInChatHandler
      if (!handler) throw new Error('The chat is not available')
      await handler(text)
    },
    correctText: textCorrectionStore.correct,
    translateTo: async (language, text, options) => {
      const result = await translateTo(language, text, {
        ...options,
        notifyError: false,
      })
      if (!result) return { text: '' }
      const { text: translated, provider, kind, model, quality } = result
      return {
        text: translated,
        meta: { provider, kind, model, quality } satisfies TranslationMeta,
      }
    },
    transformationPrompt: (prompt, text, signal) =>
      transformationPrompt(prompt, text, { signal, notifyError: false }),
    stylingPrompt: (prompt, text, signal) =>
      stylingPrompt(prompt, text, { signal, notifyError: false }),
    getLlmUnavailableReasonKey,
    getTranslatorUnavailableReasonKey: () => {
      const provider = desktopStore.userConfig?.translation?.provider
      if (provider === 'llm') {
        return getLlmUnavailableReasonKey('translation')
      }
      if (provider === 'deepl') {
        return isSecretUsable(
          secretsStore.secrets,
          TRANSLATION_SECRET_IDS.deepl
        )
          ? undefined
          : 'operations.noApiKey'
      }
      if (provider === 'google') {
        return isSecretUsable(
          secretsStore.secrets,
          TRANSLATION_SECRET_IDS.google
        )
          ? undefined
          : 'operations.noApiKey'
      }
      return undefined
    },
    describeError: (error) => describeError(error, translate),
  })

  // the agent runs commands through the registry it is a tool of
  const transformCommand = createCommandTransformer({
    operations: { get: (id) => registry.get(id), environment },
    language: () => desktopStore.userConfig.language.ui,
  })
  // the web of an AI command's whitelist, checked by Rust against it
  const debugTools = isDebugChatToolsEnabled()
    ? [createDebugChatToolProvider()]
    : []
  const webTools = createDesktopWebToolProvider({
    invoke: invokeDesktop,
    warn: (message) => clientLogger.warn(message, 'tools'),
  })
  const httpTools = createDesktopHttpToolProvider({
    invoke: invokeDesktop,
    warn: (message) => clientLogger.warn(message, 'tools'),
    getUserConfig: () => desktopStore.userConfig,
  })
  const systemContext = useSystemContextStore().context
  const systemTools = createSystemToolProvider(systemContext)
  const pluginToolDeps = usePluginChatToolsStore().dependencies
  const pluginTools = createPluginChatToolProvider(pluginToolDeps)
  const aiCommandDeps: AiCommandOperationDependencies = {
    stream: (task, prompt, options) =>
      llmStore.client.stream(task, prompt, options),
    // the first command of the window waits for the system to be known
    instructions: async () => {
      await systemContext.load()
      return [APP_CONFIG.aiInstructions.aiTask, systemContext.text()].join(
        '\n\n'
      )
    },
    defaultMaxSteps: () => commandAiMaxStepsOf(desktopStore.userConfig),
    commands: () => desktopStore.userConfig?.commands ?? [],
    commandInputSchema: (command, source, isQuiet) => {
      const tool = registry.get(command.operationId)
      if (
        !tool ||
        (isQuiet && !canOperationRunQuietly(tool)) ||
        (source === 'chat' && tool.canRunFromChat === false) ||
        invocationUnavailableReason(
          command,
          { get: registry.get, environment },
          // the agent gives the input whole, a structured one too
          { hasExplicitInput: true }
        )
      )
        return undefined
      return commandInputSchema(tool, command.operationConfig)
    },
    runCommand: async (command, input, options) => {
      const run = await runWithinCommandLimit(
        desktopStore.userConfig?.commandRunTimeoutSec,
        options.signal,
        (signal) =>
          transformCommand(
            command,
            typeof input.text === 'string' ? input.text : '',
            { ...options, signal, input, output: 'return' }
          )
      )
      return run.isTimedOut
        ? {
            ok: false,
            code: 'TimedOut',
            message: `The command did not finish within ${run.seconds} s and was stopped`,
          }
        : run.value
    },
    getUnavailableReasonKey: (modelId) =>
      commandModelId(modelId)
        ? undefined
        : modelId
          ? 'commands.modelUnavailable'
          : 'operations.noLlm',
    commandModelId,
    describeError: (error) => describeError(error, translate),
    variables: () => environment().variables,
    toolProviders: () => [
      webTools,
      httpTools,
      systemTools,
      pluginTools,
      ...debugTools,
    ],
    toolCatalog: () => desktopStore.userConfig?.tools,
  }
  const profileCommand = createProfileCommandRuntime({
    isProfileMissing: (id) => {
      const profiles = useAiProfilesStore()
      return (
        profiles.isLoaded &&
        !profiles.workspaceError &&
        !profiles.getProfile(id)
      )
    },
    loadProfile: (id) => invokeDesktop('get_ai_profile', { id }),
    readSoul: async (id) =>
      (await invokeDesktop('read_ai_profile_soul', { id })).content,
    readCoreMemory: (profileId) =>
      invokeDesktop('read_ai_profile_memory', {
        profileId,
        chatId: null,
        file: 'core.md',
      }),
    listMemoryTopics: (profileId) =>
      invokeDesktop('list_ai_profile_memory_topics', { profileId }),
    warn: (message) => clientLogger.warn(message, 'profile'),
    commands: aiCommandDeps.commands,
    catalog: () => desktopStore.userConfig?.tools,
    isWorkspaceAttached: (workspaceId) =>
      desktopStore.userConfig?.aiVaults.attached.some(
        (workspace) => workspace.vaultId === workspaceId
      ) ?? false,
    modelId: (config) => commandModelId(config.modelId),
    providers: (scope) =>
      createDesktopChatToolProviders({
        profileCommandScope: scope,
        invoke: invokeDesktop,
        getChatId: () => null,
        getToolCatalog: () => desktopStore.userConfig?.tools,
        getUserConfig: () => desktopStore.userConfig,
        pluginTools: pluginToolDeps,
        systemContext,
        warn: (message) => clientLogger.warn(message, 'tools'),
      })(),
  })

  const registry = createOperationRegistry([
    ...createScriptAndWebhookOperations({
      ...createScriptActionClient(ipcStore.call),
      secretIds: async () =>
        new Set(Object.keys(await useSecretsStore().client.status())),
      variables: () => environment().variables,
      executeWebhook: (target, text, signal, selectionText) =>
        executeWebhook(
          target,
          text,
          createTauriFetch(tauriNetIpc, 'webhook'),
          async (name, details) => {
            await ipcStore.call('log_webhook_call', { name, details })
          },
          signal,
          environment().variables,
          selectionText
        ),
    }),
    ...coreOperations,
    createAiCommandOperation(aiCommandDeps),
    createAiCommandOperation(aiCommandDeps, profileCommand.operation),
  ])
  return { ...registry, environment, provideAskInChat }
})
