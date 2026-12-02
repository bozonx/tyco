import { defineStore } from 'pinia'
import { onScopeDispose } from 'vue'

import { translate } from '../lib/i18n/index'
import { resultOrThrow } from '../lib/ipc/ipc-model'
import { describeError } from '../lib/errors/describe-error'
import { createSelectionReplace } from '../lib/selection-replace/selection-replace'
import { useInvocationsStore } from './invocations'
import { useHistoryStore } from './history'
import { useDesktopStore } from './desktop'
import { useIpcStore } from './ipc'
import type { SelectionFinishStatus } from '@tyco/shared'
import { createSelectionAction } from '../lib/selection-replace/selection-action'
import { clientLogger } from '../lib/logger'

/** Replaces the selection in another window; lives in the quick window. */
export const useSelectionReplaceStore = defineStore('selectionReplace', () => {
  const ipcStore = useIpcStore()
  const desktopStore = useDesktopStore()
  const historyStore = useHistoryStore()
  const invocations = useInvocationsStore()

  const action = createSelectionAction({
    correct: (text, signal) =>
      invocations.call('core.correct', text, { signal, source: 'selection' }),
    history: historyStore,
    t: translate,
    reportError: (error) =>
      clientLogger.error('Selection history failed', error),
  })

  const finish = async (
    runId: number,
    text: string | null
  ): Promise<SelectionFinishStatus> => {
    const status = resultOrThrow(
      await ipcStore.call('finish_selection_run', { runId, text })
    )
    if (!status) throw new Error('finish_selection_run')
    return status
  }

  const model = createSelectionReplace({
    run: action.run,
    finish,
    showOverlay: (request) => {
      void ipcStore.call('show_status_overlay', { request })
    },
    notify: (summary, body) => {
      void ipcStore.call('show_desktop_notification', { summary, body })
    },
    saveSource: action.saveSource,
    saveSourceResult: action.saveSourceResult,
    saveSourceFailure: action.saveSourceFailure,
    saveOutput: action.saveOutput,
    saveResult: action.saveResult,
    applyUserConfig: (userConfig) =>
      desktopStore.setExecutionConfig(userConfig),
    t: (key) => translate(key),
    describeError: (error) => describeError(error, translate),
    isAborted: action.isAborted,
  })

  onScopeDispose(model.dispose)
  return model
})
