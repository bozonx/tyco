import {
  commandUnavailableReason,
  commandTakesText,
} from '../commands/command-runtime'
import { computed, ref, shallowRef } from 'vue'
import type { CommandConfig } from '@tyco/shared'
import type { InvocationOutcome } from '../invocation/invocation-types'
import type { DictationHandlers } from '../stt/dictation-controller'
import { type DictationError, dictationErrorKey } from '../stt/dictation-error'
import {
  createLiveTranscriptState,
  hasNewTranscriptSpeech,
  liveTranscriptText,
  type LiveTranscriptState,
} from '../stt/live-transcript'
import type { OperationLookup } from '../operations/operation-types'
import { openCommandParameters } from '../operations/command-parameters'
import { operationCallConfig } from '../operations/operation-input'
import type { TimerDependencies } from '../timers/single-timer'
import {
  AUTO_STOP_WARNING_MS,
  type AutoStopReason,
  type AutoStopWarning,
  createVoiceSession,
  MAX_RECORDING_MS,
  SILENCE_TIMEOUT_MS,
} from '../stt/voice-session'
import {
  compileVoiceRoutes,
  isVoiceCommand,
  resolveVoice,
  voiceInputIssue,
  type VoiceCandidate,
} from './voice-resolver'
import {
  runsOnSelection,
  voiceRunText,
  voiceSelectionUse,
} from './voice-selection'

export interface VoiceCommandContext {
  selectionText: string
}

export interface VoiceCommandDependencies extends TimerDependencies {
  commands: () => readonly CommandConfig[]
  operations: OperationLookup
  context?: VoiceCommandContext | (() => VoiceCommandContext | undefined)
  startDictation: (handlers: DictationHandlers) => Promise<void>
  finishDictation: () => Promise<string>
  cancelDictation: () => Promise<void>
  /** `parameters` are the settings the phrase named, see `commandParameters` */
  run: (
    command: CommandConfig,
    text: string,
    signal: AbortSignal,
    context: VoiceCommandContext | undefined,
    parameters: Readonly<Record<string, string>>
  ) => Promise<InvocationOutcome>
  /** Live transcript update while recording, for periodic draft checkpointing */
  onTranscriptChange?: (text: string) => void
  /** The recognized speech, kept in the history before anything runs */
  saveTranscript?: (text: string) => Promise<unknown>
  /** Seals any unfinished draft when recording or review is cancelled */
  endDraft?: () => void
  /**
   * A new recording starts: a transcript saved before belongs to an earlier
   * one, and no command run now may take its history entry
   */
  forgetTranscript?: () => void
  /** A dictation failure with its details, in the user's language */
  describeError?: (cause: unknown) => string
  /** Silence is billed too: a forgotten recording must not run all day */
  maxRecordingMs?: number
  silenceTimeoutMs?: number
  now?: () => number
}

/** Why a recording stopped by itself, as message keys */
const AUTO_STOP_ERRORS: Record<AutoStopReason, string> = {
  limit: 'toast.recordingLimitReached',
  silence: 'toast.recordingSilenceStop',
}

/**
 * The text of `error`: a message key for failures the app describes itself,
 * which the view translates, or the error's own message
 */
function errorText(
  cause: unknown,
  describe?: (cause: unknown) => string
): string {
  const key = dictationErrorKey(cause)
  if (
    cause instanceof Error &&
    key &&
    ((cause as DictationError).kind === 'missingKey' ||
      (cause as DictationError).kind === 'keyUnavailable')
  ) {
    return cause.message
  }
  // a failure with details is told with them: the view cannot add them to
  // a bare key
  if (key && !(cause as DictationError).details) return key
  if (key && describe) return describe(cause)
  return cause instanceof Error ? cause.message : String(cause)
}

/** Whether a finished recording runs its command at once or waits for review */
export type VoiceCommandFinishIntent = 'run' | 'review'

