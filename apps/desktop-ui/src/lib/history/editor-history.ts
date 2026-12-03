import { ref } from 'vue'
import type {
  EditorHistoryEntry,
  EditorHistoryFailure,
  EditorHistoryInstruction,
  EditorHistoryItem,
  EditorHistoryOperation,
  EditorHistoryOrigin,
} from '@tyco/shared'
import type { HistoryApi } from './history-call'
import { createHistoryCall } from './history-call'

/** What an output entry points back to. */
export interface EditorHistoryOutputLink {
  /** The plugin that added the text. */
  pluginId?: string
  /** The chat that keeps the conversation of a quick request answer. */
  chatId?: string
  profileId?: string
}

export function createEditorHistoryModel(historyApi: HistoryApi) {
  const call = createHistoryCall(historyApi)

  const editorHistory = ref<EditorHistoryItem[]>([])
  // false until the first load finished, so that "no entries" is not shown
  // for a list that has merely not arrived yet
  const isEditorHistoryLoaded = ref(false)

  // writes still on their way: a load must not overtake them, otherwise a
  // text saved just before the history page opened would be missing from it
  const pendingWrites = new Set<Promise<unknown>>()

  let editorListVersion = 0

  const track = <T>(write: Promise<T>): Promise<T> => {
    pendingWrites.add(write)
    void write.finally(() => pendingWrites.delete(write)).catch(() => {})

    return write
  }

  const flushWrites = async (): Promise<void> => {
    while (pendingWrites.size > 0) {
      await Promise.allSettled([...pendingWrites])
    }
  }

  const loadEditorHistory = async (): Promise<void> => {
    const version = ++editorListVersion
    await flushWrites()

    const loadedHistory = await call('get_editor_history')
    if (version === editorListVersion) editorHistory.value = loadedHistory || []
    isEditorHistoryLoaded.value = true
  }

  /** Resolves to the id of the stored entry, null when nothing was stored. */
  const saveEditorHistory = async (
    entry: EditorHistoryEntry
  ): Promise<string | null> => {
    if (!entry.text.trim()) return null

    const saved = await track(call('add_editor_history_item', { entry }))

    return typeof saved === 'string' ? saved : null
  }

  const outputListeners = new Set<(text: string) => void>()
  type HistoryClaim = { id?: string; finish?: (saved: boolean) => void }
  type OutputClaim = HistoryClaim & { origin?: EditorHistoryOrigin }
  type OutputClaimer = (
    text: string
  ) => Promise<OutputClaim | void> | OutputClaim | void
  const outputClaimers = new Set<OutputClaimer>()

  /**
   * The text is leaving the app: inserted into a window or copied. Listeners
   * hear of it whether the history is on or off: e.g. the quick input then
   * counts its text as finished
   */
  const saveOutput = (
    text: string,
    origin?: EditorHistoryOrigin,
    link?: EditorHistoryOutputLink
  ) => {
    for (const listener of outputListeners) listener(text)
    if (!text.trim()) return Promise.resolve(null)
    return track(
      (async () => {
        let claimed: OutputClaim | void = undefined
        for (const claimer of outputClaimers) {
          claimed = await claimer(text)
          if (claimed) break
        }
        const resolvedOrigin = origin ?? claimed?.origin
        const saved = await call('add_editor_history_item', {
          entry: {
            ...(claimed?.id && { id: claimed.id }),
            text,
            kind: 'output',
            ...(resolvedOrigin && { origin: resolvedOrigin }),
            ...(link?.pluginId && { pluginId: link.pluginId }),
            ...(link?.chatId && { chatId: link.chatId }),
            ...(link?.profileId && { profileId: link.profileId }),
          },
        }).catch((error: unknown) => {
          claimed?.finish?.(false)
          throw error
        })
        claimed?.finish?.(true)
        return typeof saved === 'string' ? saved : null
      })()
    )
  }

  /**
   * Calls `listener` with every text that leaves the app; returns an
   * unsubscribe
   */
  const onOutput = (listener: (text: string) => void) => {
    outputListeners.add(listener)
    return () => {
      outputListeners.delete(listener)
    }
  }

  /** Lets an active input surface promote its draft directly into the output. */
  const onOutputClaim = (claimer: OutputClaimer) => {
    outputClaimers.add(claimer)
    return () => {
      outputClaimers.delete(claimer)
    }
  }

  const sourceListeners = new Set<(text: string) => void>()
  type SourceClaimer = (
    text: string
  ) => Promise<HistoryClaim | undefined> | HistoryClaim | undefined
  const sourceClaimers = new Set<SourceClaimer>()

  /** The text is about to be replaced by the result of an AI operation. */
  const saveSource = (
    text: string,
    operation: EditorHistoryOperation,
    origin?: EditorHistoryOrigin,
    instruction?: EditorHistoryInstruction,
    profileId?: string
  ) => {
    for (const listener of sourceListeners) listener(text)
    if (!text.trim()) return Promise.resolve(null)
    return track(
      (async () => {
        let claimed: HistoryClaim | undefined
        for (const claimer of sourceClaimers) {
          claimed = await claimer(text)
          if (claimed) break
        }
        const saved = await call('add_editor_history_item', {
          entry: {
            ...(claimed?.id && { id: claimed.id }),
            text,
            kind: 'source',
            operation,
            ...(origin && { origin }),
            ...(instruction && { instruction }),
            ...(profileId && { profileId }),
          },
        }).catch((error: unknown) => {
          claimed?.finish?.(false)
          throw error
        })
        claimed?.finish?.(true)
        return typeof saved === 'string' ? saved : null
      })()
    )
  }

  /**
   * Calls `listener` with every text saved as an AI operation source; returns
   * an unsubscribe.
   */
  const onSource = (listener: (text: string) => void) => {
    sourceListeners.add(listener)
    return () => {
      sourceListeners.delete(listener)
    }
  }

  /** Lets an active input surface promote its draft directly into the source. */
  const onSourceClaim = (claimer: SourceClaimer) => {
    sourceClaimers.add(claimer)
    return () => {
      sourceClaimers.delete(claimer)
    }
  }

  /** Remembers what the AI made of the `source` entry `id`. */
  const saveSourceResult = async (
    id: string | null,
    result: string
  ): Promise<void> => {
    if (!id) return

    await track(call('set_editor_history_item_result', { id, result }))
  }

  /** Remembers why the AI produced nothing for the `source` entry `id`. */
  const saveSourceFailure = async (
    id: string | null,
    failure: EditorHistoryFailure
  ): Promise<void> => {
    if (!id) return

    await track(call('set_editor_history_item_failure', { id, failure }))
  }

  /**
   * Marks a `source` entry as applied (inserted, copied, or returned to
   * editor).
   */
  const markSourceApplied = async (params: {
    id?: string | null
    resultText?: string
  }): Promise<void> => {
    if (!params.id && !params.resultText?.trim()) return

    await track(
      call('set_editor_history_item_applied', {
        id: params.id ?? null,
        resultText: params.resultText ?? null,
      })
    )
  }

  /** Resolves to the removed entry, so that the removal can be undone. */
  const removeFromEditorHistory = async (
    id: string
  ): Promise<EditorHistoryItem | null> => {
    const removed = editorHistory.value.find((item) => item.id === id) ?? null

    await track(call('delete_editor_history_item', { id }))
    editorListVersion += 1
    editorHistory.value = editorHistory.value.filter((item) => item.id !== id)

    return removed
  }

  /** Puts a removed entry back to its place. */
  const restoreEditorItem = async (item: EditorHistoryItem): Promise<void> => {
    await track(call('restore_editor_history_item', { item }))
    await loadEditorHistory()
  }

  const clearEditorHistory = async (): Promise<void> => {
    await track(call('clear_editor_history'))
    editorListVersion += 1
    editorHistory.value = []
  }

  return {
    editorHistory,
    isEditorHistoryLoaded,
    loadEditorHistory,
    flushWrites,
    saveEditorHistory,
    saveOutput,
    onOutput,
    onOutputClaim,
    saveSource,
    onSource,
    onSourceClaim,
    saveSourceResult,
    saveSourceFailure,
    markSourceApplied,
    removeFromEditorHistory,
    restoreEditorItem,
    clearEditorHistory,
  }
}
