import type { CommandConfig } from '@tyco/shared'
import { errorMessage } from '@tyco/shared/value-guards'
import { defineStore } from 'pinia'
import { onScopeDispose, watch } from 'vue'
import { configProfileKey } from '../lib/ai-profiles/profile-ref'
import { translate } from '../lib/i18n'
import {
  PROFILE_COMMAND_OPERATION_ID,
  profileCommandOperationConfigOf,
} from '../lib/profile-commands/profile-command-config'
import { describeDictationError } from '../lib/stt/dictation-error'
import { useDictationActions } from '../composables/use-dictation-actions'
import { usePluginVoiceCommands } from '../composables/use-plugin-voice-commands'
import { createVoiceCommandModel } from '../lib/voice-commands/voice-command-model'
import { effectiveVoiceCommands } from '../lib/voice-commands/effective-voice-commands'
import { createCommandRunner } from '../lib/commands/command-runner'
import { commandLabel } from '../lib/commands/command-runtime'
import {
  isVoiceCommand,
  voiceInputIssue,
} from '../lib/voice-commands/voice-resolver'
import { commandRunRecord } from '../lib/commands/command-run-record'
import {
  COMMAND_TIMED_OUT_CODE as TIMED_OUT_CODE,
  runWithinCommandLimit,
} from '../lib/commands/command-run-limit'
import type { InvocationOutcome } from '../lib/invocation/invocation-types'
import { resolveSink } from '../lib/invocation/result-sinks'
import { useInvocationRunnerDependencies } from './invocations'
import { useDesktopStore } from './desktop'
import { useIpcStore } from './ipc'
import { useOperationsStore } from './operations'
import { useHistoryStore } from './history'
import { historyOperationOf } from '../lib/history/history-operation'