/** One activation owns recognition and execution; partial text can never run. */
export function createVoiceCommandModel(deps: VoiceCommandDependencies) {
  const stage = ref<'idle' | 'recording' | 'finishing' | 'review' | 'running'>(
    'idle'
  )
  const transcript = ref('')
  /** What the recognizer has heard so far, split for the live display */
  const liveTranscript = shallowRef<LiveTranscriptState>(
    createLiveTranscriptState()
  )
  const inputText = ref('')
  const selected = shallowRef<VoiceCandidate>()
  const pinnedCommandId = ref<string | undefined>(undefined)
  const pinnedParameters = ref<Record<string, string>>({})
  /** Character offset in the live transcript where the current pin began */
  const pinnedTextOffset = ref(0)
  /** A message key (`voiceCommands.*`, `toast.*`) or a message as it came */
  const error = ref('')
  const errorCause = shallowRef<unknown>(undefined)
  const autoStopWarning = shallowRef<AutoStopWarning>()
  const explicitContext = shallowRef<VoiceCommandContext | undefined>()
  const context = computed(() => {
    if (explicitContext.value !== undefined) return explicitContext.value
    if (typeof deps.context === 'function') return deps.context()
    return deps.context
  })
  let generation = 0
  /** Why the session broke while `finish` was waiting for its last words */
  let interruption: string | undefined
  let disposed = false
  let starting: Promise<void> | undefined
  let stopping = Promise.resolve()
  let controller: AbortController | undefined
  const voiceSession = createVoiceSession({
    setTimer: deps.setTimer,
    clearTimer: deps.clearTimer,
    now: deps.now,
    maxRecordingMs: deps.maxRecordingMs ?? MAX_RECORDING_MS,
    silenceTimeoutMs: deps.silenceTimeoutMs ?? SILENCE_TIMEOUT_MS,
    warningLeadMs: AUTO_STOP_WARNING_MS,
    onWarning: (warning) => {
      autoStopWarning.value = warning
    },
    onAutoStop: (reason) => {
      if (stage.value !== 'recording') return
      // the text is kept for review: it is not run on its own
      interruption = AUTO_STOP_ERRORS[reason]
      void finish('review')
    },
  })
  const commands = computed(() => deps.commands())
  const findCommand = (id: string | undefined) =>
    commands.value.find((item) => item.id === id)
  const routes = computed(() =>
    compileVoiceRoutes(commands.value, deps.operations)
  )
  const activeTranscriptText = computed(() => {
    if (stage.value === 'recording' || stage.value === 'finishing') {
      return liveTranscriptText(liveTranscript.value)
    }
    return transcript.value
  })
  const openParametersOf = (cmd: CommandConfig | undefined) => {
    if (!cmd) return []
    const tool = deps.operations.get(cmd.operationId)
    const effectiveConfig = tool
      ? operationCallConfig(tool, cmd.operationConfig)
      : cmd.operationConfig
    return openCommandParameters(tool, effectiveConfig)
  }
  const pinnedCommand = computed(() => findCommand(pinnedCommandId.value))
  const pinnedNeedsSpokenParameter = computed(() => {
    if (!pinnedCommand.value) return false
    return openParametersOf(pinnedCommand.value).some(
      (param) => !pinnedParameters.value[param.name]
    )
  })
  const sliceAfterPin = (fullText: string) => {
    const raw = fullText.slice(pinnedTextOffset.value)
    const leading = raw.length - raw.trimStart().length
    return { text: raw.trimStart(), offset: pinnedTextOffset.value + leading }
  }
  const resolution = computed(() => {
    const text = activeTranscriptText.value
    if (pinnedCommandId.value) {
      if (!pinnedNeedsSpokenParameter.value) {
        return { kind: 'none' as const, candidates: [], parameterChoices: [] }
      }
      const { text: sliced, offset } = sliceAfterPin(text)
      const res = resolveVoice(routes.value, sliced, {
        pinnedCommandId: pinnedCommandId.value,
      })
      if (!offset) return res
      const shift = (c: VoiceCandidate): VoiceCandidate => ({
        ...c,
        textOffset: c.textOffset + offset,
        commandOffset: c.commandOffset + offset,
      })
      return {
        ...res,
        candidates: res.candidates.map(shift),
        ...(res.parameterChoices
          ? { parameterChoices: res.parameterChoices.map(shift) }
          : {}),
      }
    }
    return resolveVoice(routes.value, text)
  })
  /** The parameter whose spoken value is not recognized, for the message */
  const failedParameter = computed(() => {
    const failed = resolution.value.failedParameter
    const command = failed && findCommand(failed.commandId)
    return command
      ? openParametersOf(command).find(
          (parameter) => parameter.name === failed.name
        )
      : undefined
  })
  const activeCandidate = computed<VoiceCandidate | undefined>(() => {
    if (stage.value === 'review' || stage.value === 'running') {
      return selected.value
    }
    const candidate = resolution.value.candidates[0]
    if (candidate) {
      if (
        pinnedCommandId.value &&
        pinnedCommandId.value !== candidate.commandId
      ) {
        return {
          commandId: pinnedCommandId.value,
          text: activeTranscriptText.value,
          parameters: { ...pinnedParameters.value },
          consumedWordCount: 0,
          textOffset: 0,
          commandOffset: 0,
        }
      }
      return {
        ...candidate,
        parameters: { ...candidate.parameters, ...pinnedParameters.value },
      }
    }
    if (pinnedCommandId.value) {
      const choice = resolution.value.parameterChoices?.find(
        (item) => item.commandId === pinnedCommandId.value
      )
      if (choice) {
        return {
          ...choice,
          parameters: { ...choice.parameters, ...pinnedParameters.value },
        }
      }
      const { text, offset } = sliceAfterPin(activeTranscriptText.value)
      return {
        commandId: pinnedCommandId.value,
        text,
        parameters: { ...pinnedParameters.value },
        consumedWordCount: 0,
        textOffset: offset,
        commandOffset: 0,
      }
    }
    return undefined
  })
  const resolvedCommandId = computed(
    () =>
      pinnedCommandId.value ??
      resolution.value.candidates[0]?.commandId ??
      resolution.value.parameterChoices?.[0]?.commandId
  )
  const activeCommand = computed(() => {
    if (stage.value === 'review' || stage.value === 'running') {
      return command.value
    }
    return findCommand(resolvedCommandId.value) ?? command.value
  })
  const activeParameters = computed<Record<string, string>>(() => {
    if (stage.value === 'review' || stage.value === 'running') {
      return selected.value?.parameters ?? {}
    }
    const candidate = resolution.value.candidates[0]
    const candidateParams =
      candidate &&
      (!pinnedCommandId.value || pinnedCommandId.value === candidate.commandId)
        ? candidate.parameters
        : {}
    return { ...candidateParams, ...pinnedParameters.value }
  })
  const activeOpenParameters = computed(() =>
    openParametersOf(activeCommand.value)
  )
  const activeParameter = computed(() =>
    activeOpenParameters.value.find(
      (param) => !activeParameters.value[param.name]
    )
  )
  const recordingPhase = computed<
    'awaiting-command' | 'awaiting-parameter' | 'capturing-args'
  >(() => {
    if (stage.value !== 'recording' && stage.value !== 'finishing') {
      return 'awaiting-command'
    }
    if (!activeCommand.value) return 'awaiting-command'
    if (activeParameter.value) return 'awaiting-parameter'
    return 'capturing-args'
  })
  const catalogRoutes = computed(() =>
    compileVoiceRoutes(commands.value, deps.operations, true)
  )
  const catalog = computed(() =>
    commands.value.filter((command) =>
      catalogRoutes.value.some((route) => route.commandId === command.id)
    )
  )
  const command = computed(() => findCommand(selected.value?.commandId))
  const inputIssue = computed(() =>
    command.value
      ? voiceInputIssue(
          command.value,
          inputText.value,
          deps.operations,
          context.value,
          selected.value?.parameters
        )
      : undefined
  )
  /** Speech before the recognized command, dropped as a failed attempt */
  const discardedText = computed(() =>
    transcript.value.slice(0, selected.value?.commandOffset ?? 0).trim()
  )
  const canRun = computed(
    () =>
      stage.value === 'review' &&
      command.value &&
      isVoiceCommand(command.value, deps.operations) &&
      !inputIssue.value
  )
  const canRunLive = computed(() => {
    if (stage.value !== 'recording' && stage.value !== 'finishing') {
      return false
    }
    if (!activeCommand.value || !activeCandidate.value) {
      return false
    }
    if (!isVoiceCommand(activeCommand.value, deps.operations)) {
      return false
    }
    const issue = voiceInputIssue(
      activeCommand.value,
      activeCandidate.value.text,
      deps.operations,
      context.value,
      activeCandidate.value.parameters
    )
    return !issue
  })

  /** How the command of the live phase or of the review uses the selection */
  const selectionUseOf = (target: CommandConfig | undefined) =>
    target ? voiceSelectionUse(target, deps.operations) : 'none'
  const activeSelectionUse = computed(() => selectionUseOf(activeCommand.value))
  const selectionUse = computed(() => selectionUseOf(command.value))
  /** The live command runs on the selection: no text is spoken for it */
  const activeRunsOnSelection = computed(() =>
    runsOnSelection(activeSelectionUse.value, context.value?.selectionText)
  )
  /** The reviewed command runs on the selection, not on the field */
  const isRunningOnSelection = computed(() =>
    runsOnSelection(selectionUse.value, context.value?.selectionText)
  )

  const choose = (candidate: VoiceCandidate) => {
    if (stage.value !== 'review') return
    selected.value = candidate
    inputText.value = candidate.text
    error.value = ''
  }
  // the field holds the text the user sees, possibly edited: it is kept
  const chooseCommand = (commandId: string) =>
    choose({
      commandId,
      text: inputText.value,
      parameters: {},
      consumedWordCount: 0,
      textOffset: 0,
      commandOffset: 0,
    })

  /**
   * Clears the chosen command in review so another can be picked from the
   * catalog
   */
  const clearCommand = () => {
    if (stage.value !== 'review') return
    selected.value = undefined
    error.value = ''
  }

  const run = async () => {
    const target = findCommand(selected.value?.commandId)
    const parameters = selected.value?.parameters ?? {}
    if (
      stage.value !== 'review' ||
      !target ||
      !isVoiceCommand(target, deps.operations) ||
      voiceInputIssue(
        target,
        inputText.value,
        deps.operations,
        context.value,
        parameters
      )
    )
      return
    const current = generation
    const text = voiceRunText(
      voiceSelectionUse(target, deps.operations),
      inputText.value,
      context.value?.selectionText
    )
    controller = new AbortController()
    error.value = ''
    stage.value = 'running'
    try {
      const result = await deps.run(
        target,
        text,
        controller.signal,
        context.value,
        parameters
      )
      if (current !== generation || disposed) return
      if (!result.success)
        error.value = result.message || 'voiceCommands.failed'
      // Keep the transcript and input, including after a successful run.
    } catch (cause) {
      if (current !== generation || disposed) return
      error.value = errorText(cause, deps.describeError)
    } finally {
      if (current === generation && !disposed) {
        controller = undefined
        stage.value = 'review'
      }
    }
  }

  /** Aborts a running command and returns to its review */
  const cancelRun = () => {
    if (stage.value !== 'running') return
    generation += 1
    controller?.abort()
    controller = undefined
    stage.value = 'review'
  }

  /** Sets a parameter of the chosen command, such as the language */
  const setParameter = (name: string, value: string) => {
    if (stage.value !== 'review' || !selected.value) return
    selected.value = {
      ...selected.value,
      parameters: { ...selected.value.parameters, [name]: value },
    }
    error.value = ''
  }

  /**
   * Auto-runs a no-text or selection-based command once ready on
   * committed/pinned input
   */
  const maybeAutoRun = (fromPin: boolean) => {
    if (stage.value !== 'recording') return
    if (!activeCommand.value || activeParameter.value || !canRunLive.value)
      return
    if (
      commandTakesText(activeCommand.value, deps.operations) &&
      !activeRunsOnSelection.value
    )
      return
    if (activeCandidate.value?.commandOffset) return
    if (!fromPin && liveTranscript.value.draft.trim()) return
    void finish('run')
  }

  /** Pins a command during live recording (or clears it when undefined) */
  const pinCommand = (commandId: string | undefined) => {
    if (stage.value !== 'recording' && stage.value !== 'finishing') return
    pinnedCommandId.value = commandId
    pinnedParameters.value = {}
    pinnedTextOffset.value = commandId
      ? liveTranscriptText(liveTranscript.value).length
      : 0
    if (commandId) maybeAutoRun(true)
  }

  /** Pins a parameter value during live recording */
  const pinParameter = (name: string, value: string) => {
    if (stage.value === 'review') {
      setParameter(name, value)
      return
    }
    if (stage.value !== 'recording' && stage.value !== 'finishing') return
    if (!pinnedCommandId.value && activeCommand.value) {
      pinnedCommandId.value = activeCommand.value.id
    }
    pinnedParameters.value = { ...pinnedParameters.value, [name]: value }
    pinnedTextOffset.value = liveTranscriptText(liveTranscript.value).length
    maybeAutoRun(true)
  }

  /** Clears a parameter value so it can be re-selected */
  const clearParameter = (name: string) => {
    if (stage.value === 'review' && selected.value) {
      const next = { ...selected.value.parameters }
      delete next[name]
      selected.value = { ...selected.value, parameters: next }
      error.value = ''
      return
    }
    if (stage.value === 'recording' || stage.value === 'finishing') {
      const next = { ...pinnedParameters.value }
      delete next[name]
      pinnedParameters.value = next
    }
  }

  /** The same command with the same parameters (order-independent) */
  const isSameParameters = (
    a: Record<string, string>,
    b: Record<string, string>
  ) => {
    const keysA = Object.keys(a)
    const keysB = Object.keys(b)
    return (
      keysA.length === keysB.length && keysA.every((key) => a[key] === b[key])
    )
  }
  const isSameCall = (a: VoiceCandidate, b: VoiceCandidate | undefined) =>
    Boolean(b) &&
    a.commandId === b!.commandId &&
    isSameParameters(a.parameters, b!.parameters)

  /**
   * Settles a recording on its text and picks the command it names. A session
   * that broke is never run on its own: its text may be cut short. Only the
   * command the user saw recognized when asking to run runs on its own: the
   * final transcript may name another one.
   */
  const review = async (
    text: string,
    intent: VoiceCommandFinishIntent,
    brokenBy?: string,
    expected?: VoiceCandidate,
    savingTranscript?: Promise<unknown>,
    sessionGeneration?: number,
    allowUnrecognized = false
  ) => {
    transcript.value = text
    liveTranscript.value = { committed: text, draft: '' }
    inputText.value = text
    stage.value = 'review'
    let candidate: VoiceCandidate | undefined
    if (pinnedCommandId.value) {
      const { text: sliced, offset } = sliceAfterPin(text)
      if (!pinnedNeedsSpokenParameter.value) {
        candidate = {
          commandId: pinnedCommandId.value,
          text: sliced,
          parameters: {
            ...(expected?.parameters ?? {}),
            ...pinnedParameters.value,
          },
          consumedWordCount: 0,
          textOffset: offset,
          commandOffset: 0,
        }
      } else {
        const result = resolveVoice(routes.value, sliced, {
          pinnedCommandId: pinnedCommandId.value,
        })
        if (result.kind === 'match') {
          const match = result.candidates[0]!
          candidate = {
            ...match,
            textOffset: match.textOffset + offset,
            commandOffset: match.commandOffset + offset,
            parameters: { ...match.parameters, ...pinnedParameters.value },
          }
        } else {
          const choice = result.parameterChoices?.find(
            (item) => item.commandId === pinnedCommandId.value
          )
          candidate = choice
            ? {
                ...choice,
                textOffset: choice.textOffset + offset,
                commandOffset: choice.commandOffset + offset,
                parameters: { ...choice.parameters, ...pinnedParameters.value },
              }
            : {
                commandId: pinnedCommandId.value,
                text: sliced,
                parameters: {
                  ...(expected?.parameters ?? {}),
                  ...pinnedParameters.value,
                },
                consumedWordCount: 0,
                textOffset: offset,
                commandOffset: 0,
              }
        }
      }
    } else {
      const result = resolveVoice(routes.value, text)
      if (result.kind === 'match') {
        candidate = result.candidates[0]!
      }
    }

    if (candidate) {
      choose(candidate)
      // dropped speech is shown for review before anything runs
      if (
        !brokenBy &&
        intent === 'run' &&
        (isSameCall(candidate, expected) || (allowUnrecognized && !expected)) &&
        !candidate.commandOffset &&
        canRun.value
      ) {
        await savingTranscript
        if (
          disposed ||
          (sessionGeneration !== undefined && sessionGeneration !== generation)
        )
          return
        if (stage.value === 'review' && canRun.value) await run()
      }
    }
    // after `choose`, which clears the error
    if (brokenBy) error.value = brokenBy
  }

  const finish = async (
    intent: VoiceCommandFinishIntent = 'run',
    options?: { allowUnrecognized?: boolean }
  ) => {
    if (stage.value !== 'recording') return
    // what the user asked to run, as shown when they asked
    const expected =
      activeCandidate.value ??
      (activeCommand.value
        ? {
            commandId: activeCommand.value.id,
            text: '',
            parameters: { ...activeParameters.value },
            consumedWordCount: 0,
            textOffset: 0,
            commandOffset: 0,
          }
        : undefined)
    voiceSession.stopTimer()
    stage.value = 'finishing'
    const current = generation
    try {
      await starting
      if (current !== generation || disposed || stage.value !== 'finishing')
        return
      const finalText = await deps.finishDictation()
      if (current !== generation || disposed) return
      if (!finalText.trim()) {
        if (pinnedCommandId.value) {
          await review(
            '',
            intent,
            interruption,
            expected,
            undefined,
            current,
            options?.allowUnrecognized
          )
          return
        }
        error.value = interruption ?? 'voiceCommands.nothingHeard'
        stage.value = 'review'
        return
      }
      // the only copy of what was said: it cannot be dictated the same way
      // twice, and the review may end without running anything
      const saving = deps.saveTranscript?.(finalText).catch(() => undefined)
      await review(
        finalText,
        intent,
        interruption,
        expected,
        saving,
        current,
        options?.allowUnrecognized
      )
    } catch (cause) {
      if (current !== generation || disposed) return
      errorCause.value = cause
      error.value = errorText(cause, deps.describeError)
      stage.value = 'review'
    }
  }

  const start = async (initial?: {
    commandId?: string
    parameters?: Record<string, string>
  }) => {
    if (
      disposed ||
      stage.value === 'recording' ||
      stage.value === 'finishing' ||
      stage.value === 'running'
    )
      return
    const current = ++generation
    deps.forgetTranscript?.()
    stage.value = 'recording'
    error.value = ''
    errorCause.value = undefined
    interruption = undefined
    // Preserve the previous text until new recognition explicitly replaces it.
    selected.value = undefined
    pinnedCommandId.value = initial?.commandId
    pinnedParameters.value = initial?.parameters
      ? { ...initial.parameters }
      : {}
    pinnedTextOffset.value = 0
    liveTranscript.value = createLiveTranscriptState()
    const pending = (async () => {
      await stopping
      if (current !== generation || disposed) return
      await deps.startDictation({
        onText: (state) => {
          if (
            current === generation &&
            !disposed &&
            stage.value === 'recording'
          ) {
            const previous = liveTranscript.value
            liveTranscript.value = state
            // empty results come in silence too: only new words are speech
            if (hasNewTranscriptSpeech(previous, state)) {
              voiceSession.markActivity()
            }
            transcript.value = liveTranscriptText(state)
            deps.onTranscriptChange?.(transcript.value)
            maybeAutoRun(false)
          }
        },
        onError: (cause) => {
          if (current !== generation || disposed) return
          // `finish` still gets what was heard before the failure
          if (stage.value === 'finishing') {
            errorCause.value = cause
            interruption = errorText(cause, deps.describeError)
            return
          }
          generation += 1
          voiceSession.abort()
          stopping = stopping
            .then(() => deps.cancelDictation())
            .catch(() => undefined)
          const heard = liveTranscriptText(liveTranscript.value)
          if (heard.trim()) {
            errorCause.value = cause
            void deps.saveTranscript?.(heard).catch(() => undefined)
            void review(heard, 'review', errorText(cause, deps.describeError))
            return
          }
          errorCause.value = cause
          error.value = errorText(cause, deps.describeError)
          stage.value = 'review'
        },
      })
      if (current !== generation || disposed) {
        await deps.cancelDictation()
        return
      }
      if (stage.value === 'recording') {
        voiceSession.begin()
      }
    })()
      .catch((cause: unknown) => {
        if (current !== generation || disposed) return
        voiceSession.abort()
        errorCause.value = cause
        error.value = errorText(cause, deps.describeError)
        stage.value = 'review'
      })
      .finally(() => {
        if (starting === pending) starting = undefined
      })
    starting = pending
    await pending
  }

  /**
   * Records again from a step: the command and the values given stay, the rest
   * is spoken anew. What was heard goes to the history
   */
  const recordFrom = async (
    commandId: string | undefined,
    parameters: Record<string, string>
  ) => {
    const wasReview = stage.value === 'review'
    const heard = liveTranscriptText(liveTranscript.value)
    if (!wasReview && heard.trim())
      void deps.saveTranscript?.(heard).catch(() => undefined)
    await cancel()
    if (disposed) return
    await start({ commandId, parameters })
  }

  /** There is a step of the command to go back to before leaving the window */
  const canStepBack = computed(
    () => stage.value === 'recording' && Boolean(activeCommand.value)
  )

  /**
   * Goes one step back during recording: a spoken value or the command is
   * dropped and spoken anew. False when there is no step to go back to
   */
  const stepBack = async (): Promise<boolean> => {
    if (!canStepBack.value) return false
    const heard = activeOpenParameters.value.filter(
      (param) => activeParameters.value[param.name]
    )
    const last = heard[heard.length - 1]
    if (!last) {
      await recordFrom(undefined, {})
      return true
    }
    const values = { ...activeParameters.value }
    delete values[last.name]
    await recordFrom(activeCommand.value!.id, values)
    return true
  }

  const cancel = () => {
    const unsaved =
      stage.value === 'recording' || stage.value === 'finishing'
        ? liveTranscriptText(liveTranscript.value)
        : inputText.value || transcript.value
    if (unsaved.trim()) {
      deps.onTranscriptChange?.(unsaved)
      deps.endDraft?.()
    }
    generation += 1
    voiceSession.abort()
    controller?.abort()
    stage.value = 'idle'
    error.value = ''
    errorCause.value = undefined
    transcript.value = ''
    inputText.value = ''
    selected.value = undefined
    pinnedCommandId.value = undefined
    pinnedParameters.value = {}
    pinnedTextOffset.value = 0
    liveTranscript.value = createLiveTranscriptState()
    const pending = starting
    stopping = stopping
      .then(async () => {
        await deps.cancelDictation()
        if (pending) {
          await pending
          await deps.cancelDictation()
        }
      })
      .catch(() => undefined)
    return stopping
  }
  return {
    stage,
    autoStopWarning,
    recordingPhase,
    activeCandidate,
    activeCommand,
    activeParameters,
    activeParameter,
    pinnedCommandId,
    pinnedParameters,
    transcript,
    liveTranscript,
    inputText,
    selected,
    error,
    errorCause,
    routes,
    catalogRoutes,
    unavailableReason: (command: CommandConfig) =>
      commandUnavailableReason(command, deps.operations),
    resolution,
    failedParameter,
    catalog,
    command,
    inputIssue,
    discardedText,
    canRun,
    canRunLive,
    activeSelectionUse,
    selectionUse,
    activeRunsOnSelection,
    isRunningOnSelection,
    choose,
    chooseCommand,
    clearCommand,
    setParameter,
    pinCommand,
    pinParameter,
    clearParameter,
    context,
    setContext: (ctx?: VoiceCommandContext) => {
      explicitContext.value = ctx
    },
    run,
    start,
    finish,
    cancel,
    /**
     * Starts the current step of the recording over, e.g. in another language:
     * the command and the values already heard stay, the step being spoken is
     * heard anew. What was heard goes to the history
     */
    restart: async () => {
      if (stage.value !== 'recording') return
      const commandId = activeCommand.value?.id
      await recordFrom(
        commandId,
        commandId ? { ...activeParameters.value } : {}
      )
    },
    canStepBack,
    stepBack,
    cancelRun,
    dispose() {
      disposed = true
      void cancel().catch(() => undefined)
      voiceSession.dispose()
    },
  }
}
