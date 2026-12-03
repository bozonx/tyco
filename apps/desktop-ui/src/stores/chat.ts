import { DESKTOP_EVENTS, llmSecretId, type ChatAttachment } from '@tyco/shared'
import { defineStore, getActivePinia, type Pinia } from 'pinia'
import { nextTick, onScopeDispose, watch } from 'vue'

import { useToastStore } from './toast'
import { createIpcChatSessionStorageDriver } from '../lib/chat/chat-session-storage'
import { createChatStoreRuntime } from '../lib/chat/chat-store-runtime'
import { desktopClient } from '../lib/desktop/client'
import { invokeDesktop } from '../lib/desktop/invoke'
import { usePluginChatToolsStore } from './plugin-chat-tools'
import { describeError } from '../lib/errors/describe-error'
import { getDesktopWindowLabel } from '../lib/desktop/window'
import { createChatHistoryModel } from '../lib/history/chat-history'
import { translate } from '../lib/i18n'
import { normalizeLlmConfig, withPickedChatModel } from '../lib/llm/llm-config'
import { clientLogger } from '../lib/logger'
import { useSystemContextStore } from './system-context'
import { appNavigation } from '../navigation'
import { APP_ROUTES } from '../lib/navigation/routes'
import { isSecretUsable } from '../lib/net/secrets'
import { useAiProfilesStore } from './ai-profiles'
import {
  disposeProfileChatInputStore,
  useChatInputStore,
  useProfileChatInputStore,
} from './chat-input'
import { useDesktopStore } from './desktop'
import { useEditorInputStore } from './editor-input'
import { useHistoryStore } from './history'
import { useIpcStore } from './ipc'
import { useLlmStore } from './llm'
import { useMenuModalsStore } from './menu-modals'
import { useSecretsStore } from './secrets'
import { useOperationsStore } from './operations'

/**
 * One chat: "Ask AI" when `profileId` is null, a profile chat otherwise. Each
 * has its own conversation, draft and history; nothing of one reaches the
 * other. A profile chat follows its `SOUL.md` and settings only: the
 * instructions and rules of "Ask AI" do not apply to it.
 */
