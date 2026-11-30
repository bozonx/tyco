<template>
  <!-- `voice-bar`: the input region keeps it clickable, see `QuickOverlay` -->
  <RecordingBarFrame
    class="voice-bar listen-bar"
    :label="t('listen.title')"
    collapse-mode="listen"
    :class="{ 'is-stopped': isStopped }"
  >
    <div class="listen-bar-header">
      <OverlayDragHandle />
      <span class="listen-bar-title">
        <AppIcon icon="mdi:volume-high" />
        {{ t('listen.title') }}
      </span>
      <InfoTooltip
        class="listen-bar-info"
        :text="t('listen.privacyHint')"
        :aria-label="t('listen.privacyHintLabel')"
        placement="top"
        align="end"
      />
      <ListenSourcePicker
        :source="model.source.value"
        :app-label="activeAppLabel"
        :disabled="
          isFinishing || model.isStarting.value || model.isSwitching.value
        "
        @select="onSelectSource"
        @switch-mode="emit('switch-mode')"
      />
      <SttLanguagePicker
        placement="top"
        align="right"
        :disabled="isFinishing"
        :has-text="hasText"
        target="computer"
        @change="emit('language-change')"
      />
      <OverlayEscButton
        v-if="hasBack"
        mode="back"
        class="listen-bar-back"
        :disabled="isFinishing"
        @click="emit('back')"
      />
      <OverlayCloseButton
        class="listen-bar-close"
        :has-back="hasBack"
        :disabled="isFinishing"
        @click="void model.close()"
      />
    </div>
    <RecordingStoppedNotice
      v-if="isStopped"
      :kind="model.phase.value === 'failed' ? 'error' : 'empty'"
      :message="
        model.phase.value === 'failed'
          ? model.errorText.value
          : t('listen.nothingRecognized')
      "
      :hint="
        model.phase.value === 'empty' ? t('listen.nothingHeardHint') : undefined
      "
      source="system"
    />
    <div
      v-else-if="notice"
      class="listen-bar-notice"
      :class="{ 'is-error': isErrorNotice }"
      role="status"
      aria-live="polite"
    >
      <span>{{ notice }}</span>
      <Button
        v-if="
          model.isWaiting.value && model.source.value.kind === 'application'
        "
        size="xs"
        variant="ghost"
        @click="onSelectSource(SYSTEM_MIX_SOURCE)"
      >
        {{ t('listen.useSystemMix') }}
      </Button>
    </div>
    <LiveTranscript
      v-if="!isStopped"
      class="voice-bar-transcript"
      :committed="model.transcript.value.committed"
      :draft="model.transcript.value.draft"
      :placeholder="transcriptPlaceholder"
      :is-finishing="isFinishing"
    />
    <template #footer="{ isCollapsed }">
      <div class="voice-bar-footer">
        <div v-if="!isStopped" class="voice-bar-wave">
          <AudioWaveform
            layout="inline"
            icon="mdi:volume-high"
            :level="audioLevel"
            :peak="audioPeak"
            :duration-ms="recordingDurationMs"
            :is-transcribing="isFinishing"
            :auto-stop-deadline-ms="
              isStopped ? undefined : model.autoStopWarning.value?.deadlineMs
            "
          />
        </div>

        <CompactTranscript
          v-if="isCollapsed && !isStopped"
          :text="liveTranscriptText(model.transcript.value)"
        />
        <StoppedRecordingActions
          v-if="isStopped"
          class="listen-bar-actions"
          :capabilities="{
            canRetry: model.canRetry.value,
            canOpenSettings: model.canOpenSettings.value,
          }"
          @retry="void model.retry()"
          @open-settings="emit('open-settings')"
        />
        <div v-else class="listen-bar-actions">
          <ShortcutButton
            size="sm"
            :keys="['Space', 'Enter']"
            :title="
              stopHotkey
                ? t('menu.repeatGlobalHotkey', { hotkey: stopHotkey })
                : undefined
            "
            variant="primary"
            :loading="isFinishing"
            @click="void model.stop()"
          >
            {{ isFinishing ? t('common.inProgress') : t('menu.finish') }}
          </ShortcutButton>
        </div>
      </div>
    </template>
  </RecordingBarFrame>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import {
  type ListenModel,
  SYSTEM_MIX_SOURCE,
} from '../../lib/listen/listen-model'
import { liveTranscriptText } from '../../lib/stt/live-transcript'
import AppIcon from '../common/AppIcon.vue'
import Button from '../common/Button.vue'
import InfoTooltip from '../common/InfoTooltip.vue'
import OverlayCloseButton from '../overlay/OverlayCloseButton.vue'
import OverlayEscButton from '../overlay/OverlayEscButton.vue'
import ShortcutButton from '../overlay/ShortcutButton.vue'
import OverlayDragHandle from '../quick/OverlayDragHandle.vue'
import AudioWaveform from '../voice/AudioWaveform.vue'
import CompactTranscript from '../voice/CompactTranscript.vue'
import LiveTranscript from '../voice/LiveTranscript.vue'
import RecordingBarFrame from '../voice/RecordingBarFrame.vue'
import RecordingStoppedNotice from '../voice/RecordingStoppedNotice.vue'
import StoppedRecordingActions from '../voice/StoppedRecordingActions.vue'
import SttLanguagePicker from '../voice/SttLanguagePicker.vue'
import ListenSourcePicker from './ListenSourcePicker.vue'
import type { CaptureSource } from '@tyco/shared'

