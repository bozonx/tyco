import type {
  EditorHistoryFailureKind,
  EditorHistoryItem,
  EditorHistoryOperation,
} from '@tyco/shared'

export interface EditorHistoryMeta {
  icon: string
  labelKey: string
}

/** How an entry is shown: an AI entry leads with its result. */
export interface EditorHistoryView extends EditorHistoryMeta {
  text: string
  /** The text the AI was given, shown on demand under the result. */
  original?: { labelKey: string; text: string }
  /** The AI result was inserted into a window or copied. */
  isResultApplied: boolean
}

const OPERATION_ICONS: Record<EditorHistoryOperation, string> = {
  aiTask: 'mdi:robot-outline',
  translation: 'mdi:translate',
  correction: 'mdi:spellcheck',
  styling: 'mdi:palette-outline',
  transformation: 'mdi:swap-horizontal',
  voiceCorrection: 'mdi:microphone-outline',
}

/** Label of an entry that holds the AI result. */
const RESULT_LABELS: Record<EditorHistoryOperation, string> = {
  aiTask: 'history.kindAiTask',
  translation: 'history.kindTranslate',
  correction: 'history.kindCorrection',
  styling: 'history.kindStyling',
  transformation: 'history.kindTransformation',
  voiceCorrection: 'history.kindVoiceInput',
}

/** Label of a source the AI produced nothing from (failed or cancelled). */
const SOURCE_LABELS: Record<EditorHistoryOperation, string> = {
  aiTask: 'history.kindBeforeAiTask',
  translation: 'history.kindBeforeTranslate',
  correction: 'history.kindBeforeCorrection',
  styling: 'history.kindBeforeStyling',
  transformation: 'history.kindBeforeTransformation',
  voiceCorrection: 'history.kindVoiceTranscript',
}

/** Icon and label that tell the user why the text is in the history. */
export function getEditorHistoryMeta(
  item: Pick<EditorHistoryItem, 'kind' | 'operation' | 'result'> &
    Partial<Pick<EditorHistoryItem, 'origin' | 'instruction'>>
): EditorHistoryMeta {
  if (item.origin === 'quietRun')
    return { icon: 'mdi:play-circle-outline', labelKey: 'history.kindQuietRun' }
  if (item.origin === 'plugin')
    return { icon: 'mdi:puzzle-outline', labelKey: 'history.kindPlugin' }
  if (item.origin === 'externalRun' || item.origin === 'commandRun')
    return {
      icon: 'mdi:play-circle-outline',
      labelKey:
        item.origin === 'externalRun'
          ? 'history.kindExternalRun'
          : 'history.kindCommandRun',
    }

  if (item.kind === 'output') {
    // the conversation itself is kept with the chats
    return item.origin === 'quickAiRequest'
      ? { icon: 'mdi:auto-fix', labelKey: 'history.kindQuickAiRequestOutput' }
      : { icon: 'mdi:application-export', labelKey: 'history.kindOutput' }
  }

  if (item.kind === 'draft') {
    if (item.origin === 'editor')
      return { icon: 'mdi:pencil-outline', labelKey: 'history.kindEditor' }
    return item.instruction?.inputKind === 'voice'
      ? { icon: 'mdi:microphone', labelKey: 'commands.badgeVoice' }
      : { icon: 'mdi:pencil-outline', labelKey: 'history.kindDraft' }
  }

  if (item.kind === 'transcript') {
    return item.origin === 'listen'
      ? { icon: 'mdi:volume-high', labelKey: 'history.kindListen' }
      : { icon: 'mdi:microphone-outline', labelKey: 'history.kindVoiceInput' }
  }

  if (!item.operation) {
    return item.instruction?.inputKind === 'voice'
      ? { icon: 'mdi:microphone', labelKey: 'commands.badgeVoice' }
      : { icon: 'mdi:history', labelKey: 'history.kindSource' }
  }

  return {
    icon: OPERATION_ICONS[item.operation],
    labelKey: (item.result ? RESULT_LABELS : SOURCE_LABELS)[item.operation],
  }
}

export function getEditorHistoryView(
  item: Pick<EditorHistoryItem, 'kind' | 'operation' | 'result' | 'text'> &
    Partial<
      Pick<EditorHistoryItem, 'isResultApplied' | 'origin' | 'instruction'>
    >
): EditorHistoryView {
  const meta = getEditorHistoryMeta(item)

  if (item.kind !== 'source' || !item.result) {
    return { ...meta, text: item.text, isResultApplied: !!item.isResultApplied }
  }

  const hasDistinctOriginal =
    Boolean(item.text.trim()) && item.text.trim() !== item.result.trim()

  return {
    ...meta,
    text: item.result,
    ...(hasDistinctOriginal && {
      original: {
        labelKey:
          item.operation === 'voiceCorrection'
            ? 'history.originalTranscript'
            : 'history.original',
        text: item.text,
      },
    }),
    isResultApplied: !!item.isResultApplied,
  }
}

export type HistoryNoteTone = 'success' | 'error' | 'muted'

export interface EditorHistoryNote {
  labelKey: string
  tone: HistoryNoteTone
  icon?: string
  /** The error the user was shown when the AI operation failed */
  detail?: string
}

const FAILURE_LABELS: Record<EditorHistoryFailureKind, string> = {
  error: 'history.requestFailed',
  timeout: 'history.requestTimedOut',
  cancelled: 'history.requestCancelled',
}

/**
 * Note and status indicator for an entry. Normally sent items have no
 * badge/checkmark. Failed or interrupted items are marked in red.
 */
export function getEditorHistoryNote(
  item: Pick<EditorHistoryItem, 'kind' | 'operation' | 'result'> &
    Partial<Pick<EditorHistoryItem, 'isResultApplied' | 'failure' | 'origin'>>
): EditorHistoryNote | undefined {
  if (item.kind === 'output') return undefined

  // a failed operation stays marked even when its text was used as it was
  if (item.kind === 'source' && item.failure) {
    return {
      labelKey: FAILURE_LABELS[item.failure.kind],
      tone: 'error',
      icon:
        item.failure.kind === 'cancelled'
          ? 'mdi:cancel'
          : 'mdi:alert-circle-outline',
      ...(item.failure.message && { detail: item.failure.message }),
    }
  }

  if (
    item.isResultApplied ||
    item.origin === 'commandRun' ||
    item.origin === 'externalRun' ||
    item.origin === 'quietRun'
  )
    return undefined

  if (item.kind === 'draft') {
    if (item.origin === 'editor') return undefined
    return {
      labelKey: 'history.interrupted',
      tone: 'error',
      icon: 'mdi:alert-circle-outline',
    }
  }

  if (item.kind === 'source') {
    if (!item.result) {
      return {
        labelKey:
          item.operation === 'voiceCorrection'
            ? 'history.interrupted'
            : 'history.requestFailed',
        tone: 'error',
        icon: 'mdi:alert-circle-outline',
      }
    }
  }

  return undefined
}
