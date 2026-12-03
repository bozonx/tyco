<template>
  <div class="dialog-recording-player" aria-live="off">
    <HistoryFilePlayer
      :file="recordingFileItem"
      :is-active="props.isActive"
      @toggle="emit('toggle')"
      @stop="emit('stop')"
    />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useSoundCaptureActivity } from '../../composables/use-sound-capture-activity'
import { convertFileSrc } from '../../lib/desktop/window'
import type { HistoryListItemFile } from '../../lib/history/history-list-types'
import { createRecordingMediaUrl } from '../../lib/history/recording-media-url'
import { useDialogStore } from '../../stores/dialog'
import { useIpcStore } from '../../stores/ipc'
import HistoryFilePlayer from '../history/HistoryFilePlayer.vue'

const props = withDefaults(
  defineProps<{
    dialogId: string
    file: string
    isMissing?: boolean
    isIncomplete?: boolean
    isActive?: boolean
  }>(),
  { isMissing: false, isIncomplete: false, isActive: undefined }
)

const emit = defineEmits<{ (e: 'toggle'): void; (e: 'stop'): void }>()

const { t } = useI18n()
const dialog = useDialogStore()
const ipcStore = useIpcStore()
const isSoundCaptured = useSoundCaptureActivity()

const isPlayDisabled = computed(
  () => dialog.areLanguagesLocked || isSoundCaptured.value
)

const recordingFileItem = computed<HistoryListItemFile>(() => ({
  name: props.file,
  isMissing: props.isMissing,
  missingLabel: t('history.recordingNotFound'),
  ...(props.isIncomplete && { note: t('history.recordingIncomplete') }),
  playback: {
    source: async () => {
      const { dialogId, file } = props
      const url = createRecordingMediaUrl(dialogId, file, convertFileSrc)
      if (!url.startsWith('tyco-media:')) return { url }
      const result = await ipcStore.call('dialog_recording_stream_url', {
        dialogId,
        file,
      })
      if (!result.success || !result.result) {
        throw new Error(result.error ?? 'Could not stream recording')
      }
      return { url: result.result }
    },
    playTitle: t('history.playRecording'),
    stopTitle: t('history.stopRecording'),
    speedTitle: t('history.playbackSpeed'),
    disabledTitle: isPlayDisabled.value
      ? t('history.playRecordingWhileCapturing')
      : undefined,
    unavailableLabel: t('history.recordingUnplayable'),
  },
}))
</script>

<style scoped>
.dialog-recording-player {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2xs);
  max-width: 100%;
}
</style>