const props = defineProps<{
  model: ListenModel
  audioLevel: number
  audioPeak: number
  recordingDurationMs: number
  /** The listening hotkey, which stops the recording too */
  stopHotkey?: string
  appLabel?: string
  hasBack?: boolean
}>()
const emit = defineEmits<{
  (e: 'switch-mode'): void
  (e: 'language-change'): void
  (e: 'open-settings'): void
  (e: 'back'): void
}>()
const { t } = useI18n()

const hasText = computed(() =>
  Boolean(liveTranscriptText(props.model.transcript.value).trim())
)

const pickedLabel = ref<{ appId: string; label: string }>()
const activeAppLabel = computed(() => {
  if (props.model.source.value.kind !== 'application') return undefined
  const appId = props.model.source.value.appId
  if (pickedLabel.value?.appId === appId) return pickedLabel.value.label
  return props.appLabel
})

function onSelectSource(next: CaptureSource, label?: string) {
  if (next.kind === 'application' && label) {
    pickedLabel.value = { appId: next.appId, label }
  } else {
    pickedLabel.value = undefined
  }
  void props.model.selectSource(next)
}

const isStopped = computed(() =>
  ['empty', 'failed'].includes(props.model.phase.value)
)
const isFinishing = computed(() => props.model.phase.value === 'finishing')

const isWaitingForApp = computed(
  () =>
    props.model.isWaiting.value &&
    props.model.source.value.kind === 'application'
)

const transcriptPlaceholder = computed(() =>
  isWaitingForApp.value
    ? t('listen.waitingPlaceholder')
    : t('listen.listeningPlaceholder')
)

const isErrorNotice = computed(
  () =>
    !props.model.isSourceLost.value &&
    !isWaitingForApp.value &&
    Boolean(props.model.errorText.value)
)

const notice = computed(() => {
  const { source, isSourceLost, errorText } = props.model
  if (isSourceLost.value) return t('listen.sourceLost')
  if (isWaitingForApp.value && source.value.kind === 'application')
    return t('listen.waitingFor', {
      app: activeAppLabel.value ?? source.value.appId,
    })
  return errorText.value
})
</script>

<style scoped>
.listen-bar {
  min-height: 9.5rem;
  max-height: 15rem;
}

.listen-bar.is-stopped {
  min-height: 0;
}

.listen-bar-back {
  margin-left: auto;
}

.listen-bar-close {
  flex-shrink: 0;
}

.listen-bar-header:not(:has(.listen-bar-back)) .listen-bar-close {
  margin-left: auto;
}

.listen-bar-header {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  flex-shrink: 0;
  min-width: 0;
}

.listen-bar-title {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2xs, 0.25rem);
  font-weight: 600;
  color: var(--color-base-content);
  white-space: nowrap;
  flex-shrink: 0;
}

.listen-bar-info {
  flex-shrink: 0;
}

.listen-bar-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-xs) var(--space-sm);
  min-width: 0;
  font-size: var(--text-sm, 0.875rem);
  color: var(--app-text-muted);
}

.listen-bar-notice.is-error {
  color: var(--color-error);
}

.listen-bar .voice-bar-transcript {
  flex: 1 1 auto;
  min-height: 2.5rem;
  max-height: 6rem;
  padding: var(--space-xs) var(--space-sm);
}

.voice-bar-footer {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  flex-shrink: 0;
  padding-top: var(--space-xs);
  border-top: 1px solid var(--app-border-subtle);
}

.voice-bar-wave {
  flex: 0 1 18rem;
  min-width: 0;
}

.listen-bar-actions {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  margin-left: auto;
  flex-shrink: 0;
  --shortcut-flex: 0 0 auto;
  --shortcut-width: auto;
}
</style>
