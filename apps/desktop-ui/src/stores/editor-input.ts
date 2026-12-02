import { defineStore } from 'pinia'
import { onScopeDispose, watch } from 'vue'

import { createEditorInputModel } from '../lib/editor-input/editor-input-model'
import { useDesktopStore } from './desktop'
import { useHistoryStore } from './history'
import { useToastStore } from './toast'

export const useEditorInputStore = defineStore('editorInput', () => {
  const desktop = useDesktopStore()
  const history = useHistoryStore()
  const toast = useToastStore()
  let isDisposed = false
  const session = history.createInputSession(() => {
    if (!isDisposed) toast.toastKey('history.operationFailed', 'error')
  }, 'editor')
  const model = createEditorInputModel(session)

  const stopOutput = history.onOutputClaim(model.claimOutput)
  const stopSource = history.onSourceClaim(model.claimSource)
  // Hiding or closing the main window checkpoints any unsaved edits without
  // splitting the record if the user returns and keeps editing the same text.
  const stopWindowWatch = watch(
    () => desktop.desktopState.isWindowShown,
    (shown, wasShown) => {
      if (wasShown && !shown) model.checkpointHistory()
    }
  )

  onScopeDispose(() => {
    isDisposed = true
    stopOutput()
    stopSource()
    stopWindowWatch()
    session.dispose()
  })

  return model
})
