import type {
  Dialog,
  DialogSegment as StoredDialogSegment,
  DialogSessionBreak as StoredDialogSessionBreak,
  DialogSource,
} from '@tyco/shared'

import type { DialogSegment, DialogSessionBreak } from './dialog-transcript'

/** How often a running dialog checkpoints to disk while it has new turns */
export const DIALOG_HISTORY_INTERVAL_MS = 15_000

export interface DialogHistorySnapshot {
  title: string
  translationTargetLanguage: string
  segments: readonly DialogSegment[]
  sessionBreaks: readonly DialogSessionBreak[]
  /**
   * Changes with every change of `segments` or `sessionBreaks`: compared
   * instead of the whole transcript. Absent: the transcript is compared.
   */
  revision?: number
}

export interface DialogHistoryDependencies {
  /** Saves the structured dialog to `dialogs/<id>.json` */
  save: (dialog: Dialog) => Promise<void>
  /** Current live state of the dialog; interim segments are excluded on save */
  getSnapshot: () => DialogHistorySnapshot
  reportError: (error: unknown) => void
  /**
   * The recording of the session got no saved dialog: the first write failed.
   * Called once a session.
   */
  onRecordingUnlinked?: () => void
  now?: () => number
  setInterval?: (callback: () => void, ms: number) => unknown
  clearInterval?: (handle: unknown) => void
  intervalMs?: number
}

export interface DialogHistorySessionInit {
  id: string
  startedAt: number
  source: DialogSource
  recordingFiles?: string[]
  incompleteRecordingFiles?: string[]
}

export interface DialogHistory {
  /** Ends the previous session, if any, and opens a new one */
  begin: (session: DialogHistorySessionInit) => Promise<void>
  /** Attaches an existing saved dialog so resuming or retrying updates it */
  load: (dialog: Dialog) => void
  /** Reopens the session `end` closed so resuming continues under the same id */
  resume: () => boolean
  /** Adds another recording file to the current session */
  addRecording: (
    file: string,
    options?: { isIncomplete?: boolean }
  ) => Promise<boolean>
  /** Writes the session when its content changed since the last write */
  checkpoint: () => Promise<boolean>
  /** A last checkpoint; the session stays closed until `begin` or `resume` */
  end: () => Promise<boolean>
  /** Who the dialog records, e.g. once the microphone is turned on */
  setSource: (source: DialogSource) => void
  /** Marks a recording as incomplete and checkpoints */
  markRecordingIncomplete: (file: string) => Promise<boolean>
  /** Forgets both the open and closed sessions (e.g. starting a new dialog) */
  pauseWrites: () => Promise<() => void>
  reset: () => void
  dispose: () => void
}

interface Session {
  id: string
  startedAt: number
  source: DialogSource
  recordingFiles: string[]
  incompleteRecordingFiles: string[]
  savedFingerprint?: string
  /** The write that waits its turn; it saves what is there once it runs */
  queued?: Promise<boolean>
  isSaved: boolean
  isUnlinkReported?: boolean
}

function withFile(files: readonly string[], file: string): string[] {
  return files.includes(file) ? [...files] : [...files, file]
}

function toStoredSegments(
  segments: readonly DialogSegment[]
): StoredDialogSegment[] {
  return segments
    .filter((segment) => segment.text.trim())
    .map((segment) => ({
      id: segment.id,
      side: segment.side,
      startMs: segment.startMs,
      endMs: segment.endMs,
      text: segment.text,
      ...((!segment.isFinal || segment.isIncomplete) && { isIncomplete: true }),
      ...(segment.translation !== undefined && {
        translation: segment.translation,
      }),
      translationState:
        segment.translationState === 'pending'
          ? 'interrupted'
          : segment.translationState,
    }))
}

function toStoredBreaks(
  breaks: readonly DialogSessionBreak[]
): StoredDialogSessionBreak[] {
  return breaks.map((item) => ({
    id: item.id,
    timestampMs: item.timestampMs,
    isRecording: item.isRecording,
    ...(item.recordingFile && { recordingFile: item.recordingFile }),
    ...(item.action && { action: item.action }),
    ...(item.audioGap && { audioGap: item.audioGap }),
  }))
}

