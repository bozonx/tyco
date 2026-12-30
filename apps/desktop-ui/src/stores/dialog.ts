import { isDialogAvailable } from '../lib/app/development-features'
import {
  DESKTOP_EVENTS,
  type Dialog,
  type DialogConfig,
  type DialogSource,
} from '@tyco/shared'
import { defineStore } from 'pinia'
import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue'

import { desktopClient } from '../lib/desktop/client'
import { exportDialogTranscript } from '../lib/dialog/dialog-export'
import { createDialogHistory } from '../lib/dialog/dialog-history'
import { isDialogHistoryEnabled } from '../lib/dialog/dialog-history-storage'
import { createDialogId } from '../lib/dialog/dialog-id'
import {
  createDialogTurnSelection,
  formatSelectedTurns,
} from '../lib/dialog/dialog-selection'
import {
  createDialogSession,
  type DialogChannelStatus,
  type DialogSessionStatus,
} from '../lib/dialog/dialog-session'
import { planDialogRunStart } from '../lib/dialog/dialog-run-start'
import { resolveDialogStt, type DialogStt } from '../lib/dialog/dialog-stt'
import { dialogRemoteLanguage } from '../lib/dialog/dialog-languages'
import { buildSubtitlesView } from '../lib/dialog/dialog-subtitles'
import {
  appendDialogAudioGap,
  buildDialogFeedItems,
  buildDialogTurns,
  createDialogTranscript,
  turnText,
  turnTranslation,
  type DialogFeedItem,
  type DialogSegment,
  type DialogSessionBreak,
  type DialogSide,
  type DialogTurn,
} from '../lib/dialog/dialog-transcript'
import { createDialogTranslationQueue } from '../lib/dialog/dialog-translation'
import { translate } from '../lib/i18n'
import { LlmError } from '../lib/llm/llm-client'
import { normalizeLlmConfig, taskModel } from '../lib/llm/llm-config'
import { clientLogger } from '../lib/logger'
import { createTauriTransport, tauriNetIpc } from '../lib/net/tauri-net'
import {
  asDictationError,
  describeDictationError,
  isSettingsFixableDictationError,
} from '../lib/stt/dictation-error'
import { resolveBillingBaseUrl } from '../lib/stt/billing-stt-models'
import { activeSttProtocol } from '../lib/stt/stt-config'
import { createSttClient } from '../lib/stt/stt-client'
import { createVoiceCaptureControl } from '../lib/stt/voice-capture'
import { appNavigation } from '../navigation'
import { translationErrorKey } from '../lib/translation/translation-errors'
import { isSameTranslationLanguage } from '../lib/translation/translation-languages'
import { useChatInputStore } from './chat-input'
import { useDesktopStore } from './desktop'
import { useDialogHistoryStore } from './dialog-history'
import { useDialogStatusStore } from './dialog-status'
import { useHistoryStore } from './history'
import { useIpcStore } from './ipc'
import { useSecretsStore } from './secrets'
import { useToastStore } from './toast'
import { useTranslationStore } from './translation'
import { useVisibleWorkStore } from './visible-work'

const DEFAULT_DIALOG_CONFIG: DialogConfig = {
  isEnabled: false,
  source: 'microphoneAndSystem',
  history: { storage: 'disk' },
  translationTargetLanguage: '',
  isTranslationOnly: false,
  isRecordingMixedDown: false,
  isRecordingProcessed: true,
  selectionIncludeMe: true,
  selectionUseTranslation: false,
  isHistoryOpen: false,
}

/**
 * How long finished translations wait to be saved together, once the dialog
 * stopped and its translations still come in
 */
const TRANSLATION_SAVE_DELAY_MS = 1_000

/** The recording of the running session */
export interface DialogRecordingState {
  /** The file name inside `dialogs/recordings/<dialogId>/` */
  file: string
  /** Unix time in milliseconds */
  startedAtMs: number
}

/**
 * The dialog: a long transcription of a call that runs in the background until
 * it is stopped, whatever tab the main window shows. Each conversation has its
 * own id (`dialogs/<id>.json`) and its own audio folder
 * (`dialogs/recordings/<id>/`) and can be reopened from history.
 */
