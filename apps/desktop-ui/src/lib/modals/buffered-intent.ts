import type { OperationResult } from '../operations/operation-types'
import type { BufferedPendingAction } from './menu-modal-params'

export interface BufferedIntentDependencies {
  isEditorPage: () => boolean
  /** Replaces `sourceText` in the editor; false when it could not */
  applyEditorTransfer: (text: string, sourceText: string) => boolean | void
  /** Moves `text` into the editor directly (Tab shortcut) */
  toEditor?: (text: string) => void
  /** Runs the shortcut action at `slotIndex` on `text`; false when unavailable */
  runSlotAction?: (
    slotIndex: number,
    text: string
  ) => Promise<boolean> | boolean
  focusEditor: () => void
  canInsertIntoWindow: () => boolean
  closeAll: () => void
  saveOutput: (text: string) => Promise<unknown>
  insert: (text: string) => Promise<OperationResult>
  copy: (text: string) => Promise<OperationResult>
  isQuickWindow: () => boolean
  hideWindow: () => Promise<unknown>
  notifyNoTarget: () => void
  notifyCopied: () => void
  reportHistoryError: () => void
  reportFailure: (result: OperationResult) => void
}

/**
 * Runs the action the user pressed while a result was still on its way.
 * Resolves to false when the action could not run and the result should be
 * shown instead
 */
export function createBufferedIntentRunner(deps: BufferedIntentDependencies) {
  /** The history is a convenience: a failed write must not stop the action */
  const saveOutput = async (text: string) => {
    try {
      await deps.saveOutput(text)
    } catch {
      deps.reportHistoryError()
    }
  }

  return async (
    intent: BufferedPendingAction,
    text: string,
    sourceText: string
  ): Promise<boolean> => {
    if (intent === 'editor') {
      if (!deps.toEditor) return false
      deps.toEditor(text)
      return true
    }
    if (typeof intent === 'object' && intent !== null) {
      if (!deps.runSlotAction) return false
      return await deps.runSlotAction(intent.slotIndex, text)
    }
    if (intent === 'insert' && deps.isEditorPage()) {
      if (deps.applyEditorTransfer(text, sourceText) === false) return true
      deps.closeAll()
      deps.focusEditor()
      return true
    }
    if (intent === 'insert') {
      if (!deps.canInsertIntoWindow()) {
        deps.notifyNoTarget()
        return false
      }
      deps.closeAll()
      const outcome = await deps.insert(text)
      if (!outcome.ok) {
        deps.reportFailure(outcome)
        return true
      }
      await saveOutput(text)
      return true
    }
    deps.closeAll()
    const outcome = await deps.copy(text)
    if (!outcome.ok) {
      deps.reportFailure(outcome)
      return true
    }
    await saveOutput(text)
    deps.notifyCopied()
    if (deps.isQuickWindow()) await deps.hideWindow()
    return true
  }
}
