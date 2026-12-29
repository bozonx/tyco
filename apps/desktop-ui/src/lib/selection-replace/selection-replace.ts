import {
  PENDING_OVERLAY_DELAY_MS,
  ERROR_HIDE_MS,
  SELECTION_SUCCESS_HIDE_MS as SUCCESS_HIDE_MS,
} from './status-overlay-timing'
import { keepSurroundingWhitespace } from '@tyco/shared'
import {
  type EditorHistoryFailure,
  type SelectionAction,
  type SelectionFinishStatus,
  type SelectionRunEvent,
  type StatusOverlayRequest,
  type UserConfig,
  parseSelectionAction,
} from '@tyco/shared'
import { isLongEnoughForCorrection } from '../correction/correction-length'
import { ensureSafeCorrection } from '../correction/safe-replacement'
import { historyFailureOf } from '../history/history-failure'

/** Why a result went to the clipboard instead of replacing the selection */
const CLIPBOARD_MESSAGE_KEYS: Partial<Record<SelectionFinishStatus, string>> = {
  clipboard: 'selection.focusChanged',
  selectionChanged: 'selection.selectionChanged',
  unverifiedSelection: 'selection.unverifiedSelection',
  terminal: 'selection.terminalSelection',
}

/** Whether two texts differ only in surrounding whitespace or line breaks */
const sameText = (first: string, second: string) =>
  first.replace(/\r\n/g, '\n').trim() === second.replace(/\r\n/g, '\n').trim()

/** Quick work finishes before the bubble would show up, so nothing flashes */
const INFO_HIDE_MS = 1800
const NOTICE_HIDE_MS = 4000

export interface SelectionReplaceDependencies {
  /** Transforms the text; rejects on failure */
  run: (
    action: SelectionAction,
    text: string,
    signal: AbortSignal
  ) => Promise<string>
  /** Pastes `text` over the selection; null gives the clipboard back */
  finish: (runId: number, text: string | null) => Promise<SelectionFinishStatus>
  showOverlay: (request: StatusOverlayRequest | null) => void
  notify: (summary: string, body: string) => void
  saveSource?: (action: SelectionAction, text: string) => Promise<string | null>
  saveSourceResult?: (id: string | null, result: string) => Promise<void>
  saveSourceFailure?: (
    id: string | null,
    failure: EditorHistoryFailure
  ) => Promise<void>
  saveOutput?: (result: string) => Promise<void>
  saveResult?: (
    action: SelectionAction,
    text: string,
    result: string
  ) => Promise<void>
  /** The run brings the current config: this window misses its changes */
  applyUserConfig?: (userConfig: UserConfig) => (() => void) | void
  t: (key: string) => string
  describeError: (error: unknown) => string
  /** Whether the error means the request was aborted */
  isAborted?: (error: unknown) => boolean
}

/**
 * Keeps the whitespace around the selection: models drop a trailing newline,
 * and pasting would then remove it from the document
 */
export { keepSurroundingWhitespace } from '@tyco/shared'

/**
 * Runs an action on the selection captured by the backend and hands the result
 * back for pasting. Nothing is shown while it is quick; a bubble tells what is
 * going on once it takes longer, and failures also go to desktop notifications
 */
