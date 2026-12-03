import type { EditorInputSnapshot } from '@tyco/plugin-sdk'
import { computed, ref, watch } from 'vue'

import type { EditSource } from '../editor/edit-source'
import type { InputHistoryClaim } from '../history/input-history-session'

export interface EditorInputHistorySession {
  update: (text: string) => void
  checkpoint: () => void
  end: () => void
  abandon: () => void
  claim?: () => Promise<InputHistoryClaim>
  handleEmpty?: () => void
}

export function createEditorInputModel(history?: EditorInputHistorySession) {
  const value = ref<string>('')
  const focusRequestCount = ref<number>(0)
  const selectAllRequestCount = ref<number>(0)
  const searchRequestCount = ref<number>(0)
  const selectedText = ref<string>('')
  const selectionStart = ref<number>(0)
  const selectionEnd = ref<number>(0)
  const lastEditSource = ref<EditSource>('plain')
  let revision = 0
  const resultSources = new Map<string, EditorInputSnapshot>()
  // Track intermediate edits too, including changes that are later undone.
  watch([value, selectedText, selectionStart, selectionEnd], () => revision++, {
    flush: 'sync',
  })
  const getSnapshot = (): EditorInputSnapshot => ({
    value: value.value,
    selectedText: selectedText.value,
    selectionStart: selectionStart.value,
    selectionEnd: selectionEnd.value,
    revision,
  })
  const isSnapshotCurrent = (snapshot: EditorInputSnapshot): boolean =>
    snapshot.revision === revision &&
    snapshot.value === value.value &&
    snapshot.selectedText === selectedText.value &&
    snapshot.selectionStart === selectionStart.value &&
    snapshot.selectionEnd === selectionEnd.value

  /** Remember the exact source before opening an editor action's result flow. */
  const captureResultSource = (sourceText: string): void => {
    if (resultSources.size >= 16)
      resultSources.delete(resultSources.keys().next().value!)
    resultSources.set(sourceText.trim(), getSnapshot())
  }

  /** A selection of whitespace only does not count: actions take the whole text */
  const hasSelection = computed(() => selectedText.value.trim() !== '')

  /**
   * The text an editor action works on: the selection when there is one,
   * otherwise the whole document
   */
  const actionText = (): string =>
    hasSelection.value ? selectedText.value : value.value

  const assignValue = (newText: string, source: EditSource = 'plain'): void => {
    lastEditSource.value = source
    value.value = newText
  }

  const setValue = (newText: string, source: EditSource = 'plain'): void => {
    const prev = value.value
    assignValue(newText, source)
    if (!newText.trim()) {
      if (prev.trim()) {
        if (history?.handleEmpty) history.handleEmpty()
        else history?.end()
      }
    } else {
      history?.update(newText)
    }
  }

  /**
   * User replaced or cleared the entire document in one editor action (e.g.
   * Ctrl+A + Paste/Backspace): seals the previous draft before tracking the new
   * text.
   */
  const replaceUserValue = (
    newText: string,
    source: EditSource = 'plain'
  ): void => {
    if (!newText.trim() && value.value.trim()) {
      if (history?.handleEmpty) history.handleEmpty()
      else history?.end()
    } else if (newText !== value.value) {
      history?.end()
    }
    assignValue(newText, source)
    if (newText.trim()) history?.update(newText)
  }

  /**
   * Puts a text from elsewhere into the editor instead of the current one.
   * Seals any unsaved edits first; the incoming text is not tracked as a draft
   * until the user actually edits it.
   */
  const replaceValue = (
    newText: string,
    source: EditSource = 'plain'
  ): void => {
    if (newText !== value.value) history?.end()
    assignValue(newText, source)
    setSelection('', 0, 0)
  }

  const replaceSelection = (
    newText: string,
    source: EditSource = 'ai'
  ): void => {
    const beforeSelection = value.value.substring(0, selectionStart.value)
    const afterSelection = value.value.substring(selectionEnd.value)
    const newValue = beforeSelection + newText + afterSelection
    const prev = value.value

    assignValue(newValue, source)
    if (!newValue.trim()) {
      if (prev.trim()) {
        if (history?.handleEmpty) history.handleEmpty()
        else history?.end()
      }
    } else {
      history?.update(newValue)
    }

    const newEnd = selectionStart.value + newText.length
    setSelection(newText, selectionStart.value, newEnd)
  }

  const applySnapshotEdit = (
    snapshot: EditorInputSnapshot,
    text: string,
    scope: 'selection' | 'document',
    source: EditSource = 'ai'
  ): boolean => {
    if (!isSnapshotCurrent(snapshot)) return false
    if (text !== (scope === 'selection' ? selectedText.value : value.value))
      history?.end()
    if (scope === 'selection') {
      replaceSelection(text, source)
      return true
    }
    // a reformatted document keeps the caret about where it was
    const caret = Math.min(selectionStart.value, text.length)
    setValue(text, source)
    setSelection('', caret, caret)
    return true
  }

  /**
   * Puts the result of a transformation of `sourceText` into the editor. When
   * the source is the current selection (the action was started on it), only
   * the selection is replaced and its surrounding whitespace is kept. Whole
   * document results require a matching source or an empty destination.
   * Conflicts leave the editor untouched and the result available for review.
   */
  const applyResult = (
    result: string,
    sourceText: string,
    source: EditSource = 'ai'
  ): boolean => {
    const selected = selectedText.value
    const trimmedSource = sourceText.trim()
    const snapshot = resultSources.get(trimmedSource)
    if (snapshot && !isSnapshotCurrent(snapshot)) return false

    if (!selected.trim() || selected.trim() !== trimmedSource) {
      if (value.value.trim() && value.value.trim() !== trimmedSource)
        return false
      replaceValue(result, source)
      resultSources.delete(trimmedSource)
      return true
    }

    const leading = selected.match(/^\s*/)?.[0] ?? ''
    const trailing = selected.match(/\s*$/)?.[0] ?? ''

    const replacement = leading + result.trim() + trailing
    if (replacement !== selected) history?.end()
    replaceSelection(replacement, source)
    resultSources.delete(trimmedSource)
    return true
  }

  const clear = (): void => {
    if (value.value.trim()) history?.end()
    lastEditSource.value = 'clear'
    value.value = ''
    // the editor does not echo store edits back, so the old selection would
    // survive an empty document and leak into the next AI action
    setSelection('', 0, 0)
  }

  const checkpointHistory = (): void => {
    history?.checkpoint()
  }

  const endHistory = (): void => {
    history?.end()
  }

  /** Called when a text leaves the app (copied or inserted into a window). */
  const handleOutput = (text: string): void => {
    if (text.trim() && text.trim() === value.value.trim()) history?.end()
  }

  /** Called when a text is saved as the source of an AI operation. */
  const handleSource = (text: string): void => {
    if (text.trim() && text.trim() === value.value.trim()) history?.abandon()
  }

  /** Claims the active draft id when the full editor text leaves the app. */
  const claimOutput = async (text: string) => {
    if (!text.trim() || text !== value.value) return undefined
    const claim = await history?.claim?.()
    return { ...claim, origin: 'editor' as const }
  }

  /** Claims the active draft id when the full editor text starts an AI op. */
  const claimSource = async (text: string) => {
    if (!text.trim() || text !== value.value) return undefined
    return await history?.claim?.()
  }

  const requestFocus = (): void => {
    focusRequestCount.value++
  }

  const requestSelectAll = (): void => {
    selectAllRequestCount.value++
  }

  const requestSearch = (): void => {
    searchRequestCount.value++
  }

  const setSelection = (text: string, start: number, end: number): void => {
    selectedText.value = text
    selectionStart.value = start
    selectionEnd.value = end
  }

  return {
    value,
    focusRequestCount,
    selectAllRequestCount,
    searchRequestCount,
    selectedText,
    selectionStart,
    selectionEnd,
    lastEditSource,
    hasSelection,
    actionText,
    setValue,
    replaceUserValue,
    replaceValue,
    requestFocus,
    requestSelectAll,
    setSelection,
    replaceSelection,
    applyResult,
    getSnapshot,
    applySnapshotEdit,
    captureResultSource,
    requestSearch,
    clear,
    checkpointHistory,
    endHistory,
    handleOutput,
    handleSource,
    claimOutput,
    claimSource,
  }
}
