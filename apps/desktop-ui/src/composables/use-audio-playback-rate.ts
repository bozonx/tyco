import { ref } from 'vue'

import {
  readStoredPlaybackRate,
  writeStoredPlaybackRate,
} from '../lib/history/audio-playback-rate'
import { browserStorage } from '../lib/ui/browser-storage'

const sharedPlaybackRate = ref<number>(readStoredPlaybackRate(browserStorage()))

export function useAudioPlaybackRate() {
  function setPlaybackRate(rate: number) {
    sharedPlaybackRate.value = rate
    writeStoredPlaybackRate(browserStorage(), rate)
  }

  return { playbackRate: sharedPlaybackRate, setPlaybackRate }
}
