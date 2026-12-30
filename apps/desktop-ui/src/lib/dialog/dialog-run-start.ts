import type { DialogSessionBreak } from './dialog-transcript'

/** A dialog session that began recording, as the dialog knows it then */
export interface DialogRunStartInput {
  startedAtMs: number
  /** The id of the divider this session gets */
  breakId: string
  /** The file the session records to, when it was asked for */
  recordingFile?: string
  /** The recording failed before the session ran */
  isRecordingFailedEarly: boolean
  isRecordingPartialEarly?: boolean
  /** The dividers of the dialog so far */
  sessionBreaks: readonly DialogSessionBreak[]
  /** Whether the dialog has recognized speech already */
  hasSegments: boolean
  /** The recordings of the dialog already marked incomplete */
  incompleteRecordingFiles: readonly string[]
}

/** What a session that began recording changes in its dialog */
export interface DialogRunStart {
  /** The first session of the dialog: a new history entry begins */
  isFirstRun: boolean
  sessionBreaks: DialogSessionBreak[]
  /** The recording that runs, shown while it does */
  activeRecording?: { file: string; startedAtMs: number }
  /** The recordings of the dialog marked incomplete, with this one if it is */
  incompleteRecordingFiles: string[]
}

/**
 * The divider a session adds to its dialog and the recording it shows. The
 * first session starts the dialog; a later one resumes it, unless it is the
 * first that records.
 */
export function planDialogRunStart(input: DialogRunStartInput): DialogRunStart {
  const { recordingFile } = input
  const isFirstRun = !input.hasSegments && input.sessionBreaks.length === 0
  const hasRecordedBefore = input.sessionBreaks.some((item) => item.isRecording)
  const sessionBreak: DialogSessionBreak = {
    id: input.breakId,
    timestampMs: input.startedAtMs,
    isRecording: Boolean(recordingFile),
    recordingFile,
    action:
      isFirstRun || (recordingFile && !hasRecordedBefore)
        ? 'started'
        : 'resumed',
  }
  const incompleteRecordingFiles = [...input.incompleteRecordingFiles]
  if (
    recordingFile &&
    (input.isRecordingFailedEarly || input.isRecordingPartialEarly) &&
    !incompleteRecordingFiles.includes(recordingFile)
  )
    incompleteRecordingFiles.push(recordingFile)
  return {
    isFirstRun,
    sessionBreaks: isFirstRun
      ? [sessionBreak]
      : [...input.sessionBreaks, sessionBreak],
    ...(recordingFile &&
      !input.isRecordingFailedEarly && {
        activeRecording: {
          file: recordingFile,
          startedAtMs: input.startedAtMs,
        },
      }),
    incompleteRecordingFiles,
  }
}
