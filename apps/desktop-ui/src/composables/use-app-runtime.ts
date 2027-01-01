import { isDialogAvailable } from '../lib/app/development-features'
import { nextTick, onMounted, onUnmounted, onScopeDispose, watch } from 'vue'
import { useRoute } from 'vue-router'

import { useDismissibleLayer } from './use-dismissible-layer'
import { useEditorNavigation } from '../composables/use-editor-navigation'
import { useI18n } from '../composables/use-i18n'
import useToast from '../composables/use-toast'
import { createActivationMetricsClient } from '../lib/activation-metrics/activation-metrics'
import { createAppStateSync } from '../lib/app/app-state-sync'
import { createAppBootstrap } from '../lib/app/app-bootstrap'
import { createAppWindowController } from '../lib/app/app-window-controller'
import { createMainWindowReset } from '../lib/app/main-window-reset'
import { createStartPage, mainPageOfRoute } from '../lib/app/start-page'
import { desktopClient } from '../lib/desktop/client'
import { isQuickWindow as isInQuickWindow } from '../lib/desktop/window'
import { syncI18nLocale } from '../lib/i18n'
import { syncDocumentLanguageAttributes } from '../lib/locale/language'
import { clientLogger } from '../lib/logger'
import { appNavigation } from '../navigation'
import { APP_ROUTES, isQuickWindowMode } from '../lib/navigation/routes'
import { createSettingsShutdown } from '../lib/settings/settings-shutdown'
import { browserStorage } from '../lib/ui/browser-storage'
import { useAiProfilesStore } from '../stores/ai-profiles'
import { useBillingAuthStore } from '../stores/billing-auth'
import { useChatStore, useProfileChatStore } from '../stores/chat'
import { useCloseWindowStore } from '../stores/close-window'
import {
  useChatInputStore,
  useProfileChatInputStore,
} from '../stores/chat-input'
import { useEditorInputStore } from '../stores/editor-input'
import { useQuietRunStore } from '../stores/quiet-run'
import { useCommandRunStore } from '../stores/command-run'
import { useVisibleWorkStore } from '../stores/visible-work'
import { useDesktopStore } from '../stores/desktop'
import { useIpcStore } from '../stores/ipc'
import { useHistoryStore } from '../stores/history'
import { useLlmStore } from '../stores/llm'
import { useMenuModalsStore } from '../stores/menu-modals'
import { useNavPanelStore } from '../stores/nav-panel'
import { usePluginRuntimeStore } from '../stores/plugin-runtime'
import { useQuickInputStore } from '../stores/quick-input'
import { useQuickDismissStore } from '../stores/quick-dismiss'
import { useSecretsStore } from '../stores/secrets'
import { useSelectionReplaceStore } from '../stores/selection-replace'
import { useSettingsSessionStore } from '../stores/settings-session'
import { useThemeStore } from '../stores/theme'
import { useOperationCatalogStore } from '../stores/operation-catalog'
import { DESKTOP_EVENTS, DESKTOP_WINDOW_LABELS } from '@tyco/shared'