export function createSelectionReplace(deps: SelectionReplaceDependencies) {
  let disposed = false
  let active: { runId: number; controller: AbortController } | null = null

  const finishQuietly = async (runId: number) => {
    try {
      await deps.finish(runId, null)
    } catch {
      // nothing was going to be inserted anyway
    }
  }

  const fail = (action: SelectionAction | null, message: string) => {
    if (disposed) return
    deps.showOverlay({
      kind: 'error',
      text: message,
      hideAfterMs: ERROR_HIDE_MS,
    })
    deps.notify(
      deps.t(`selection.failed.${action?.kind ?? 'correction'}`),
      message
    )
  }

  const notice = (text: string, hideAfterMs = INFO_HIDE_MS) => {
    if (disposed) return
    deps.showOverlay({ kind: 'info', text, hideAfterMs })
  }

  const reportCaptureError = (
    action: SelectionAction | null,
    error: NonNullable<SelectionRunEvent['error']>
  ) => {
    switch (error.code) {
      case 'noSelection':
        notice(deps.t('selection.noSelection'))
        return
      case 'noTarget':
        notice(deps.t('selection.noTarget'), NOTICE_HIDE_MS)
        return
      default:
        fail(action, error.message)
    }
  }

  const handleRun = async (event: SelectionRunEvent): Promise<void> => {
    if (disposed) return
    const action = parseSelectionAction(event.action)
    if (event.error) {
      reportCaptureError(action, event.error)
      return
    }
    if (!action || event.text === undefined) {
      await finishQuietly(event.runId)
      return
    }
    if (!isLongEnoughForCorrection(event.text)) {
      await finishQuietly(event.runId)
      notice(deps.t('toast.textTooShortForCorrection'))
      return
    }

    active?.controller.abort()
    const controller = new AbortController()
    const run = { runId: event.runId, controller }
    active = run
    const isCurrent = () => active === run && !controller.signal.aborted

    deps.showOverlay({
      kind: 'pending',
      text: deps.t(`selection.working.${action.kind}`),
      delayMs: PENDING_OVERLAY_DELAY_MS,
    })

    // the history write runs beside the request: a slow one does not hold
    // up the correction
    const sourceSaved = deps.saveSource
      ? deps.saveSource(action, event.text).catch(() => null)
      : Promise.resolve(null)

    let result: string
    const releaseConfig = deps.applyUserConfig?.(event.userConfig)
    try {
      result = await deps.run(action, event.text, controller.signal)
    } catch (error) {
      const sourceId = await sourceSaved
      // the backend has given back what a cancelled or replaced run held; a
      // finish of it is told apart as stale
      if (!isCurrent()) {
        await deps.saveSourceFailure?.(sourceId, { kind: 'cancelled' })
        if (!disposed) await finishQuietly(event.runId)
        return
      }
      active = null
      if (deps.isAborted?.(error)) {
        // cancelled from within the tool: nothing else ends the run
        await deps.saveSourceFailure?.(sourceId, { kind: 'cancelled' })
        await finishQuietly(event.runId)
        deps.showOverlay(null)
        return
      }
      const message = deps.describeError(error)
      await deps.saveSourceFailure?.(sourceId, historyFailureOf(error, message))
      await finishQuietly(event.runId)
      fail(action, message)
      return
    } finally {
      releaseConfig?.()
    }
    const sourceId = await sourceSaved
    // a request layer may resolve with a partial text on abort
    if (!isCurrent()) {
      await deps.saveSourceFailure?.(sourceId, { kind: 'cancelled' })
      if (!disposed) await finishQuietly(event.runId)
      return
    }
    active = null

    if (!result.trim()) {
      const emptyMessage = deps.t('selection.emptyResult')
      await deps.saveSourceFailure?.(sourceId, {
        kind: 'error',
        message: emptyMessage,
      })
      await finishQuietly(event.runId)
      fail(action, emptyMessage)
      return
    }
    if (sameText(result, event.text)) {
      await deps.saveSourceResult?.(sourceId, event.text)
      await deps.saveOutput?.(event.text)
      await finishQuietly(event.runId)
      notice(deps.t(`selection.unchanged.${action.kind}`))
      return
    }

    const replacement = keepSurroundingWhitespace(event.text, result)
    try {
      ensureSafeCorrection(event.text, replacement)
    } catch {
      await finishQuietly(event.runId)
      // The quick window stays hidden. History keeps the diff available.
      await deps.saveSourceResult?.(sourceId, replacement)
      if (active || disposed) return
      // not a failure: the correction is there, only not pasted unseen
      const message = deps.t('selection.reviewInHistory')
      notice(message, NOTICE_HIDE_MS)
      deps.notify(deps.t('selection.review.correction'), message)
      return
    }
    await deps.saveSourceResult?.(sourceId, replacement)
    let status: SelectionFinishStatus
    try {
      status = await deps.finish(event.runId, replacement)
    } catch (error) {
      fail(action, deps.describeError(error))
      return
    }
    if (disposed || status === 'stale') return
    if (deps.saveOutput) {
      void deps.saveOutput(replacement)
    } else {
      void deps.saveResult?.(action, event.text, replacement)
    }

    const clipboardMessageKey = CLIPBOARD_MESSAGE_KEYS[status]
    if (clipboardMessageKey) {
      const message = deps.t(clipboardMessageKey)
      notice(message, NOTICE_HIDE_MS)
      deps.notify(deps.t('selection.resultInClipboard'), message)
      return
    }
    deps.showOverlay({
      kind: 'success',
      text: deps.t('selection.done'),
      hideAfterMs: SUCCESS_HIDE_MS,
      onlyIfVisible: true,
    })
  }

  /** The hotkey was pressed again while the run was in progress. */
  const handleCancel = (runId: number) => {
    if (active?.runId === runId) {
      active.controller.abort()
      active = null
    }
    notice(deps.t('selection.cancelled'))
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    const run = active
    active = null
    if (run) {
      run.controller.abort()
      void finishQuietly(run.runId)
    }
  }
  return { handleRun, handleCancel, dispose }
}

export { PENDING_OVERLAY_DELAY_MS } from './status-overlay-timing'