export const useVoiceCommandsStore = defineStore('voiceCommands', () => {
  const ipc = useIpcStore()
  const desktop = useDesktopStore()
  const history = useHistoryStore()
  const tools = useOperationsStore()
  const runner = createCommandRunner(
    // the result replaces the voice window: the command has already run
    useInvocationRunnerDependencies({ isResultFinal: true })
  )

  const pluginVoiceCommands = usePluginVoiceCommands()

  /** The commands of the user, then the voice calls the app and plugins bring */
  const effectiveCommands = (): readonly CommandConfig[] =>
    effectiveVoiceCommands(desktop.userConfig, pluginVoiceCommands())

  const draftSession = history.createInputSession(() => undefined, 'voice', {
    text: '',
    inputKind: 'voice',
  })
  let lastDraftText = ''

  const model = createVoiceCommandModel({
    commands: effectiveCommands,
    operations: tools,
    ...useDictationActions(),
    describeError: (cause) => describeDictationError(cause, translate),
    onTranscriptChange: (text) => {
      lastDraftText = text
      draftSession.update(text)
    },
    saveTranscript: (text) => {
      lastDraftText = text
      draftSession.update(text)
      return draftSession.flush()
    },
    endDraft: () => {
      draftSession.end()
      lastDraftText = ''
    },
    forgetTranscript: () => {
      draftSession.end()
      lastDraftText = ''
    },
    run: async (command, text, signal, context, parameters) => {
      if (signal.aborted) return { success: false, cancelled: true }
      const current = effectiveCommands().find((item) => item.id === command.id)
      if (
        !current ||
        !isVoiceCommand(current, tools) ||
        voiceInputIssue(current, text, tools, context, parameters)
      )
        return { success: false }
      const label = commandLabel(current)
      const instruction = { text: label, inputKind: 'voice' as const }
      // the transcript is taken once: a second run is an entry of its own
      const transcriptText = lastDraftText
      lastDraftText = ''
      const transcript = await draftSession.claim()
      const historyText = text.trim() ? text : transcriptText || label
      const operation = historyOperationOf(current.operationId)
      const profileId =
        current.operationId === PROFILE_COMMAND_OPERATION_ID
          ? configProfileKey(
              profileCommandOperationConfigOf(current.operationConfig)
            ) || undefined
          : undefined
      const sourceId = await history
        .saveEditorHistory({
          ...(transcript.id && { id: transcript.id }),
          text: historyText,
          kind: 'source',
          ...(operation ? { operation } : {}),
          origin: 'voice',
          instruction,
          ...(profileId ? { profileId } : {}),
        })
        .then((id) => {
          transcript.finish(true)
          return id
        })
        .catch(() => {
          transcript.finish(false)
          return null
        })
      if (signal.aborted) {
        await history
          .saveSourceFailure(sourceId, { kind: 'cancelled' })
          .catch(() => undefined)
        return { success: false, cancelled: true }
      }
      let producedOutput: string | undefined
      // the named parameters come as the input, as an agent gives them;
      // the run is bounded by the limit shared by all command runs
      const limited = await runWithinCommandLimit(
        desktop.userConfig?.commandRunTimeoutSec,
        signal,
        // a run that throws is a failed one: its source and its log say so
        (runSignal): Promise<InvocationOutcome> =>
          runner
            .run(current, text, {
              source: 'voice',
              signal: runSignal,
              notifyFailure: false,
              onOutput: (output) => {
                producedOutput = output
              },
              ...(context ? { context } : {}),
              ...(Object.keys(parameters).length ? { parameters } : {}),
            })
            .catch((cause: unknown): InvocationOutcome => ({
              success: false,
              message: errorMessage(cause),
            }))
      )
      const rawOutcome: InvocationOutcome = limited.isTimedOut
        ? {
            success: false,
            code: TIMED_OUT_CODE,
            message: translate('commandRun.timedOut', {
              seconds: String(limited.seconds),
            }),
          }
        : limited.value
      const outcome: InvocationOutcome =
        !rawOutcome.success && !rawOutcome.cancelled && rawOutcome.messageKey
          ? {
              ...rawOutcome,
              message:
                rawOutcome.message &&
                rawOutcome.message !== rawOutcome.messageKey
                  ? `${translate(rawOutcome.messageKey)}: ${rawOutcome.message}`
                  : translate(rawOutcome.messageKey),
            }
          : rawOutcome
      const sink = resolveSink(current, {
        source: 'voice',
        output: tools.get(current.operationId)?.voiceOutputAction,
      })
      const outputText = producedOutput ?? outcome.output
      if (outcome.success) {
        if (outputText?.trim()) {
          await history
            .saveSourceResult(sourceId, outputText)
            .catch(() => undefined)
          if (sink === 'insertIntoWindow' || sink === 'copyToClipboard') {
            await history.saveOutput(outputText, 'voice').catch(() => undefined)
          }
        } else {
          // nothing came out: the run is done with its source.
          await history
            .markSourceApplied({ id: sourceId })
            .catch(() => undefined)
        }
      } else if (outcome.cancelled || signal.aborted) {
        await history
          .saveSourceFailure(sourceId, { kind: 'cancelled' })
          .catch(() => undefined)
      } else {
        await history
          .saveSourceFailure(sourceId, {
            kind: limited.isTimedOut ? 'timeout' : 'error',
            ...(outcome.message && !limited.isTimedOut
              ? { message: outcome.message }
              : {}),
          })
          .catch(() => undefined)
      }
      await ipc
        .call('log_command_run', {
          record: commandRunRecord(current, 'voice', text, outcome),
        })
        .catch(() => undefined)
      return outcome
    },
  })
  const stopInputWatch = watch(model.inputText, (text) => {
    if (model.stage.value === 'review' && text.trim()) {
      lastDraftText = text
      draftSession.update(text)
    }
  })
  onScopeDispose(() => {
    stopInputWatch()
    model.dispose()
    draftSession.dispose()
  })
  return model
})
