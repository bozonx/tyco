import { defineStore } from 'pinia'
import { onScopeDispose, watch } from 'vue'
import type { EditorHistoryOperation } from '@tyco/shared'

import { createQuickInputModel } from '../lib/quick-input/quick-input-model'
import { useDesktopStore } from './desktop'
import { useHistoryStore } from './history'
import { useToastStore } from './toast'

export const useQuickInputStore = defineStore('quickInput', () => {
  const model = createQuickInputModel()
  const desktop = useDesktopStore()
  const history = useHistoryStore()
  const toast = useToastStore()
  // the history is the only store of the input; see `createQuickInputModel`
  const session = history.createInputSession(
    () => toast.toastKey('history.operationFailed', 'error'),
    'quickInput'
  )
  watch(
    model.value,
    (text, previous) => {
      if (text.trim()) session.update(text)
      // emptied: the next text is a new record, not a rewrite of this one
      else if (previous.trim()) session.handleEmpty()
    },
    { flush: 'sync' }
  )

  /** The input is done with: the next text starts a new history record */
  const finish = () => {
    session.end()
    model.finish()
  }
  // a text inserted or copied from the quick input, or from its actions step,
  // finishes it; a failed or cancelled insertion leaves the text in place
  const stopOutput = history.onOutputClaim(async (text) => {
    if (desktop.desktopState.mode !== 'quickInput') return undefined
    const matches = Boolean(text.trim() && text === model.value.value)
    if (matches) {
      model.finish()
      const claim = await session.claim()
      return { ...claim, origin: 'quickInput' as const }
    }
    finish()
    return undefined
  })
  const stopSource = history.onSourceClaim(async (text) => {
    if (desktop.desktopState.mode !== 'quickInput') return undefined
    if (!text.trim() || text !== model.value.value) return undefined
    return await session.claim()
  })

  onScopeDispose(() => {
    stopOutput()
    stopSource()
    session.dispose()
  })
  return {
    ...model,
    flushHistory: session.flush,
    saveSource: (text: string, operation: EditorHistoryOperation) =>
      session.complete(text, 'source', operation),
    finish,
    /**
     * Puts a text from elsewhere into the input; unfinished text it replaces
     * stays in the history as it was
     */
    replaceValue: (text: string) => {
      if (text !== model.value.value) session.startFrom(text)
      model.setValue(text)
    },
    clear: () => {
      session.end()
      model.clear()
    },
    /** Esc or closing the window: the text is dropped on purpose */
    discard: () => {
      session.cancel()
      model.discard()
    },
  }
})