function createChatStoreSetup(profileId: string | null) {
  return () => {
    const { toastKey, toastText } = useToastStore()
    const ipcStore = useIpcStore()
    const desktopStore = useDesktopStore()
    const llmStore = useLlmStore()
    const secretsStore = useSecretsStore()
    const aiProfilesStore = useAiProfilesStore()
    const operationsStore = useOperationsStore()
    if (profileId) {
      const pinia = getActivePinia()
      // Keep drafts and generation intact if removing the profile fails.
      aiProfilesStore.$onAction(({ name, args, after }) => {
        if (name === 'deleteProfile' && args[0] === profileId)
          after(() => disposeProfileChatStore(profileId, pinia))
      })
    }
    const editorInputStore = useEditorInputStore()
    const chatInputStore = profileId
      ? useProfileChatInputStore(profileId)
      : useChatInputStore()
    const menuModalsStore = useMenuModalsStore()
    const profileHistory = profileId
      ? createChatHistoryModel(
          createIpcChatSessionStorageDriver(ipcStore, profileId),
          (error) =>
            clientLogger.error(
              'Could not refresh profile chat history',
              error,
              'history'
            )
        )
      : null
    const history = profileHistory ?? useHistoryStore()

    const { dispose, ...runtime } = createChatStoreRuntime({
      profileId,
      invoke: invokeDesktop,
      history,
      getFallbackProfileChatId: () => profileHistory?.chatHistory.value[0]?.id,
      llmActions: llmStore.actions,
      runModel: (prompt, modelId) =>
        llmStore.client.run('chat', prompt, { modelId }),
      editor: editorInputStore,
      input: chatInputStore,
      getProfile: (id) => aiProfilesStore.getProfile(id),
      getProject: (id) => aiProfilesStore.getProject(id),
      refreshProfile: (id) => aiProfilesStore.refreshProfile(id),
      readSoul: (id) => aiProfilesStore.readSoul(id),
      updateProfileModel: (id, modelId) =>
        aiProfilesStore.updateProfile(id, { modelId }),
      updateProfilePermissions: async (id, patch) => {
        await aiProfilesStore.updateProfile(id, patch)
      },
      updateToolCatalog: async (tools) => {
        const response = await desktopStore.updateUserConfig({ tools })
        if (!response.success)
          throw new Error(describeError(response.error, translate))
      },
      getUserConfig: () => desktopStore.userConfig,
      getWorkspaceChatHistory: aiProfilesStore.workspaceChatHistoryOf,
      operations: operationsStore,
      environment: operationsStore.environment,
      pluginTools: usePluginChatToolsStore().dependencies,
      systemContext: useSystemContextStore().context,
      getSessionState: () => desktopStore.sessionState,
      saveSessionState: desktopStore.patchSessionState,
      saveChatModelId: async (modelId) => {
        const response = await desktopStore.updateUserConfig({
          llm: withPickedChatModel(
            normalizeLlmConfig(desktopStore.userConfig.llm),
            modelId
          ),
        })
        return response.success
          ? { success: true }
          : { success: false, error: describeError(response.error, translate) }
      },
      hasSecret: (providerId) =>
        isSecretUsable(secretsStore.secrets, llmSecretId(providerId)),
      externalSelection: () => desktopStore.desktopState.selectedText,
      windowLabel: getDesktopWindowLabel,
      openMainChat: (
        attachment?: ChatAttachment,
        options?: { newChat?: boolean; chatId?: string }
      ) =>
        ipcStore.callOrNotify('open_main_chat', {
          attachment,
          profileId: profileId ?? undefined,
          newChat: options?.newChat,
          chatId: options?.chatId,
        }),
      closeModals: menuModalsStore.closeAll,
      afterRender: nextTick,
      navigateTo: async (path) => {
        if (profileId && path === APP_ROUTES.CHAT.path) {
          const isShown =
            appNavigation.isCurrent(APP_ROUTES.CHAT.path) &&
            appNavigation.currentProfileId() === profileId
          if (!isShown) await appNavigation.goToProfileChat(profileId)
          return
        }
        await appNavigation.push(path)
      },
      translate,
      toastText,
      toastKey,
      warn: (message) => clientLogger.warn(message, 'chat'),
      listenStorageChanged: (handler) =>
        desktopClient.listen(DESKTOP_EVENTS.STORAGE_CHANGED, handler),
      listenChatsChanged: (handler) =>
        desktopClient.listen(DESKTOP_EVENTS.CHATS_CHANGED, handler),
    })

    const unregisterCheckpoint = useHistoryStore().registerInputFlush(
      async () => {
        if (!(await runtime.checkpointGeneration()))
          throw new Error('Could not save the chat before quitting')
      }
    )
    onScopeDispose(() => {
      unregisterCheckpoint()
      dispose()
    })

    watch(
      () => desktopStore.desktopState.isWindowShown,
      (isShown) => {
        if (!isShown) runtime.markEditorSelectionStale()
      }
    )

    // "Ask AI" is the chat of `core.askInChat`, `core.askInCurrentChat`, `core.askInNewChat`
    if (!profileId)
      onScopeDispose(
        useOperationsStore().provideAskInChat({
          askInCurrentChat: (text) => {
            const currentProfileId = appNavigation.currentChatProfileId()
            const chat = currentProfileId
              ? useProfileChatStore(currentProfileId)
              : runtime
            return chat.attachToCurrentChat(text)
          },
          askInNewChat: (text) => runtime.attachToNewChat(text),
          askInChat: (text) => runtime.attachToCurrentChat(text),
        })
      )

    return runtime
  }
}

/** "Ask AI": the chat the editor, the tools and the quick window talk to */
export const useChatStore = defineStore('chat', createChatStoreSetup(null))

export type ChatStore = ReturnType<typeof useChatStore>

const profileChatStores = new Map<string, typeof useChatStore>()

const profileChatStoreId = (profileId: string) => `chat-profile:${profileId}`

/** The chat of a profile; it lives on while the user is elsewhere */
export function useProfileChatStore(
  profileId: string,
  pinia?: Pinia
): ChatStore {
  let definition = profileChatStores.get(profileId)
  if (!definition) {
    definition = defineStore(
      profileChatStoreId(profileId),
      createChatStoreSetup(profileId)
    ) as unknown as typeof useChatStore
    profileChatStores.set(profileId, definition)
  }
  return definition(pinia)
}

/** Stops and forgets the chat and input draft of a removed profile */
export function disposeProfileChatStore(profileId: string, pinia?: Pinia) {
  const active = pinia ?? getActivePinia()
  if (!active) return
  disposeProfileChatInputStore(profileId, active)
  const definition = profileChatStores.get(profileId)
  if (!definition) return
  const id = profileChatStoreId(profileId)
  // a store only exists once something used it
  if (!(id in active.state.value)) return
  const store = definition(active)
  store.abandonChat()
  store.$dispose()
  delete active.state.value[id]
}