export const useDialogStore = defineStore('dialog', () => {
  const desktopStore = useDesktopStore()
  const secretsStore = useSecretsStore()
  const historyStore = useHistoryStore()
  const dialogHistoryStore = useDialogHistoryStore()
  const translationStore = useTranslationStore()

  const config = computed<DialogConfig>(() => ({
    ...DEFAULT_DIALOG_CONFIG,
    ...desktopStore.userConfig?.dialog,
    history: {
      ...DEFAULT_DIALOG_CONFIG.history,
      ...desktopStore.userConfig?.dialog?.history,
    },
  }))
  const isEnabled = computed(() => isDialogAvailable(desktopStore.userConfig))
  /** New dialogs are kept on disk, not only until the app quits */
  const isHistoryOnDisk = computed(() =>
    isDialogHistoryEnabled(desktopStore.userConfig)
  )
  /** The model that translates the other side; none: nothing is translated */
  const translationModel = computed(() =>
    taskModel(
      normalizeLlmConfig(desktopStore.userConfig?.llm),
      'dialogTranslation'
    )
  )
  const status = ref<DialogSessionStatus>('idle')
  const isFinishingHistory = ref(false)
  let finishingHistory: Promise<boolean> | undefined
  const isPreparing = ref(false)
  const isMicrophoneSwitching = ref(false)
  const translationErrors = reactive<Record<string, string>>({})
  const channelStatus = reactive<
    Partial<Record<DialogSide, DialogChannelStatus>>
  >({})
  const levels = reactive<Record<DialogSide, number>>({ me: 0, remote: 0 })
  const segments = shallowRef<readonly DialogSegment[]>([])
  const sessionBreaks = ref<DialogSessionBreak[]>([])
  const errorText = ref('')
  /** `warning`: the dialog goes on, e.g. some audio was skipped */
  const errorKind = ref<'error' | 'warning'>('error')
  const canFixInSettings = ref(false)
  /** Whether the subtitles window is shown, with the main window minimized */
  const isSubtitlesShown = ref(false)
  /** The id of the current or loaded dialog; null on a clean slate */
  const currentDialogId = ref<string | null>(null)
  /** Optional custom title of the current or loaded dialog */
  const currentDialogTitle = ref('')
  /** Source of the current or loaded dialog (falls back to config when empty) */
  const currentDialogSource = ref<DialogSource | null>(null)
  /** Translation language of a loaded dialog (falls back to config when empty) */
  const currentTranslationLanguage = ref<string | null>(null)
  /**
   * The language the other side was said to speak when the session started;
   * none: detected (a dialog from history does not keep it)
   */
  const sessionRemoteLanguage = ref<string>()
  /** Recordings of the current dialog that stopped early */
  const incompleteRecordingFiles = ref<string[]>([])
  /** Whether each recording file of the current dialog exists on disk */
  const recordingExists = ref<Record<string, boolean>>({})
  /** Whether the history sidebar panel is open in DialogView */
  const isHistoryOpen = computed({
    get: () => config.value.isHistoryOpen ?? false,
    set: (value: boolean) => {
      void updateConfig({ isHistoryOpen: value })
    },
  })
  /** Whether the in-page search bar is open */
  const isSearchOpen = ref(false)
  const toggleSearch = () => {
    isSearchOpen.value = !isSearchOpen.value
  }
  const openSearch = () => {
    isSearchOpen.value = true
  }
  const closeSearch = () => {
    isSearchOpen.value = false
  }
  /** Whether the running dialog records the microphone too */
  const hasMicrophone = ref(config.value.source === 'microphoneAndSystem')
  /**
   * Whether the active capture actually opened a microphone channel (false on
   * mono fallback)
   */
  const hasMicrophoneCapture = ref(true)
  /** The file the running session is recorded to; none: not recorded */
  const recording = ref<DialogRecordingState>()
  /** Whether the next session run will be recorded to an audio file */
  const isRecordEnabled = ref(false)

  const effectiveSource = computed<DialogSource>(
    () => currentDialogSource.value ?? config.value.source
  )
  const effectiveTranslationLanguage = computed<string>(
    () =>
      currentTranslationLanguage.value ?? config.value.translationTargetLanguage
  )
  /** The language the other side speaks, when the user named it */
  const effectiveRemoteLanguage = computed<string | undefined>(() =>
    currentTranslationLanguage.value === null
      ? dialogRemoteLanguage(
          activeSttProtocol(desktopStore.userConfig?.stt),
          config.value.remoteLanguage
        )
      : sessionRemoteLanguage.value
  )
  /** The other side already speaks the translation language */
  const isTranslationIntoSameLanguage = computed(() =>
    isSameTranslationLanguage(
      effectiveRemoteLanguage.value,
      effectiveTranslationLanguage.value
    )
  )
  /**
   * The language the other side is translated into; empty when nothing is:
   * without a model, or into the language already spoken
   */
  const activeTranslationLanguage = computed(() =>
    translationModel.value && !isTranslationIntoSameLanguage.value
      ? effectiveTranslationLanguage.value
      : ''
  )
  const hasContent = computed(
    () => segments.value.length > 0 || sessionBreaks.value.length > 0
  )

  const turns = computed<DialogTurn[]>((previous) =>
    buildDialogTurns(segments.value, undefined, sessionBreaks.value, {
      ordered: true,
      previous,
    })
  )
  const feedItems = computed<DialogFeedItem[]>(() =>
    buildDialogFeedItems(turns.value, sessionBreaks.value)
  )

  const selectionIncludeMe = computed({
    get: () => config.value.selectionIncludeMe ?? true,
    set: (value: boolean) => {
      void updateConfig({ selectionIncludeMe: value })
    },
  })

  const selectionUseTranslation = computed({
    get: () => config.value.selectionUseTranslation ?? false,
    set: (value: boolean) => {
      void updateConfig({ selectionUseTranslation: value })
    },
  })

  const selection = createDialogTurnSelection({
    turns,
    includeMe: () => selectionIncludeMe.value,
  })
  const {
    selectedTurnIds,
    selectionAnchorId,
    hasSelection,
    selectedTurns,
    activeSelectedTurns,
    selectedCount,
    activeSelectedCount,
    toggleTurnSelection,
    toggleSingleTurn,
    selectRangeUpToTurn,
    clearSelection,
    setSelectedTurnIds,
  } = selection

  async function copyTurnText(turnId: string) {
    const turn = turns.value.find((t) => t.id === turnId)
    if (!turn) return
    const text = turnText(turn)
    if (!text) return
    const result = await useIpcStore().callOrNotify('copy_text', { text })
    if (result.success) useToastStore().toastKey('common.copied', 'success')
  }

  async function copyTurnTranslation(turnId: string) {
    const turn = turns.value.find((t) => t.id === turnId)
    if (!turn) return
    const text = turnTranslation(turn)
    if (!text) return
    const result = await useIpcStore().callOrNotify('copy_text', { text })
    if (result.success) useToastStore().toastKey('common.copied', 'success')
  }

  // Drop stale selection IDs if a draft turn disappears
  watch(turns, (nextTurns) => selection.pruneSelection(nextTurns))
  const isActive = computed(
    () => status.value === 'starting' || status.value === 'running'
  )
  const areLanguagesLocked = computed(
    () => isPreparing.value || isActive.value || status.value === 'stopping'
  )
  const startsNewDialogForLanguage = computed(
    () =>
      hasContent.value &&
      currentTranslationLanguage.value !== null &&
      currentTranslationLanguage.value !==
        config.value.translationTargetLanguage
  )
  const dialogStatus = useDialogStatusStore()
  watch(
    isActive,
    (next) => {
      dialogStatus.isActive = next
    },
    { immediate: true }
  )
  watch(
    () => Boolean(recording.value),
    (isRecording) => {
      dialogStatus.isRecording = isRecording
      void useIpcStore()
        .call('set_tray_recording', {
          isRecording,
          tooltipLabel: isRecording
            ? translate('tray.recordingTooltip')
            : translate('tray.tooltip'),
        })
        .catch((error: unknown) =>
          clientLogger.warn(
            `Could not update tray recording state: ${String(error)}`,
            'dialog'
          )
        )
    },
    { immediate: true }
  )

  /** Changes with the transcript: the history compares it, not the turns */
  let transcriptRevision = 0
  watch(
    sessionBreaks,
    () => {
      transcriptRevision += 1
    },
    { deep: true, flush: 'sync' }
  )

  let nextSegmentId = 0
  let nextBreakId = 0
  const advanceSegmentCounter = (loaded: readonly { id: string }[]) => {
    for (const item of loaded) {
      const match = /^segment-(\d+)$/.exec(item.id)
      if (match) {
        const numericId = Number(match[1])
        if (numericId > nextSegmentId) nextSegmentId = numericId
      }
    }
  }
  const transcript = createDialogTranscript({
    createId: () => `segment-${(nextSegmentId += 1)}`,
    onChange: (next) => {
      transcriptRevision += 1
      segments.value = next
    },
  })

  // a live call is translated a line at a time, with the lines before it as
  // context, which only a model reads; a review pass would double the delay
  const translationClient = translationStore.createClient({
    task: 'dialogTranslation',
    overrides: { provider: 'llm', qualityGate: 'off' },
  })
  let translationSaveTimer: ReturnType<typeof setTimeout> | undefined
  /** Saves the translations that finish after the dialog stopped, together */
  const scheduleTranslationSave = () => {
    if (translationSaveTimer) return
    translationSaveTimer = setTimeout(() => {
      translationSaveTimer = undefined
      if (!isActive.value && !isFinishingHistory.value)
        void dialogHistory.checkpoint()
    }, TRANSLATION_SAVE_DELAY_MS)
  }
  const translationQueue = createDialogTranslationQueue({
    // nothing is queued without a model, or into the language already spoken
    targetLanguage: () => activeTranslationLanguage.value,
    getSegments: () => segments.value,
    translate: async ({ text, targetLanguage, context, signal }) => {
      if (!translationModel.value)
        throw new LlmError(
          'no_model',
          'No dialog translation model is configured'
        )
      const sourceLanguage = effectiveRemoteLanguage.value
      const result = await translationClient.translate(text, {
        targetLanguage,
        ...(sourceLanguage ? { sourceLanguage } : {}),
        signal,
        instructions: [
          'The source text is what the other side of a live call said, recognized from speech.',
          'The dialog_context block contains earlier lines for context only. Translate only source_text.',
        ].join('\n'),
        rules: desktopStore.userConfig.llm?.tasks.dialogTranslation?.rule,
        dialogContext: context
          .map(
            (line) =>
              `- ${line.side === 'me' ? 'Me' : 'Other side'}: ${line.text.slice(-500)}`
          )
          .join('\n'),
      })
      // an answer in the target language comes back as it was said: that is
      // its translation, not a failure
      const problem = result.quality.remainingProblems.find(
        ({ code }) =>
          code === 'foreign_script' ||
          code === 'looping' ||
          code === 'empty_output'
      )
      if (problem) throw new LlmError('invalid_output', problem.code)
      return result.text
    },
    onUpdate: (id, patch) => {
      if (
        patch.translationState !== 'failed' &&
        patch.translationState !== 'interrupted'
      )
        delete translationErrors[id]
      transcript.update(id, patch)
      if (
        !isActive.value &&
        !isFinishingHistory.value &&
        (patch.translationState === 'complete' ||
          patch.translationState === 'failed' ||
          patch.translationState === 'interrupted')
      ) {
        scheduleTranslationSave()
      }
    },
    onSkipped: ({ id }) => {
      translationErrors[id] = 'dialog.translationSkipped'
    },
    onFailure: (failed, error) => {
      clientLogger.warn(
        `Could not translate a dialog segment: ${String(error)}`,
        'dialog'
      )
      const key =
        error instanceof DOMException && error.name === 'TimeoutError'
          ? 'llmErrors.timeout'
          : translationErrorKey(error)
      for (const { id } of failed) translationErrors[id] = key
    },
  })

  const capture = createVoiceCaptureControl(tauriNetIpc)
  const stt = createSttClient({ transport: createTauriTransport(tauriNetIpc) })
  let activeStt: DialogStt | undefined
  let sttSetupError: unknown
  /** Whether the next capture is asked to record to a file */
  let isRecordingRequested = false
  let recordingFile: string | undefined
  /** The recording stopped before the session ran: its entry says so */
  let isRecordingFailedEarly = false
  let isRecordingPartialEarly = false
  /** The history entry of the session names `recordingFile` */
  let isRecordingLinked = false
  /**
   * The microphone failed while the user wanted it: it is turned back on when
   * it records again. Its notice is cleared then too.
   */
  let isMicrophoneLost = false
  let microphoneLostText = ''
  let captureGeneration = 0
  /**
   * When the running session began recording: the segments are on the clock, so
   * the turns of several sessions without a clear stay in order
   */
  let sessionStartedAtMs = 0

  const showError = (error: unknown) => {
    errorText.value = describeDictationError(error, translate)
    errorKind.value = 'error'
    canFixInSettings.value = isSettingsFixableDictationError(error)
  }
  const showNotice = (text: string, kind: 'error' | 'warning') => {
    errorText.value = text
    errorKind.value = kind
    canFixInSettings.value = false
  }
  function dismissError() {
    errorText.value = ''
    canFixInSettings.value = false
  }
  /** What a channel that keeps reconnecting showed, cleared once it hears */
  const channelTroubleText: Partial<Record<DialogSide, string>> = {}

  let recordingCheckGeneration = 0

  async function refreshRecordingExists() {
    const generation = ++recordingCheckGeneration
    const dialogId = currentDialogId.value
    const files = sessionBreaks.value
      .map((item) => item.recordingFile)
      .filter((file): file is string => Boolean(file))
    if (!dialogId || files.length === 0) {
      recordingExists.value = {}
      return
    }
    const result = await useIpcStore().call('check_dialog_recordings', {
      dialogId,
      files,
    })
    if (!result.success || !result.result) return
    if (
      generation !== recordingCheckGeneration ||
      currentDialogId.value !== dialogId
    )
      return
    const next: Record<string, boolean> = {}
    files.forEach((file, index) => {
      next[file] = result.result?.[index] ?? false
    })
    if (
      files.some((file) => recordingExists.value[file] !== next[file]) ||
      Object.keys(recordingExists.value).length !== Object.keys(next).length
    ) {
      recordingExists.value = next
    }
  }

  function markActiveRecordingIncomplete() {
    if (
      !recordingFile ||
      incompleteRecordingFiles.value.includes(recordingFile)
    )
      return
    incompleteRecordingFiles.value = [
      ...incompleteRecordingFiles.value,
      recordingFile,
    ]
    if (isRecordingLinked)
      void dialogHistory.markRecordingIncomplete(recordingFile)
    else isRecordingPartialEarly = true
  }

  const session = createDialogSession({
    capture: {
      start: async (source, isMicrophoneMuted) => {
        const dialogId = currentDialogId.value ?? undefined
        const generation = ++captureGeneration
        const isCurrentCapture = () =>
          generation === captureGeneration && dialogId === currentDialogId.value
        const started = await capture.start(
          source,
          {
            onMicrophoneFailed: (message) => {
              if (!isCurrentCapture()) return
              isMicrophoneLost = true
              applyMicrophoneState(false)
              showError(asDictationError('microphoneLost', new Error(message)))
              microphoneLostText = errorText.value
            },
            onMicrophoneRestored: () => {
              // back by itself only when it was lost, never against the
              // user's own choice
              if (!isCurrentCapture() || !isMicrophoneLost) return
              isMicrophoneLost = false
              applyMicrophoneState(true)
              if (errorText.value === microphoneLostText) errorText.value = ''
            },
            onInputSilent: () => {
              if (!isCurrentCapture()) return
              useToastStore().toastKey('toast.microphoneSilent', 'warn')
            },
            onPlaybackPartial: () => {
              if (!isCurrentCapture()) return
              markActiveRecordingIncomplete()
              if (!recordingFile) isRecordingPartialEarly = true
              if (!errorText.value)
                showNotice(translate('dialog.audioSkipped'), 'warning')
            },
            onRecordingGap: () => {
              if (!isCurrentCapture()) return
              markActiveRecordingIncomplete()
              if (!recordingFile) isRecordingPartialEarly = true
              if (!errorText.value)
                showNotice(translate('history.recordingIncomplete'), 'warning')
            },
            onRecordingFailed: (message) => {
              if (!isCurrentCapture()) return
              clientLogger.warn(
                `Dialog recording stopped: ${message}`,
                'dialog'
              )
              recording.value = undefined
              isRecordEnabled.value = false
              showNotice(translate('dialog.recordingFailed'), 'error')
              markActiveRecordingIncomplete()
              if (!isRecordingLinked) isRecordingFailedEarly = true
            },
          },
          desktopStore.userConfig.stt.microphoneId,
          isRecordingRequested,
          dialogId,
          isMicrophoneMuted
        )
        recordingFile = started.recordingFile
        return started
      },
      stop: () => capture.stop(),
    },
    transcribe: ({ side, audio, sampleRate, signal }) => {
      const resolved = activeStt
      if (!resolved)
        throw sttSetupError ?? new Error('Speech recognition is unavailable')
      return stt.transcribeLive({
        model: resolved.model,
        audio,
        sampleRate,
        language: resolved.languageOf(side),
        hasApiKey: resolved.hasApiKey,
        isContinuous: true,
        signal,
      })
    },
    onStatus: (next) => {
      if (next === 'running') {
        sessionStartedAtMs = Date.now()
        const dialogId =
          currentDialogId.value ?? createDialogId(sessionStartedAtMs)
        currentDialogId.value = dialogId
        currentDialogSource.value = hasMicrophone.value
          ? 'microphoneAndSystem'
          : 'system'

        if (recordingFile) {
          recordingExists.value = {
            ...recordingExists.value,
            [recordingFile]: true,
          }
        }
        const plan = planDialogRunStart({
          startedAtMs: sessionStartedAtMs,
          breakId: `break-${sessionStartedAtMs}-${(nextBreakId += 1)}`,
          recordingFile,
          isRecordingFailedEarly,
          isRecordingPartialEarly,
          sessionBreaks: sessionBreaks.value,
          hasSegments: segments.value.length > 0,
          incompleteRecordingFiles: incompleteRecordingFiles.value,
        })
        if (plan.activeRecording) {
          recording.value = plan.activeRecording
          isRecordEnabled.value = true
        }
        if (
          plan.incompleteRecordingFiles.length !==
          incompleteRecordingFiles.value.length
        )
          incompleteRecordingFiles.value = plan.incompleteRecordingFiles
        isRecordingLinked = Boolean(recordingFile)
        const isFirstRun = plan.isFirstRun
        sessionBreaks.value = plan.sessionBreaks
        if (!isFirstRun && dialogHistory.resume()) {
          if (hasMicrophone.value)
            dialogHistory.setSource('microphoneAndSystem')
          if (recordingFile) {
            void dialogHistory.addRecording(recordingFile, {
              isIncomplete: isRecordingFailedEarly || isRecordingPartialEarly,
            })
          }
        } else {
          void dialogHistory.begin({
            id: dialogId,
            startedAt: sessionStartedAtMs,
            source: hasMicrophone.value ? 'microphoneAndSystem' : 'system',
            ...(recordingFile && { recordingFiles: [recordingFile] }),
            ...(recordingFile &&
              (isRecordingFailedEarly || isRecordingPartialEarly) && {
                incompleteRecordingFiles: [recordingFile],
              }),
          })
        }
        hasMicrophoneCapture.value = session.hasMicrophoneCapture
      }
      status.value = next
      if (next !== 'running') {
        levels.me = 0
        levels.remote = 0
        recording.value = undefined
        hasMicrophoneCapture.value = true
      }
      if (next === 'stopping') void hideSubtitles()
      if (next === 'idle' || next === 'failed') {
        void dialogHistory.end().then(() => refreshRecordingExists())
        discardUnlinkedRecording()
      }
    },
    onCaptureAbandoned: () => discardUnlinkedRecording(),
    onCaptureStopFailed: () => markActiveRecordingIncomplete(),
    onAudioGap: ({ side, startMs, endMs, isUnconfirmed }) => {
      sessionBreaks.value = appendDialogAudioGap(
        sessionBreaks.value,
        () => `gap-${sessionStartedAtMs}-${++nextBreakId}`,
        sessionStartedAtMs + Math.floor(startMs),
        { side, endMs: sessionStartedAtMs + Math.ceil(endMs), isUnconfirmed }
      )
      if (isUnconfirmed) {
        if (!errorText.value)
          showNotice(translate('dialog.audioSkipped'), 'warning')
        clientLogger.warn(
          `Dialog ${side} connection ended before confirming its audio`,
          'dialog'
        )
      }
    },
    onAudioDropped: (side, droppedMs) => {
      if (!errorText.value)
        showNotice(translate('dialog.audioSkipped'), 'warning')
      clientLogger.warn(
        `Dialog ${side} channel dropped ${Math.round(droppedMs)} ms of audio its speech provider did not read`,
        'dialog'
      )
    },
    onChannelStatus: (side, next) => {
      channelStatus[side] = next
      // the channel hears again: its reconnection notice is over
      if (next === 'live' && channelTroubleText[side] !== undefined) {
        if (errorText.value === channelTroubleText[side]) dismissError()
        delete channelTroubleText[side]
      }
    },
    onPart: (side, part, offsetMs) => {
      const settled = transcript.apply(
        side,
        part,
        sessionStartedAtMs + Math.max(0, offsetMs)
      )
      if (settled) translationQueue.enqueue(settled)
    },
    // the last words of a broken connection are kept, and translated
    onDraftLost: (side) => {
      const finished = transcript.finishDraft(side)
      if (finished) translationQueue.enqueue(finished)
    },
    onError: (error, failure) => {
      const dictationError = asDictationError(
        failure.side ? 'provider' : 'microphoneLost',
        error
      )
      if (failure.isRetrying && failure.side) {
        clientLogger.warn(
          `Dialog channel ${failure.side} keeps reconnecting: ${String(error)}`,
          'dialog'
        )
        if (errorText.value && errorKind.value === 'error') return
        showNotice(describeDictationError(dictationError, translate), 'warning')
        channelTroubleText[failure.side] = errorText.value
        return
      }
      clientLogger.warn(
        `Dialog ${failure.isFatal ? 'stopped' : `channel ${failure.side} stopped`}: ${String(error)}`,
        'dialog'
      )
      showError(dictationError)
    },
    keepCaptureOnSttFailure: () => Boolean(recording.value),
    isPermanentError: (error) => {
      const kind = asDictationError('provider', error).kind
      return (
        [
          'auth',
          'insufficientCredits',
          'incompleteConfig',
          'missingKey',
          'keyUnavailable',
        ].includes(kind) || error === sttSetupError
      )
    },
  })

  let isDisposed = false
  let unlistenAudioLevel: (() => void) | undefined
  void desktopClient
    .listen(DESKTOP_EVENTS.VOICE_AUDIO_LEVEL, (payload) => {
      if (status.value !== 'running') return
      if (payload.channels && payload.channels.length >= 2) {
        levels.me = hasMicrophone.value ? payload.channels[0] : 0
        levels.remote = payload.channels[1]
      } else {
        levels.remote = payload.level
      }
    })
    .then((unlisten) => {
      if (isDisposed) unlisten()
      else unlistenAudioLevel = unlisten
    })
    .catch(() => undefined)

  let isPrepareCancelled = false
  let preparePromise: Promise<void> | undefined
  const isOpeningDialog = ref(false)
  const isClearingDialog = ref(false)
  const isDeletingDialog = ref(false)
  const isDialogTransitioning = computed(
    () =>
      isOpeningDialog.value ||
      isClearingDialog.value ||
      isDeletingDialog.value ||
      isFinishingHistory.value
  )
  let openDialogToken = 0

  function applyMicrophoneState(isEnabled: boolean) {
    hasMicrophone.value = isEnabled
    const source: DialogSource = isEnabled ? 'microphoneAndSystem' : 'system'
    if (currentDialogSource.value !== null) currentDialogSource.value = source
    // a dialog the user spoke in is a call, also when the microphone came later
    if (isEnabled && isActive.value)
      dialogHistory.setSource('microphoneAndSystem')
    session.setMicrophoneMuted(!isEnabled)
    if (!isEnabled) levels.me = 0
  }

  async function toggleMicrophone() {
    if (
      isPreparing.value ||
      isMicrophoneSwitching.value ||
      status.value === 'stopping' ||
      (status.value === 'running' && !session.hasMicrophoneCapture)
    )
      return
    const isEnabled = !hasMicrophone.value
    // the user decided: a lost microphone no longer comes back by itself
    isMicrophoneLost = false
    if (status.value === 'running') {
      isMicrophoneSwitching.value = true
      if (!isEnabled) {
        applyMicrophoneState(false)
        void updateConfig({ source: 'system' })
      }
      try {
        await capture.setMicrophoneMuted?.(!isEnabled)
        if (!isEnabled || status.value !== 'running') return
      } catch (error) {
        showError(asDictationError('microphone', error))
        return
      } finally {
        isMicrophoneSwitching.value = false
      }
    }
    applyMicrophoneState(isEnabled)
    void updateConfig({ source: isEnabled ? 'microphoneAndSystem' : 'system' })
  }

  /**
   * A session stopped while it started never got a saved dialog: its recording
   * is removed immediately.
   */
  function discardUnlinkedRecording() {
    const file = recordingFile
    const dialogId = currentDialogId.value
    if (!file || !dialogId || isRecordingLinked) return
    recordingFile = undefined
    void useIpcStore()
      .call('discard_dialog_recording', { dialogId, file })
      .then((result) => {
        if (!result.success)
          clientLogger.warn(
            `Could not remove an unused dialog recording: ${result.error}`,
            'dialog'
          )
      })
  }

  /**
   * Starts or resumes a dialog session. `isRecording`: whether this run is also
   * recorded to an audio file. If omitted, uses `isRecordEnabled.value`.
   */
  async function start(options: { isRecording?: boolean } = {}) {
    if (
      !isEnabled.value ||
      isActive.value ||
      status.value === 'stopping' ||
      isPreparing.value ||
      isDialogTransitioning.value
    ) {
      return
    }
    isPreparing.value = true
    isPrepareCancelled = false
    isRecordingRequested = options.isRecording ?? isRecordEnabled.value
    const run = (async () => {
      try {
        const { translationTargetLanguage, remoteLanguage, ownLanguage } =
          config.value
        const shouldStartNew = startsNewDialogForLanguage.value
        errorText.value = ''
        canFixInSettings.value = false
        activeStt = undefined
        sttSetupError = undefined
        try {
          activeStt = await resolveDialogStt({
            getConfig: () => desktopStore.userConfig.stt,
            getRemoteLanguage: () => remoteLanguage,
            getOwnLanguage: () => ownLanguage,
            refreshSecrets: () => secretsStore.refreshSecrets(),
            getSecrets: () => secretsStore.secrets,
            getBillingBaseUrl: () =>
              resolveBillingBaseUrl(
                desktopStore.userConfig,
                desktopStore.userData
              ),
            translate,
          })
        } catch (error) {
          if (!isRecordingRequested) throw error
          sttSetupError = error
        }
        if (isPrepareCancelled) return
        if (shouldStartNew) {
          if (!(await finishDialogHistory()) || isPrepareCancelled) return
          dialogHistory.reset()
          resetLocalState()
        }
        currentTranslationLanguage.value = translationTargetLanguage
        sessionRemoteLanguage.value = dialogRemoteLanguage(
          activeSttProtocol(desktopStore.userConfig.stt),
          remoteLanguage
        )
        for (const side of ['me', 'remote'] as const) {
          delete channelStatus[side]
          delete channelTroubleText[side]
        }
        isRecordEnabled.value = isRecordingRequested
        recordingFile = undefined
        isRecordingFailedEarly = false
        isRecordingPartialEarly = false
        isRecordingLinked = false
        isMicrophoneLost = false
        currentDialogId.value ??= createDialogId(Date.now())
        const source = currentDialogSource.value ?? config.value.source
        hasMicrophone.value = source === 'microphoneAndSystem'
        await session.start({
          isMicrophoneEnabled: true,
          isMicrophoneMuted: !hasMicrophone.value,
        })
      } catch (error) {
        if (!hasContent.value) {
          currentDialogId.value = null
          currentTranslationLanguage.value = null
          sessionRemoteLanguage.value = undefined
        }
        // the dialog stands on the sound of the computer: its microphone
        // failing alone does not fail the start
        showError(asDictationError('soundStart', error))
      } finally {
        isPreparing.value = false
      }
    })()
    preparePromise = run
    try {
      await run
    } finally {
      if (preparePromise === run) preparePromise = undefined
    }
  }

  function clearTranslationErrors() {
    for (const id of Object.keys(translationErrors))
      delete translationErrors[id]
  }

  function resetLocalState() {
    clearSelection()
    translationQueue.clear()
    clearTranslationErrors()
    transcript.clear()
    sessionBreaks.value = []
    currentDialogId.value = null
    currentDialogTitle.value = ''
    currentDialogSource.value = null
    currentTranslationLanguage.value = null
    sessionRemoteLanguage.value = undefined
    incompleteRecordingFiles.value = []
    recordingExists.value = {}
    errorText.value = ''
    canFixInSettings.value = false
    isRecordEnabled.value = false
  }

  /** Saves any active session, clears the feed, and starts a clean slate. */
  async function clear() {
    if (isLifecycleBusy() || isOpeningDialog.value) return
    isClearingDialog.value = true
    try {
      if (!(await finishDialogHistory())) return
      dialogHistory.reset()
      resetLocalState()
    } finally {
      isClearingDialog.value = false
    }
  }

  const isLifecycleBusy = (): boolean =>
    isActive.value ||
    status.value === 'stopping' ||
    isPreparing.value ||
    isClearingDialog.value ||
    isDeletingDialog.value ||
    isFinishingHistory.value

  /**
   * Loads a saved dialog from history into the dialog view. `missing`: there is
   * no such dialog; `cancelled`: the current one could not be saved first (that
   * failure is reported), or something else took over meanwhile.
   */
  async function openDialog(
    id: string
  ): Promise<'opened' | 'missing' | 'cancelled'> {
    if (isLifecycleBusy()) return 'cancelled'
    const token = ++openDialogToken
    isOpeningDialog.value = true
    try {
      const saved = await finishDialogHistory()
      if (!saved || token !== openDialogToken || isLifecycleBusy()) {
        return 'cancelled'
      }
      const loaded: Dialog | null = await dialogHistoryStore.getDialog(id)
      if (token !== openDialogToken || isLifecycleBusy()) return 'cancelled'
      if (!loaded) return 'missing'
      const canTranslate = Boolean(loaded.translationTargetLanguage)
      clearSelection()
      translationQueue.clear()
      clearTranslationErrors()
      currentDialogId.value = loaded.id
      currentDialogTitle.value = loaded.title
      currentDialogSource.value = loaded.source
      currentTranslationLanguage.value = loaded.translationTargetLanguage
      sessionRemoteLanguage.value = undefined
      hasMicrophone.value = loaded.source === 'microphoneAndSystem'
      incompleteRecordingFiles.value = [
        ...(loaded.incompleteRecordingFiles ?? []),
      ]
      recordingExists.value = {}
      advanceSegmentCounter(loaded.segments)
      transcript.load(
        loaded.segments.map((segment) => ({
          ...segment,
          isFinal: true,
          translationState:
            segment.translationState === 'pending' ||
            // the last words of a broken connection, saved before they
            // were translated, can be translated again
            (canTranslate &&
              segment.side === 'remote' &&
              segment.isIncomplete &&
              segment.translationState === 'idle' &&
              !segment.translation)
              ? 'interrupted'
              : segment.translationState,
        }))
      )
      sessionBreaks.value = (loaded.sessionBreaks ?? []).map((item) => ({
        ...item,
      }))
      errorText.value = ''
      canFixInSettings.value = false
      isRecordEnabled.value = false
      dialogHistory.load(loaded)
      await refreshRecordingExists()
      return token === openDialogToken ? 'opened' : 'cancelled'
    } finally {
      if (openDialogToken === token) isOpeningDialog.value = false
    }
  }

  async function stop() {
    if (isPreparing.value) isPrepareCancelled = true
    await Promise.all([session.stop(), preparePromise])
  }

  function finishDialogHistory() {
    if (!finishingHistory) {
      isFinishingHistory.value = true
      finishingHistory = translationQueue
        .drain()
        .then(() => dialogHistory.end())
        .finally(() => {
          finishingHistory = undefined
          isFinishingHistory.value = false
        })
    }
    return finishingHistory
  }

  /** Stops a running dialog and reports whether its transcript was saved */
  async function stopAndSave() {
    await stop()
    return finishDialogHistory()
  }

  /** The subtitles have nothing to show once stopped: the window comes back */
  async function stopAndExpand() {
    await Promise.all([stop(), hideSubtitles()])
  }

  function retryTranslation(id: string) {
    if (isDialogTransitioning.value) return
    const segment = segments.value.find((item) => item.id === id)
    if (
      segment &&
      (segment.translationState === 'failed' ||
        segment.translationState === 'interrupted') &&
      translationModel.value
    )
      translationQueue.retry(segment)
  }

  /** The user was told to ask the other side before a recording */
  async function acknowledgeRecordingNotice() {
    await updateConfig({ isRecordingNoticeAcknowledged: true })
  }

  /** The user was told to use headphones to avoid echo during a call */
  async function acknowledgeHeadphonesNotice() {
    await updateConfig({ isHeadphonesNoticeAcknowledged: true })
  }

  function exportLabels() {
    return {
      me: translate('dialog.sideMe'),
      remote: translate('dialog.sideRemote'),
      translation: translate('dialog.translationLabel'),
      audioSkipped: translate('dialog.audioSkipped'),
      interrupted: translate('history.interrupted'),
      sessionResumedRecording: translate('dialog.sessionResumedRecording'),
      sessionStartedListening: translate('dialog.sessionStartedListening'),
      sessionStartedRecording: translate('dialog.sessionStartedRecording'),
      sessionResumedListening: translate('dialog.sessionResumedListening'),
    }
  }

  /** Formats any stored dialog as a plain-text transcript */
  function exportDialog(dialog: Dialog): string {
    return exportDialogTranscript(
      dialog.segments.map((segment) => ({ ...segment, isFinal: true })),
      {
        includeTranslation: Boolean(dialog.translationTargetLanguage),
        breaks: dialog.sessionBreaks,
        labels: exportLabels(),
      }
    )
  }

  /** The transcript as text, with the translations when there are any */
  function exportText(): string {
    return exportDialogTranscript(segments.value, {
      includeTranslation: Boolean(effectiveTranslationLanguage.value),
      breaks: sessionBreaks.value,
      labels: exportLabels(),
    })
  }

  async function updateConfig(patch: Partial<DialogConfig>) {
    if (
      areLanguagesLocked.value &&
      ('translationTargetLanguage' in patch ||
        'remoteLanguage' in patch ||
        'ownLanguage' in patch)
    )
      return
    const response = await desktopStore.updateUserConfig({
      dialog: { ...config.value, ...patch },
    })
    if (!response.success) {
      clientLogger.warn(
        `Could not save the dialog settings: ${response.error}`,
        'dialog'
      )
      useToastStore().toastKey('toast.settingsSaveFailed', 'error')
    }
    return response.success
  }

  /** Renames a stored dialog; the open one keeps its new title from now on */
  async function renameDialog(id: string, title: string) {
    const isCurrent = id === currentDialogId.value
    const previousTitle = currentDialogTitle.value
    if (isCurrent) currentDialogTitle.value = title.trim()
    try {
      await dialogHistoryStore.renameDialog(id, title)
    } catch (error) {
      if (isCurrent && id === currentDialogId.value) {
        currentDialogTitle.value = previousTitle
      }
      throw error
    }
  }

  function formatSelectedText(): string {
    return formatSelectedTurns(selectedTurns.value, {
      includeMe: selectionIncludeMe.value,
      useTranslation: selectionUseTranslation.value,
      labels: {
        me: translate('dialog.sideMe'),
        remote: translate('dialog.sideRemote'),
      },
    })
  }

  async function copySelected() {
    const text = formatSelectedText()
    if (!text) return
    const result = await useIpcStore().callOrNotify('copy_text', { text })
    if (result.success) useToastStore().toastKey('common.copied', 'success')
  }

  async function sendSelectedToChat() {
    const text = formatSelectedText()
    if (!text) return
    const chatInputStore = useChatInputStore()
    const existing = chatInputStore.value
    const nextValue = existing.trim()
      ? `${existing.trimEnd()}\n\n${text}\n\n`
      : `${text}\n\n`
    chatInputStore.setValue(nextValue)
    chatInputStore.requestFocus()
    await appNavigation.goToChat()
  }

  async function sendSelectedToActionMenu() {
    const text = formatSelectedText()
    if (!text) return
    return useIpcStore().callOrNotify('activate_mode', {
      mode: 'selectionActions',
      text,
      actionPageIndex: 0,
      actionOrigin: 'dialog',
    })
  }

  /** The transcript goes to the action menu as if it were selected text */
  async function sendToActionMenu(customText?: string) {
    const text = customText ?? exportText()
    if (!text) return
    return useIpcStore().callOrNotify('activate_mode', {
      mode: 'selectionActions',
      text,
      actionPageIndex: 0,
      actionOrigin: 'dialog',
    })
  }

  async function openRecordingsFolder(dialogId?: string) {
    return useIpcStore().callOrNotify('open_recordings_folder', {
      dialogId: dialogId ?? null,
    })
  }

  const dialogHistory = createDialogHistory({
    save: dialogHistoryStore.saveDialog,
    getSnapshot: () => ({
      revision: transcriptRevision,
      title: currentDialogTitle.value,
      translationTargetLanguage: effectiveTranslationLanguage.value,
      segments: segments.value,
      sessionBreaks: sessionBreaks.value,
    }),
    reportError: (error) => {
      clientLogger.warn(
        `Could not save the dialog to history: ${String(error)}`,
        'dialog'
      )
      useToastStore().toastKey('history.operationFailed', 'error')
    },
    onRecordingUnlinked: () => {
      errorText.value = translate('dialog.recordingNotInHistory')
      canFixInSettings.value = false
    },
  })

  const unregisterDeleteGuard = dialogHistoryStore.registerDeleteGuard(
    async (id, operation) => {
      isDeletingDialog.value = true
      openDialogToken += 1
      isOpeningDialog.value = false
      try {
        if (id !== undefined && id !== currentDialogId.value)
          return await operation()
        // Keep a final snapshot for Undo when possible. A failed save must
        // still allow the user to delete the last stored snapshot.
        if (id !== undefined) await stopAndSave()
        const resumeWrites = await dialogHistory.pauseWrites()
        let wasDeleted = false
        try {
          if (id === undefined) await stop()
          const result = await operation()
          wasDeleted = true
          dialogHistory.reset()
          resetLocalState()
          return result
        } finally {
          resumeWrites()
          if (!wasDeleted) void dialogHistory.checkpoint()
        }
      } finally {
        isDeletingDialog.value = false
      }
    }
  )

  // a recording goes where the history keeps the dialog: one running when
  // that changes is stopped, so that it is finished where it began; the
  // dialog goes on listening without it
  watch(isHistoryOnDisk, async () => {
    if (
      !recording.value &&
      !((isActive.value || isPreparing.value) && isRecordingRequested)
    ) {
      return
    }
    const dialogIdBeforeStop = currentDialogId.value
    await stopAndSave()
    if (
      isDisposed ||
      isLifecycleBusy() ||
      isOpeningDialog.value ||
      currentDialogId.value !== dialogIdBeforeStop
    ) {
      return
    }
    if (isEnabled.value) await start({ isRecording: false })
    if (!errorText.value)
      showNotice(translate('dialog.recordingStoppedBySettings'), 'warning')
  })

  // if the currently viewed idle dialog is deleted or cleared, reset the view
  let unlistenDialogsChanged: (() => void) | undefined
  void desktopClient
    .listen(DESKTOP_EVENTS.DIALOGS_CHANGED, (event) => {
      if (
        isLifecycleBusy() ||
        isOpeningDialog.value ||
        !currentDialogId.value
      ) {
        return
      }
      if (
        event.isCleared ||
        event.removedDialogIds.includes(currentDialogId.value)
      ) {
        dialogHistory.reset()
        resetLocalState()
      }
    })
    .then((unlisten) => {
      if (isDisposed) unlisten()
      else unlistenDialogsChanged = unlisten
    })
    .catch(() => undefined)

  // the open dialog changed on another device: what is shown follows it,
  // unless it runs, then what it records wins
  let unlistenStorage: (() => void) | undefined
  void desktopClient
    .listen(DESKTOP_EVENTS.STORAGE_CHANGED, (event) => {
      const id = currentDialogId.value
      if (
        !id ||
        !event.paths.includes(`dialogs/${id}.json`) ||
        isLifecycleBusy() ||
        isOpeningDialog.value
      )
        return
      void openDialog(id).then((result) => {
        if (result === 'missing' && currentDialogId.value === id) {
          dialogHistory.reset()
          resetLocalState()
        }
      })
    })
    .then((unlisten) => {
      if (isDisposed) unlisten()
      else unlistenStorage = unlisten
    })
    .catch(() => undefined)

  // keep currentDialogTitle synced when renamed in the history list
  watch(
    () =>
      currentDialogId.value
        ? dialogHistoryStore.dialogs.find((d) => d.id === currentDialogId.value)
            ?.title
        : undefined,
    (title) => {
      if (title !== undefined) currentDialogTitle.value = title
    }
  )

  // the turns so far reach the history when the window hides and on quit
  watch(
    () => desktopStore.desktopState.isWindowShown,
    (isShown) => {
      if (!isShown) void dialogHistory.checkpoint()
    }
  )
  const unregisterFlush = historyStore.registerInputFlush(async () => {
    if (!(await stopAndSave()))
      throw new Error('Could not save the dialog before quitting')
  })
  // an external request stops a running dialog; the transcript is saved first
  const unregisterVisibleWork = useVisibleWorkStore().register(async () => {
    await stopAndSave()
  })
  // turning the mode off ends a running dialog with its transcript saved
  watch(isEnabled, (isOn) => {
    if (isOn) return
    void Promise.all([stopAndSave(), hideSubtitles()])
  })
  let unlistenSubtitlesAction: (() => void) | undefined
  let unlistenSubtitlesHidden: (() => void) | undefined
  onScopeDispose(() => {
    isDisposed = true
    clearTimeout(translationSaveTimer)
    unlistenAudioLevel?.()
    unlistenDialogsChanged?.()
    unlistenStorage?.()
    unlistenSubtitlesHidden?.()
    unregisterDeleteGuard()
    unlistenSubtitlesAction?.()
    unregisterFlush()
    unregisterVisibleWork()
    translationQueue.clear()
    dialogHistory.dispose()
    if (isActive.value || status.value === 'starting') {
      void session.stop().catch(() => undefined)
    }
    if (recording.value) {
      void useIpcStore()
        .call('set_tray_recording', {
          isRecording: false,
          tooltipLabel: translate('tray.tooltip'),
        })
        .catch(() => undefined)
    }
  })

  const subtitlesView = computed(() =>
    buildSubtitlesView({
      turns: turns.value,
      translationLanguage: activeTranslationLanguage.value,
      isTranslationOnly: config.value.isTranslationOnly,
      isActive: isActive.value,
      errorText: errorText.value,
      recordingStartedAtMs: recording.value?.startedAtMs,
      labels: {
        waitingForSpeech: translate('dialog.waitingForSpeech'),
        notRunning: translate('dialog.notRunning'),
        stop: translate('dialog.stopAndExpand'),
        expand: translate('dialog.expand'),
        recording: translate('dialog.recording'),
      },
    })
  )

  const publishSubtitles = () =>
    useIpcStore().call('publish_subtitles', { view: subtitlesView.value })

  // the subtitles window renders what the dialog publishes while it is
  // shown; hidden, nothing of it is built
  watch(
    () => (isSubtitlesShown.value ? subtitlesView.value : undefined),
    (view) => {
      if (view) void publishSubtitles()
    }
  )

  let subtitlesTransition = Promise.resolve()
  let subtitlesRequest = 0
  let mayHaveSubtitlesWindow = false

  function showSubtitles() {
    if (!isActive.value || !isEnabled.value) return Promise.resolve()
    const request = ++subtitlesRequest
    subtitlesTransition = subtitlesTransition
      .catch(() => undefined)
      .then(async () => {
        const canShow = () =>
          request === subtitlesRequest && isActive.value && isEnabled.value
        if (!canShow()) return
        const published = await useIpcStore().callOrNotify(
          'publish_subtitles',
          { view: subtitlesView.value }
        )
        if (!published.success || !canShow()) return
        mayHaveSubtitlesWindow = true
        const result = await useIpcStore().callOrNotify('show_subtitles', {
          geometry: config.value.compactGeometry ?? null,
        })
        if (result.success) {
          isSubtitlesShown.value = true
          void publishSubtitles()
        }
      })
    return subtitlesTransition
  }

  function hideSubtitles() {
    subtitlesRequest += 1
    subtitlesTransition = subtitlesTransition
      .catch(() => undefined)
      .then(async () => {
        if (!mayHaveSubtitlesWindow) return
        const result = await useIpcStore().callOrNotify('hide_subtitles')
        if (!result.success) return
        mayHaveSubtitlesWindow = false
        isSubtitlesShown.value = false
        if (result.result)
          await updateConfig({ compactGeometry: result.result })
      })
    return subtitlesTransition
  }

  void desktopClient
    .listen(DESKTOP_EVENTS.SUBTITLES_ACTION_REQUESTED, (action) =>
      action === 'stop' ? stopAndExpand() : hideSubtitles()
    )
    .then((unlisten) => {
      if (isDisposed) unlisten()
      else unlistenSubtitlesAction = unlisten
    })
    .catch(() => undefined)

  // the strip hidden by the desktop, e.g. the window shown from the tray
  void desktopClient
    .listen(DESKTOP_EVENTS.SUBTITLES_HIDDEN, (geometry) => {
      subtitlesRequest += 1
      mayHaveSubtitlesWindow = false
      isSubtitlesShown.value = false
      if (geometry) void updateConfig({ compactGeometry: geometry })
    })
    .then((unlisten) => {
      if (isDisposed) unlisten()
      else unlistenSubtitlesHidden = unlisten
    })
    .catch(() => undefined)

  return {
    isEnabled,
    isHistoryOnDisk,
    config,
    translationModel,
    translationErrors,
    areLanguagesLocked,
    startsNewDialogForLanguage,
    status,
    channelStatus,
    levels,
    segments,
    sessionBreaks,
    turns,
    feedItems,
    hasContent,
    currentDialogId,
    currentDialogTitle,
    effectiveSource,
    effectiveTranslationLanguage,
    effectiveRemoteLanguage,
    isTranslationIntoSameLanguage,
    incompleteRecordingFiles,
    recordingExists,
    refreshRecordingExists,
    isHistoryOpen,
    isSearchOpen,
    toggleSearch,
    openSearch,
    closeSearch,
    errorText,
    errorKind,
    dismissError,
    canFixInSettings,
    isActive,
    isPreparing,
    isDialogTransitioning,
    isSubtitlesShown,
    hasMicrophone,
    hasMicrophoneCapture,
    isMicrophoneControlBusy: computed(
      () =>
        isPreparing.value ||
        isMicrophoneSwitching.value ||
        isDialogTransitioning.value
    ),
    toggleMicrophone,
    recording,
    isRecordEnabled,
    start,
    clear,
    openDialog,
    renameDialog,
    stop,
    stopAndSave,
    stopAndExpand,
    retryTranslation,
    acknowledgeRecordingNotice,
    acknowledgeHeadphonesNotice,
    exportDialog,
    exportText,
    updateConfig,
    sendToActionMenu,
    openRecordingsFolder,
    showSubtitles,
    hideSubtitles,
    selectedTurnIds,
    selectionAnchorId,
    selectionIncludeMe,
    selectionUseTranslation,
    hasSelection,
    selectedTurns,
    activeSelectedTurns,
    selectedCount,
    activeSelectedCount,
    toggleTurnSelection,
    toggleSingleTurn,
    selectRangeUpToTurn,
    copyTurnText,
    copyTurnTranslation,
    clearSelection,
    setSelectedTurnIds,
    formatSelectedText,
    copySelected,
    sendSelectedToChat,
    sendSelectedToActionMenu,
  }
})
