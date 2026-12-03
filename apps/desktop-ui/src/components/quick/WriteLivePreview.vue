<template>
  <div
    class="write-live-preview"
    :class="[
      `status-${status}`,
      { 'is-clickable': canAccept, 'is-changed': isChanged },
    ]"
    role="status"
    aria-live="polite"
    @mousedown.prevent
    @click="handleClick"
  >
    <div class="write-live-header">
      <div class="write-live-tag">
        <AppIcon
          v-if="status === 'loading'"
          icon="mdi:loading"
          size="xs"
          class="animate-spin text-primary"
        />
        <AppIcon
          v-else-if="status === 'error'"
          icon="mdi:alert-circle-outline"
          size="xs"
          class="text-warning"
        />
        <AppIcon
          v-else
          icon="mdi:creation-outline"
          size="xs"
          class="text-primary"
        />
        <span class="write-live-label">{{ t('write.livePreview') }}</span>
      </div>
      <span v-if="status === 'loading'" class="write-live-status">
        {{ t('write.liveCorrecting') }}
      </span>
      <div v-else-if="status === 'error'" class="write-live-error">
        <span class="write-live-status is-error">
          {{ t('write.liveCorrectionFailed') }}
        </span>
        <button
          type="button"
          class="write-live-hint"
          @keydown.enter.stop
          @keydown.space.stop
          @click.stop="emit('insertOriginal')"
        >
          {{ t('write.insertOriginal') }}
        </button>
      </div>
      <button
        v-else-if="canAccept"
        type="button"
        class="write-live-hint"
        @keydown.enter.stop
        @keydown.space.stop
        @click.stop="handleClick"
      >
        {{ t('write.clickToApply') }}
      </button>
      <span v-else-if="text && !isChanged" class="write-live-status text-muted">
        {{ t('write.alreadyCorrected') }}
      </span>
    </div>

    <div v-if="text || status !== 'error'" class="write-live-body">
      <!-- a failed request leaves the earlier correction, now outdated -->
      <span
        v-if="text"
        class="write-live-text"
        :class="{ 'is-stale': status === 'error' }"
        >{{ text }}</span
      >
      <span v-else class="write-live-placeholder">
        {{ t('write.liveCorrecting') }}
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import type { LiveCorrectionStatus } from '../../lib/quick-input/live-correction'
import AppIcon from '../common/AppIcon.vue'

const props = defineProps<{
  status: LiveCorrectionStatus
  text: string
  originalText: string
}>()

const emit = defineEmits<{
  (e: 'accept', text: string): void
  (e: 'insertOriginal'): void
}>()

const { t } = useI18n()

const isChanged = computed(() => {
  return props.text !== props.originalText
})

const canAccept = computed(() => {
  return props.status === 'ready' && Boolean(props.text) && isChanged.value
})

function handleClick() {
  if (canAccept.value) {
    emit('accept', props.text)
  }
}
</script>

<style scoped>
.write-live-preview {
  display: flex;
  flex-direction: column;
  gap: var(--space-2xs);
  padding: 0.375rem 0.625rem;
  border: 1px solid var(--app-border);
  border-radius: var(--radius-lg);
  background-color: var(--app-quick-surface);
  backdrop-filter: var(--app-quick-backdrop);
  box-shadow: var(--app-shadow-sm);
  font-size: var(--text-caption);
  color: var(--app-text);
  transition:
    border-color var(--transition-fast),
    background-color var(--transition-fast);
  max-height: 8rem;
  overflow-y: auto;
  overscroll-behavior: contain;
  user-select: text;
}

.write-live-preview.is-clickable {
  cursor: pointer;
}

.write-live-preview.is-clickable:hover {
  border-color: var(--color-primary);
  background-color: var(--app-hover);
}

.write-live-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-xs);
  font-size: var(--text-micro);
  color: var(--app-text-muted);
}

.write-live-tag {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2xs);
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}

.write-live-hint {
  font-size: var(--text-micro);
  color: var(--color-primary);
}

.write-live-status {
  font-size: var(--text-micro);
}

.write-live-status.is-error {
  color: var(--color-warning);
}

.write-live-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-xs);
}

.write-live-body {
  line-height: var(--editor-line-height);
  white-space: pre-wrap;
  word-break: break-word;
}

.write-live-text {
  color: var(--color-base-content);
}

.write-live-text.is-stale {
  color: var(--app-text-muted);
}

.write-live-placeholder {
  color: var(--app-text-muted);
  font-style: italic;
}
</style>
