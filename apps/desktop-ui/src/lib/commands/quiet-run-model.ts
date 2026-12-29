import { errorMessage } from '@tyco/shared/value-guards'
import type { CommandConfig, QuietRunEvent, UserConfig } from '@tyco/shared'

import { type CommandRunSessionDependencies } from './command-run-session'
import { normalizeCommands } from './command-config'
import { COMMAND_TIMED_OUT_CODE } from './command-run-limit'
import { commandRunRecord, logCommandRun } from './command-run-record'
import type {
  InvocationOptions,
  InvocationOutcome,
} from '../invocation/invocation-types'

type QuietRunDependencies = Pick<
  CommandRunSessionDependencies,
  'claim' | 'finish' | 'takesText' | 'logRun' | 'reportError'
> & {
  applyUserConfig?: (
    config: UserConfig
  ) => (() => void) | void | Promise<(() => void) | void>
  run: (
    command: CommandConfig,
    text: string,
    options: InvocationOptions
  ) => Promise<InvocationOutcome>
}

export function createQuietRunModel(deps: QuietRunDependencies) {
  let active: { id: string; controller: AbortController } | undefined

  const finishSafe = async (jobId: string, outcome: InvocationOutcome) => {
    try {
      return await deps.finish(jobId, outcome)
    } catch (error) {
      deps.reportError?.(error)
      return undefined
    }
  }

  const run = async ({ jobId }: QuietRunEvent) => {
    if (active?.id === jobId) return
    active?.controller.abort()
    const controller = new AbortController()
    active = { id: jobId, controller }
    let claimed = false
    let releaseConfig: (() => void) | void = undefined
    try {
      const payload = await deps.claim(jobId)
      if (!payload) return
      claimed = true
      if (controller.signal.aborted) {
        await finishSafe(jobId, { success: false, cancelled: true })
        return
      }
      releaseConfig = await deps.applyUserConfig?.(payload.userConfig)
      if (controller.signal.aborted) {
        await finishSafe(jobId, { success: false, cancelled: true })
        return
      }
      const command = normalizeCommands(payload.userConfig.commands).find(
        (item) => item.id === payload.commandId
      )
      if (!command) {
        await finishSafe(jobId, {
          success: false,
          message: 'Command is unavailable',
        })
        return
      }
      let outcome: InvocationOutcome
      if (
        payload.text == null &&
        payload.input == null &&
        deps.takesText(command)
      ) {
        outcome = {
          success: false,
          code: 'InputRequired',
          message: 'This command requires input',
        }
      } else {
        outcome = await deps.run(command, payload.text ?? '', {
          source: 'external',
          output: 'return',
          input: payload.input,
          ...(payload.selectionText !== undefined
            ? { context: { selectionText: payload.selectionText } }
            : {}),
          signal: controller.signal,
          isQuiet: true,
        })
      }
      if (controller.signal.aborted && !outcome.cancelled) {
        outcome = { success: false, cancelled: true }
      }
      const final = (await finishSafe(jobId, outcome)) ?? outcome
      if (!final.cancelled || final.code === COMMAND_TIMED_OUT_CODE)
        logCommandRun(
          deps,
          commandRunRecord(command, 'external', payload.text ?? null, final)
        )
    } catch (error) {
      if (controller.signal.aborted) {
        if (claimed) {
          await finishSafe(jobId, { success: false, cancelled: true })
        }
      } else {
        deps.reportError?.(error)
        if (claimed) {
          await finishSafe(jobId, {
            success: false,
            message: errorMessage(error),
          })
        }
      }
    } finally {
      releaseConfig?.()
      if (active?.id === jobId) active = undefined
    }
  }

  return {
    run,
    abort(id: string) {
      if (active?.id === id) active.controller.abort()
    },
    dispose() {
      active?.controller.abort()
    },
  }
}
