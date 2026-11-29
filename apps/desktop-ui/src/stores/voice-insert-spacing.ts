import { defineStore } from 'pinia'
import { markRaw } from 'vue'

import { createVoiceInsertSpacing } from '../lib/stt/voice-insert-spacing'

/**
 * Separates dictations inserted one after another into the same window. It
 * outlives the voice screen: each dictation opens it anew
 */
export const useVoiceInsertSpacingStore = defineStore(
  'voiceInsertSpacing',
  () => ({ spacing: markRaw(createVoiceInsertSpacing({ now: Date.now })) })
)
