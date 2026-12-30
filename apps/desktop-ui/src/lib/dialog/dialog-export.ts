import {
  buildDialogTurns,
  turnText,
  turnTranslation,
  type DialogSegment,
  type DialogSessionBreak,
  type DialogSide,
} from './dialog-transcript'

export interface DialogExportOptions {
  includeTranslation: boolean
  /** The localized names of the sides and of the translation line */
  labels: Record<DialogSide, string> & {
    translation: string
    audioSkipped?: string
    interrupted?: string
    sessionResumed?: string
    sessionResumedRecording?: string
    sessionStartedListening?: string
    sessionStartedRecording?: string
    sessionResumedListening?: string
  }
  /** Breaks between resumed sessions */
  breaks?: readonly DialogSessionBreak[]
  /**
   * How the start of a turn is written; by default the clock time, with the
   * date when the dialog spans several days
   */
  formatTime?: (startMs: number) => string
}

/** The local time of day a turn began, `hh:mm:ss` */
export function formatDialogClock(epochMs: number): string {
  const date = new Date(epochMs)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** The local date and time a turn began, `YYYY-MM-DD hh:mm:ss` */
export function formatDialogDateTime(epochMs: number): string {
  const date = new Date(epochMs)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${formatDialogClock(epochMs)}`
}

function localDay(epochMs: number): string {
  const date = new Date(epochMs)
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}

/**
 * The transcript as text, a block per turn: when, who and what was said, then
 * optionally its translation, indented under it. The guesses the providers
 * still revise are left out.
 */
export function exportDialogTranscript(
  segments: readonly DialogSegment[],
  options: DialogExportOptions
): string {
  const turns = buildDialogTurns(
    segments.filter((segment) => segment.isFinal),
    undefined,
    options.breaks
  )
  const days = new Set(
    [
      ...turns.map((turn) => turn.startMs),
      ...(options.breaks ?? []).flatMap((item) =>
        item.audioGap
          ? [item.timestampMs, item.audioGap.endMs]
          : [item.timestampMs]
      ),
    ].map(localDay)
  )
  const formatTime =
    options.formatTime ??
    (days.size > 1 ? formatDialogDateTime : formatDialogClock)
  type ExportItem =
    | { type: 'turn'; timestampMs: number; lines: string[] }
    | { type: 'break'; timestampMs: number; text: string }

  const items: ExportItem[] = []
  for (const turn of turns) {
    const text = turnText(turn)
    if (!text) continue
    const prefix = `[${formatTime(turn.startMs)}] `
    const lines = [`${prefix}${options.labels[turn.side]}: ${text}`]
    const translation = turnTranslation(turn)
    if (options.includeTranslation && translation)
      lines.push(
        `${' '.repeat(prefix.length)}${options.labels.translation}: ${translation}`
      )
    items.push({ type: 'turn', timestampMs: turn.startMs, lines })
  }

  if (options.breaks) {
    const effectiveBreaks = options.breaks.map((b, index) => {
      if (
        index === 0 &&
        !b.audioGap &&
        turns.length > 0 &&
        b.timestampMs > turns[0].startMs
      ) {
        return { ...b, timestampMs: turns[0].startMs }
      }
      return b
    })
    for (const b of effectiveBreaks) {
      if (b.audioGap) {
        const gap = b.audioGap
        const label = gap.isUnconfirmed
          ? (options.labels.interrupted ?? 'Recognition interrupted')
          : (options.labels.audioSkipped ??
            'Some audio is missing from the transcript.')
        items.push({
          type: 'break',
          timestampMs: b.timestampMs,
          text: `--- ${options.labels[gap.side]} · ${label} · ${formatTime(b.timestampMs)} – ${formatTime(gap.endMs)} ---`,
        })
        continue
      }
      const label =
        b.action === 'started'
          ? b.isRecording
            ? (options.labels.sessionStartedRecording ?? 'Recording started')
            : (options.labels.sessionStartedListening ?? 'Listening started')
          : b.isRecording
            ? (options.labels.sessionResumedRecording ?? 'Recording resumed')
            : (options.labels.sessionResumedListening ??
              options.labels.sessionResumed ??
              'Listening resumed')
      items.push({
        type: 'break',
        timestampMs: b.timestampMs,
        text: `--- ${label} · ${formatTime(b.timestampMs)} ---`,
      })
    }
  }

  items.sort((a, b) => {
    if (a.timestampMs !== b.timestampMs) {
      return a.timestampMs - b.timestampMs
    }
    if (a.type === 'break' && b.type !== 'break') return -1
    if (a.type !== 'break' && b.type === 'break') return 1
    return 0
  })
  return items
    .map((item) => (item.type === 'turn' ? item.lines.join('\n') : item.text))
    .join('\n')
}
