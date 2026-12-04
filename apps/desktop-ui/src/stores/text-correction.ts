import { defineStore } from 'pinia'
import { onScopeDispose, watch } from 'vue'
import { useDesktopStore } from './desktop'

import { useLlmStore } from './llm'
import {
  CorrectionAbortedError,
  createQuickCorrection,
} from '../lib/quick-input/quick-correction'
import { createLiveCorrection } from '../lib/quick-input/live-correction'
import { withCorrectionTimeout } from '../lib/correction/correction-timeout'
import type { LlmConfig } from '@tyco/shared'

/** The part of the LLM settings a correction depends on */
const correctionSettingsKey = (llm: LlmConfig | undefined) =>
  JSON.stringify([
    llm?.providers,
    llm?.models,
    llm?.modelMode,
    llm?.commonModelId,
    llm?.customTaskModels,
    llm?.tasks.correction,
  ])

/**
 * The one corrector of the window, under the `core.correct` tool and the
 * correction steps alike: a correction made in advance for the quick input is
 * reused by whatever asks for the same text
 */
export const useTextCorrectionStore = defineStore('textCorrection', () => {
  const { correctText } = useLlmStore().actions

  const corrector = createQuickCorrection({
    // errors are shown by whoever needed the result
    correct: withCorrectionTimeout((text, signal) =>
      correctText(text, { signal, notifyError: false })
    ),
  })

  const liveCorrector = createLiveCorrection({
    correct: (text, signal) =>
      correctText(text, { signal, notifyError: false }),
  })

  const getCachedCorrection = (text: string): string | undefined =>
    corrector.getCachedCorrection(text) ??
    liveCorrector.getCachedCorrection(text)

  const correct = async (
    text: string,
    signal: AbortSignal
  ): Promise<string> => {
    if (signal.aborted) throw new CorrectionAbortedError()
    const liveCached = liveCorrector.getCachedCorrection(text)
    if (liveCached !== undefined) return liveCached
    return corrector.correct(text, signal)
  }

  const desktop = useDesktopStore()
  watch(
    // the models, the connection and the correction rule; not the models
    // picked for the chat or the quick request
    () => correctionSettingsKey(desktop.userConfig.llm),
    () => {
      corrector.invalidate()
      liveCorrector.invalidate()
    },
    { flush: 'sync' }
  )
  onScopeDispose(() => {
    corrector.dispose()
    liveCorrector.dispose()
  })

  return {
    correct,
    getCachedCorrection,
    schedulePrecorrection: corrector.schedulePrecorrection,
    cancelPrecorrection: corrector.cancelPrecorrection,

    getCachedLiveCorrection: liveCorrector.getCachedCorrection,
    liveStatus: liveCorrector.status,
    liveCorrectedText: liveCorrector.correctedText,
    liveResolvedText: liveCorrector.resolvedText,
    handleLiveInput: liveCorrector.handleInput,
    getFinalCorrection: liveCorrector.getFinalCorrection,
    cancelLive: liveCorrector.cancel,
    resetLive: liveCorrector.reset,
  }
})
