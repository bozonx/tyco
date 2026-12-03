import type {
  EditorHistoryInstruction,
  EditorHistoryOrigin,
} from '@tyco/shared'

import { createInputHistorySession } from './input-history-session'
import type { HistoryApi } from './history-call'
import { createEditorHistoryModel } from './editor-history'
import { createChatHistoryModel } from './chat-history'
export type { HistoryApi } from './history-call'

export function createHistoryModel(
  historyApi: HistoryApi,
  reportError: (error: unknown) => void
) {
  const inputFlushes = new Set<() => Promise<unknown>>()
  const editor = createEditorHistoryModel(historyApi)
  const sessions = new Set<ReturnType<typeof createInputHistorySession>>()
  return {
    createInputSession: (
      reportSaveError: (error: unknown) => void,
      origin?: EditorHistoryOrigin,
      instruction?: EditorHistoryInstruction
    ) => {
      const session = createInputHistorySession({
        save: editor.saveEditorHistory,
        origin,
        instruction,
        reportError: reportSaveError,
        onDrained: () => {
          sessions.delete(session)
          inputFlushes.delete(session.flush)
          session.stop()
        },
      })
      sessions.add(session)
      inputFlushes.add(session.flush)
      return session
    },
    dispose: () => {
      for (const session of sessions) session.stop()
      sessions.clear()
      inputFlushes.clear()
    },
    registerInputFlush: (flush: () => Promise<unknown>) => {
      inputFlushes.add(flush)
      return () => {
        inputFlushes.delete(flush)
      }
    },
    flushInputs: async () => {
      // A failed promotion can return a draft to its input session.
      await editor.flushWrites()
      const results = await Promise.allSettled(
        [...inputFlushes].map((flush) => flush())
      )
      await editor.flushWrites()
      return results.every((result) => result.status === 'fulfilled')
    },
    ...editor,
    loadEditorHistory: async () => {
      if (sessions.size > 0) {
        await Promise.allSettled(
          [...sessions].map((session) => session.whenSettled())
        )
      }
      return editor.loadEditorHistory()
    },
    ...createChatHistoryModel(historyApi, reportError),
  }
}
