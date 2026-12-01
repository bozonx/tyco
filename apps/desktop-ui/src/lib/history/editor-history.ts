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

  const loadEditorHistory = async (): Promise<void> => {
    const version = ++editorListVersion
    await Promise.allSettled([...pendingWrites])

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
    return saveEditorHistory({
      text,
      kind: 'output',
      ...(origin && { origin }),
      ...(link?.pluginId && { pluginId: link.pluginId }),
      ...(link?.chatId && { chatId: link.chatId }),
      ...(link?.profileId && { profileId: link.profileId }),
    })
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

  const sourceListeners = new Set<(text: string) => void>()

  /** The text is about to be replaced by the result of an AI operation. */
  const saveSource = (
    text: string,
    operation: EditorHistoryOperation,
    origin?: EditorHistoryOrigin,
    instruction?: EditorHistoryInstruction,
    profileId?: string
  ) => {
    for (const listener of sourceListeners) listener(text)
    return saveEditorHistory({
      text,
      kind: 'source',
      operation,
      ...(origin && { origin }),
      ...(instruction && { instruction }),
      ...(profileId && { profileId }),
    })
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
    saveEditorHistory,
    saveOutput,
    onOutput,
    saveSource,
    onSource,
    saveSourceResult,
    saveSourceFailure,
    removeFromEditorHistory,
    restoreEditorItem,
    clearEditorHistory,
  }
}