interface FingerprintInput {
  id: string
  title: string
  startedAt: number
  source: DialogSource
  translationTargetLanguage: string
  recordingFiles: readonly string[]
  incompleteRecordingFiles: readonly string[]
}

/** What decides whether a write is needed, without `updatedAt` */
function computeFingerprint(
  input: FingerprintInput,
  transcript:
    | { revision: number }
    | {
        segments: readonly StoredDialogSegment[]
        sessionBreaks: readonly StoredDialogSessionBreak[]
      }
): string {
  return JSON.stringify({
    id: input.id,
    title: input.title,
    startedAt: input.startedAt,
    source: input.source,
    translationTargetLanguage: input.translationTargetLanguage,
    recordingFiles: input.recordingFiles,
    incompleteRecordingFiles: input.incompleteRecordingFiles,
    ...transcript,
  })
}

function snapshotFingerprint(
  target: Session,
  snapshot: DialogHistorySnapshot
): string {
  const input = {
    id: target.id,
    title: snapshot.title,
    startedAt: target.startedAt,
    source: target.source,
    translationTargetLanguage: snapshot.translationTargetLanguage,
    recordingFiles: target.recordingFiles,
    incompleteRecordingFiles: target.incompleteRecordingFiles,
  }
  return computeFingerprint(
    input,
    snapshot.revision !== undefined
      ? { revision: snapshot.revision }
      : {
          segments: toStoredSegments(snapshot.segments),
          sessionBreaks: toStoredBreaks(snapshot.sessionBreaks),
        }
  )
}

/**
 * Checkpoints a dialog session into `dialogs/<id>.json`. A session without
 * recognized text is saved only when it has a recording, so the recording stays
 * reachable.
 */
