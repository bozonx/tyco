import { effectScope, watch } from 'vue'
import type { DesktopViewState, UserConfig } from '@tyco/shared'
import {
  createCapturedChatSelection,
  type CapturedChatSelectionDependencies,
} from '../chat/captured-chat-selection'
import { createCapturedSelection } from '../editor-input/captured-selection'

export interface AppStateSyncDependencies {
  isQuickWindow: boolean
  getDesktopState: () => DesktopViewState
  getLocale: () => string
  reloadPlugins: (config: UserConfig) => Promise<void>
  syncLocale: (uiLanguage?: string) => void
  syncDocumentLanguage: (language: UserConfig['language']) => void
  updateTitle: () => void
  replaceEditorValue: (text: string) => void
  focusEditor: () => void
  getEditorValue: () => string
  startChatWithAttachment: CapturedChatSelectionDependencies['startChatWithAttachment']
  getEditorSelection: () => string | undefined
  reportError: (error: unknown) => void
}

/** Synchronizes desktop snapshots with view effects within one owned scope. */
export function createAppStateSync(deps: AppStateSyncDependencies) {
  const capturedSelection = createCapturedSelection({
    replaceValue: deps.replaceEditorValue,
    focus: deps.focusEditor,
    getValue: deps.getEditorValue,
  })
  const capturedChat = createCapturedChatSelection({
    startChatWithAttachment: deps.startChatWithAttachment,
    getSelectedText: deps.getEditorSelection,
  })
  let scope: ReturnType<typeof effectScope> | undefined
  function start() {
    if (scope?.active) return
    scope = effectScope(true)
    scope.run(() => {
      watch(
        [
          () => deps.getDesktopState().userConfig.plugins,
          () => deps.getDesktopState().userConfig.isInDevelopment,
        ],
        () => {
          void deps
            .reloadPlugins(deps.getDesktopState().userConfig)
            .catch(deps.reportError)
        },
        { deep: true }
      )
      watch(
        () => deps.getDesktopState().userConfig.language.ui,
        (ui) => {
          deps.syncLocale(ui)
          deps.syncDocumentLanguage({ ui })
        },
        { immediate: true }
      )
      watch(
        deps.getLocale,
        () => {
          deps.syncDocumentLanguage({
            ...deps.getDesktopState().userConfig.language,
          })
          deps.updateTitle()
        },
        { immediate: true }
      )
      if (!deps.isQuickWindow)
        watch(
          () => {
            const { activationId, mode, isWindowShown, selectedText } =
              deps.getDesktopState()
            return [activationId, mode, isWindowShown, selectedText]
          },
          () => {
            capturedSelection.apply(deps.getDesktopState())
            capturedChat.apply(deps.getDesktopState())
          }
        )
    })
  }
  return { start, stop: () => scope?.stop() }
}