/** Wires application services to the lifetime of the root component. */
export function useAppRuntime() {
  useThemeStore()
  const ipcStore = useIpcStore()
  const desktopStore = useDesktopStore()
  const isQuickWindow = isInQuickWindow()
  const pluginRuntime = usePluginRuntimeStore()
  const { locale, t } = useI18n()
  const menuModalsStore = useMenuModalsStore()
  const navPanelStore = useNavPanelStore()
  // Ctrl+W closes the window and Ctrl+Q exits the app at any step. Registered
  // before any layer, in the capture phase, so no surface handles it on its own.
  const closeWindowStore = useCloseWindowStore()
  const onCloseAllKey = (event: KeyboardEvent) => {
    closeWindowStore.handleKeydown(event)
  }
  window.addEventListener('keydown', onCloseAllKey, true)
  onScopeDispose(() =>
    window.removeEventListener('keydown', onCloseAllKey, true)
  )
  useDismissibleLayer({
    isOpen: () => !isQuickWindow,
    elements: () => [],
    canDismissOutside: false,
    keyboardPhase: 'bubble',
    dismiss: () => {},
    keydown: (event) => {
      if (event.key === 'Escape') navPanelStore.handleKeyDown(event)
    },
  })
  const chatStore = useChatStore()
  const chatInputStore = useChatInputStore()
  const editorInputStore = useEditorInputStore()
  const quickInputStore = useQuickInputStore()
  const editorNavigation = useEditorNavigation()
  const route = useRoute()
  const { toastKey } = useToast()
  const historyStore = useHistoryStore()
  /**
   * The last exit failed only because the inputs or the running dialog were not
   * saved: the settings are not the place to look then
   */
  let isInputShutdownFailure = false
  const settingsShutdown = createSettingsShutdown({
    flush: async () => {
      // every draft: the config and those kept apart, e.g. of an AI profile;
      // the inputs and the running dialog
      const [areSettingsSaved, areInputsSaved] = await Promise.all([
        useSettingsSessionStore().flushAll(),
        historyStore.flushInputs(),
      ])
      isInputShutdownFailure = areSettingsSaved && !areInputsSaved
      return areSettingsSaved && areInputsSaved
    },
    acknowledge: async (requestId, saved) => {
      const result = await desktopClient.invoke(
        'acknowledge_settings_shutdown',
        { requestId, saved }
      )
      if (!result.success) throw new Error(result.error)
    },
    notifyError: () => {
      // the main window shows the settings that block the exit; the quick
      // window has none to show
      if (isQuickWindow) return
      if (isInputShutdownFailure) {
        isInputShutdownFailure = false
        toastKey('history.shutdownCancelled', 'error')
        return
      }
      toastKey('settings.shutdownCancelled', 'error')
      if (!appNavigation.isCurrent(APP_ROUTES.CONFIG.path))
        void appNavigation.goToConfig()
    },
  })
  // The benchmark activates the write mode only. Tauri delivers its events to
  // every window, and an answer from the main window would race the real one
  const activationMetrics = createActivationMetricsClient({
    listen: (event, handler) =>
      desktopClient.listen(
        event === 'start'
          ? DESKTOP_EVENTS.ACTIVATION_METRICS_START
          : DESKTOP_EVENTS.ACTIVATION_METRICS_COLLECT,
        handler
      ),
    mark: (id, mark) => {
      void ipcStore.call('mark_activation_metric', { id, mark })
    },
    submitValue: (id) => {
      void ipcStore.call('submit_activation_metric_value', {
        id,
        value: quickInputStore.value,
      })
    },
    prepareTrial: () => quickInputStore.clear(),
    activeElement: () => document.activeElement,
    requestFrame: (handler) => requestAnimationFrame(handler),
    eventTarget: document,
  })
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.window = isQuickWindow
      ? DESKTOP_WINDOW_LABELS.QUICK
      : DESKTOP_WINDOW_LABELS.MAIN
  }
  const quickDismiss = useQuickDismissStore()
  const aiProfilesStore = useAiProfilesStore()
  const startPage = createStartPage({
    storage: browserStorage,
    getConfig: () => desktopStore.savedUserConfig.mainWindow,
    isDialogEnabled: () => isDialogAvailable(desktopStore.userConfig),
    isInDevelopment: () => Boolean(desktopStore.userConfig.isInDevelopment),
    hasProfile: (profileId) =>
      aiProfilesStore.isLoaded
        ? aiProfilesStore.profiles.some((profile) => profile.id === profileId)
        : undefined,
    currentPage: () => mainPageOfRoute(route.path, route.query),
    navigate: (page) =>
      page.profileId
        ? appNavigation.goToProfileChat(page.profileId)
        : appNavigation.push(page.path),
  })
  // the page the user looks at, kept for the next start; a page the hidden
  // window was put on, e.g. at a start, is not one the user left it on
  if (!isQuickWindow)
    watch(
      [
        () => mainPageOfRoute(route.path, route.query),
        () => desktopStore.savedUserConfig.mainWindow.startPage,
      ],
      ([page]) => {
        if (desktopStore.desktopState.isWindowShown) startPage.remember(page)
      }
    )
  const mainWindowReset = createMainWindowReset({
    hasActiveInput: () => quickDismiss.isHeld,
    closeAllModals: () => menuModalsStore.cancelAndCloseAll(),
    openStartPage: startPage.open,
  })
  const bootstrap = createAppBootstrap({
    hasActiveInput: () => quickDismiss.isHeld,
    loadDesktopState: () => desktopStore.loadDesktopState(),
    onError: (error) =>
      clientLogger.error('Could not refresh desktop state', error, 'bootstrap'),
    addWindowFocusListener: (handler) => {
      window.addEventListener('focus', handler)
      return () => window.removeEventListener('focus', handler)
    },
    applyViewState: (params) => desktopStore.applyViewState(params),
    closeAllModals: () => menuModalsStore.cancelAndCloseAll(),
    navigateTo: async (path) => {
      // A chat activation can hand a draft to the profile already on screen.
      if (path !== APP_ROUTES.CHAT.path || !appNavigation.isCurrent(path))
        await appNavigation.push(path)
    },
    openStartPage: isQuickWindow ? undefined : startPage.open,
    // the quick window has no routes of its own: it renders by the mode
    ownsMode: (mode) => isQuickWindow || !isQuickWindowMode(mode),
    listen: desktopClient.listen,
    initPlugins: async () => {
      await pluginRuntime.refreshInstalledPlugins()
      await pluginRuntime.reloadPlugins()
      // external calls find the commands of plugin tools by this catalog
      if (isQuickWindow) {
        await useSecretsStore()
          .refreshSecrets()
          .catch(() => undefined)
        useOperationCatalogStore().start()
      }
    },
  })

  const stateSync = createAppStateSync({
    isQuickWindow,
    getDesktopState: () => desktopStore.desktopState,
    getLocale: () => locale.value,
    reloadPlugins: pluginRuntime.reloadPlugins,
    syncLocale: syncI18nLocale,
    syncDocumentLanguage: syncDocumentLanguageAttributes,
    updateTitle: () => {
      document.title = t('app.title')
      if (!isQuickWindow) {
        void ipcStore
          .call('set_tray_menu_labels', {
            showLabel: t('tray.show'),
            quitLabel: t('tray.quit'),
            tooltipLabel: t('tray.tooltip'),
            quietRunLabels: {
              accepted: t('commandRun.quietAccepted', { name: '{name}' }),
              stop: t('commandRun.stop'),
              running: t('commandRun.quietRunning', { name: '{name}' }),
              succeeded: t('commandRun.quietSucceeded', { name: '{name}' }),
              failed: t('commandRun.quietFailed', { name: '{name}' }),
              cancelled: t('commandRun.quietCancelled', { name: '{name}' }),
            },
          })
          .catch((error: unknown) =>
            clientLogger.error(
              'Could not localize tray menu',
              error,
              'bootstrap'
            )
          )
      }
    },
    replaceEditorValue: editorInputStore.replaceValue,
    focusEditor: editorInputStore.requestFocus,
    getEditorValue: () => editorInputStore.value,
    startChatWithAttachment: (attachment) =>
      chatStore
        .startChat({ attachments: [attachment] })
        .catch((error: unknown) =>
          clientLogger.error(
            'Could not capture chat selection',
            error,
            'bootstrap'
          )
        ),
    getEditorSelection: () => editorInputStore.selectedText,
    reportError: (error) =>
      clientLogger.error(
        'App state synchronization failed',
        error,
        'bootstrap'
      ),
  })
  stateSync.start()
  onScopeDispose(stateSync.stop)

  const quietRun = useQuietRunStore()
  const controller = createAppWindowController({
    quietRunChanged: quietRun.update,
    refreshQuietRun: isQuickWindow ? undefined : quietRun.refresh,
    isQuickWindow,
    listen: desktopClient.listen,
    reportError: (error) =>
      clientLogger.error('App runtime failed', error, 'bootstrap'),
    startBootstrap: bootstrap.start,
    stopBootstrap: bootstrap.stop,
    startMetrics: activationMetrics.start,
    stopMetrics: activationMetrics.stop,
    disposePlugins: pluginRuntime.dispose,
    refreshPlugins: pluginRuntime.refreshInstalledPlugins,
    // A failed first capture leaves no TyCo window to show a toast in
    notifyScreenshotFailed: () => {
      if (desktopStore.desktopState.isWindowShown) {
        toastKey('screenshot.failed', 'error')
        return
      }
      void ipcStore.call('show_status_overlay', {
        request: {
          kind: 'error',
          text: t('screenshot.failed'),
          hideAfterMs: 6000,
        },
      })
    },
    notifySettingsConflict: () =>
      toastKey('settings.userData.syncConflictToast', 'warn'),
    shutdown: settingsShutdown,
    runSelection: (payload) => useSelectionReplaceStore().handleRun(payload),
    cancelSelection: (runId) => useSelectionReplaceStore().handleCancel(runId),
    rejectCommandRun: (payload) => useCommandRunStore().reject(payload),
    cancelCommand: (id) => useCommandRunStore().handleJobCancelled(id),
    endVisibleWork: (requestId) => useVisibleWorkStore().end(requestId),
    closeModals: menuModalsStore.closeAll,
    goToChat: appNavigation.goToChat,
    currentChatProfileId: appNavigation.currentChatProfileId,
    goToProfileChat: appNavigation.goToProfileChat,
    profileChat: (profileId: string) => {
      const store = useProfileChatStore(profileId)
      const input = useProfileChatInputStore(profileId)
      return {
        startChat: store.startChat,
        openLastChat: store.openLastOrNewChat,
        openCurrentChat: store.openCurrentChat,
        openChat: store.openChat,
        setChatInput: input.setValue,
        sendChatInput: store.sendInput,
        focusChatInput: input.requestFocus,
        addImage: store.addImage,
        addAttachment: store.addAttachment,
      }
    },
    startChat: chatStore.startChat,
    openLastChat: chatStore.openLastOrNewChat,
    openCurrentChat: chatStore.openCurrentChat,
    openChat: chatStore.openChat,
    afterRender: nextTick,
    setChatInput: chatInputStore.setValue,
    sendChatInput: chatStore.sendInput,
    focusChatInput: chatInputStore.requestFocus,
    addImage: chatStore.addImage,
    addAttachment: chatStore.addAttachment,
    applyEditorTransfer: editorNavigation.applyEditorTransfer,
    goToEditor: appNavigation.goToEditor,
    resetMainWindow: mainWindowReset.reset,
  })
  let stopBillingAuthListener: (() => void) | undefined
  let stopSecretsListener: (() => void) | undefined
  let disposed = false
  onMounted(() => {
    void desktopClient
      .listen(DESKTOP_EVENTS.SECRETS_CHANGED, () =>
        useSecretsStore()
          .refreshSecrets()
          .catch(() => undefined)
      )
      .then((stop) => {
        if (disposed) stop()
        else stopSecretsListener = stop
      })
      .catch(() => undefined)
    void controller.start().then(() => {
      if (isQuickWindow) return
      const billingAuthStore = useBillingAuthStore()
      void desktopClient
        .listen(DESKTOP_EVENTS.BILLING_AUTH_CHANGED, (status) => {
          const previous = billingAuthStore.status
          billingAuthStore.applyStatus(status)
          if (
            previous.state === status.state &&
            previous.account?.accountId === status.account?.accountId
          )
            return
          void useSecretsStore()
            .refreshSecrets()
            .then(() => {
              if (status.state === 'signedIn') {
                return useLlmStore().syncBillingModels()
              }
              return undefined
            })
            .catch(() => undefined)
        })
        .then((unlisten) => {
          stopBillingAuthListener = unlisten
        })
        .catch(() => undefined)
      void Promise.all([
        billingAuthStore
          .refreshStatus()
          .then((status) => {
            if (status.state === 'signedIn' && !status.account) {
              void billingAuthStore.refreshAccount().catch(() => undefined)
            }
          })
          .catch(() => undefined),
        useSecretsStore().refreshSecrets(),
      ])
        .then(() => useLlmStore().syncBillingModels())
        .catch(() => undefined)
    })
  })
  onUnmounted(() => {
    disposed = true
    stopSecretsListener?.()
    stopBillingAuthListener?.()
    controller.stop()
  })

  return { settingsShutdown, t, isQuickWindow, navPanelStore }
}