export function createDialogHistory(
  deps: DialogHistoryDependencies
): DialogHistory {
  const now = deps.now ?? (() => Date.now())
  const startInterval =
    deps.setInterval ??
    ((callback: () => void, ms: number) => globalThis.setInterval(callback, ms))
  const stopInterval =
    deps.clearInterval ??
    ((handle: unknown) =>
      globalThis.clearInterval(handle as ReturnType<typeof setInterval>))
  let session: Session | undefined
  let closed: Session | undefined
  let timer: unknown
  let pending: Promise<boolean> = Promise.resolve(true)
  let generation = 0
  let pausedWriteCount = 0

  const stopTimer = () => {
    if (timer === undefined) return
    stopInterval(timer)
    timer = undefined
  }

  const startTimer = (current: Session) => {
    timer = startInterval(() => {
      if (!current.queued) void write(current)
    }, deps.intervalMs ?? DIALOG_HISTORY_INTERVAL_MS)
  }

  const reportUnlinked = (target: Session) => {
    if (target.isSaved || target.isUnlinkReported) return
    if (target.recordingFiles.length === 0) return
    target.isUnlinkReported = true
    deps.onRecordingUnlinked?.()
  }

  const toPayload = (
    target: Session,
    snapshot: DialogHistorySnapshot
  ): Dialog | undefined => {
    const segments = toStoredSegments(snapshot.segments)
    if (
      segments.length === 0 &&
      target.recordingFiles.length === 0 &&
      !snapshot.sessionBreaks.some((item) => item.audioGap)
    )
      return undefined
    return {
      id: target.id,
      title: snapshot.title,
      startedAt: target.startedAt,
      updatedAt: now(),
      source: target.source,
      translationTargetLanguage: snapshot.translationTargetLanguage,
      segments,
      sessionBreaks: toStoredBreaks(snapshot.sessionBreaks),
      recordingFiles: [...target.recordingFiles],
      incompleteRecordingFiles: [...target.incompleteRecordingFiles],
    }
  }

  const hasContent = (target: Session, snapshot: DialogHistorySnapshot) =>
    target.recordingFiles.length > 0 ||
    snapshot.sessionBreaks.some((item) => item.audioGap) ||
    snapshot.segments.some((segment) => segment.text.trim())

  const write = (target: Session | undefined): Promise<boolean> => {
    if (!target || pausedWriteCount > 0) return Promise.resolve(true)
    // one write waits at a time: it takes what is there when it runs, so a
    // title renamed or a turn added meanwhile is not overwritten by an older one
    if (target.queued) return target.queued
    const snapshot = deps.getSnapshot()
    if (
      !hasContent(target, snapshot) ||
      snapshotFingerprint(target, snapshot) === target.savedFingerprint
    )
      return Promise.resolve(true)

    const writeGeneration = generation
    const run: Promise<boolean> = pending.then(async () => {
      if (target.queued === run) target.queued = undefined
      if (writeGeneration !== generation) return true
      const latest = deps.getSnapshot()
      const fingerprint = snapshotFingerprint(target, latest)
      if (fingerprint === target.savedFingerprint) return true
      const payload = toPayload(target, latest)
      if (!payload) return true
      try {
        await deps.save(payload)
        target.isSaved = true
        target.savedFingerprint = fingerprint
        return true
      } catch (error) {
        deps.reportError(error)
        reportUnlinked(target)
        return false
      }
    })
    target.queued = run
    pending = run
    return run
  }

  return {
    async begin(init) {
      generation += 1
      stopTimer()
      closed = undefined
      const next: Session = {
        id: init.id,
        startedAt: init.startedAt,
        source: init.source,
        recordingFiles: [...(init.recordingFiles ?? [])],
        incompleteRecordingFiles: [...(init.incompleteRecordingFiles ?? [])],
        isSaved: false,
      }
      session = next
      if (next.recordingFiles.length > 0) await write(next)
      if (session !== next) return
      startTimer(next)
    },
    load(dialog) {
      generation += 1
      stopTimer()
      session = undefined
      const loaded: Session = {
        id: dialog.id,
        startedAt: dialog.startedAt,
        source: dialog.source,
        recordingFiles: [...(dialog.recordingFiles ?? [])],
        incompleteRecordingFiles: [...(dialog.incompleteRecordingFiles ?? [])],
        isSaved: true,
      }
      // the live state is the loaded dialog: it is saved as it is
      const snapshot = deps.getSnapshot()
      loaded.savedFingerprint =
        snapshot.revision !== undefined
          ? snapshotFingerprint(loaded, snapshot)
          : computeFingerprint(
              {
                ...loaded,
                title: dialog.title,
                translationTargetLanguage: dialog.translationTargetLanguage,
              },
              {
                segments: toStoredSegments(
                  dialog.segments.map((segment) => ({
                    ...segment,
                    isFinal: true,
                  }))
                ),
                sessionBreaks: toStoredBreaks(dialog.sessionBreaks ?? []),
              }
            )
      closed = loaded
    },
    resume() {
      if (session || !closed) return false
      session = closed
      closed = undefined
      startTimer(session)
      return true
    },
    async addRecording(file, options) {
      const target = session ?? closed
      if (!target) return true
      target.recordingFiles = withFile(target.recordingFiles, file)
      if (options?.isIncomplete) {
        target.incompleteRecordingFiles = withFile(
          target.incompleteRecordingFiles,
          file
        )
      }
      return write(target)
    },
    checkpoint() {
      return write(session ?? closed)
    },
    async end() {
      stopTimer()
      const current = session
      session = undefined
      if (current) closed = current
      return write(current ?? closed)
    },
    setSource(source) {
      const target = session ?? closed
      if (target) target.source = source
    },
    async markRecordingIncomplete(file) {
      const target = session ?? closed
      if (!target) return true
      target.incompleteRecordingFiles = withFile(
        target.incompleteRecordingFiles,
        file
      )
      return write(target)
    },
    async pauseWrites() {
      pausedWriteCount += 1
      await pending
      let resumed = false
      return () => {
        if (resumed) return
        resumed = true
        pausedWriteCount = Math.max(0, pausedWriteCount - 1)
      }
    },
    reset() {
      generation += 1
      stopTimer()
      session = undefined
      closed = undefined
    },
    dispose() {
      generation += 1
      stopTimer()
      session = undefined
      closed = undefined
    },
  }
}
