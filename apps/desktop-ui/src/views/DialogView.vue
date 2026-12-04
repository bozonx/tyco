<template>
  <div class="dialog-view">
    <div class="dialog-toolbar-slot">
      <DialogToolbar :class="{ invisible: dialog.hasSelection }" />
      <DialogSelectionToolbar
        v-if="dialog.hasSelection"
        class="dialog-selection-overlay"
      />
    </div>
    <InlineNotice
      v-if="showHeadphonesNotice"
      class="dialog-headphones-notice"
      kind="info"
      density="compact"
      icon="mdi:headphones"
      :message="t('dialog.headphonesNotice')"
    >
      <Button size="xs" variant="ghost" @click="confirmHeadphonesNotice">{{
        t('dialog.headphonesNoticeConfirm')
      }}</Button>
    </InlineNotice>
    <InlineNotice
      v-if="dialog.errorText"
      class="dialog-error"
      :kind="dialog.errorKind"
      :announcement="dialog.errorKind === 'error' ? 'assertive' : 'polite'"
      density="compact"
      :message="dialog.errorText"
    >
      <Button
        v-if="dialog.canFixInSettings"
        size="xs"
        @click="openSttSettings"
        >{{ t('common.openSettings') }}</Button
      >
      <IconButton
        class="dialog-error-dismiss"
        size="xs"
        icon="mdi:close"
        :label="t('common.close')"
        :title="t('common.close')"
        @click="dialog.dismissError()"
      />
    </InlineNotice>
    <div class="dialog-content">
      <div ref="dialogBodyRef" class="dialog-body">
        <ContentSearchBar
          v-if="dialog.isSearchOpen"
          v-model="contentSearch.query.value"
          v-model:match-case="contentSearch.matchCase.value"
          :count="contentSearch.count.value"
          :active-index="contentSearch.activeIndex.value"
          :placeholder="t('dialog.searchInDialog')"
          @next="contentSearch.next"
          @prev="contentSearch.previous"
          @close="dialog.closeSearch"
        />
        <DialogFeed
          :items="dialog.feedItems"
          :is-bubble="true"
          :is-translation-only="dialog.config.isTranslationOnly"
          :translation-lang="dialog.effectiveTranslationLanguage || undefined"
          :can-retry-translation="Boolean(dialog.translationModel)"
          :translation-errors="dialog.translationErrors"
          :dialog-id="dialog.currentDialogId"
          :recording-exists="dialog.recordingExists"
          :incomplete-recording-files="dialog.incompleteRecordingFiles"
          :selected-turn-ids="dialog.selectedTurnIds"
          :selection-include-me="dialog.selectionIncludeMe"
          :use-translation="dialog.selectionUseTranslation"
          @retry="retryTranslation"
          @select-turn="
            (id, isShift) => dialog.toggleTurnSelection(id, isShift)
          "
          @toggle-single-turn="(id) => dialog.toggleSingleTurn(id)"
          @select-range-up-to="(id) => dialog.selectRangeUpToTurn(id)"
          @select-turns="
            (ids, anchorId) => dialog.setSelectedTurnIds(ids, anchorId)
          "
          @clear-selection="() => dialog.clearSelection()"
          @copy-turn-text="(id) => dialog.copyTurnText(id)"
          @copy-turn-translation="(id) => dialog.copyTurnTranslation(id)"
        >
          <template #empty>
            <StateMessage
              class="dialog-empty"
              :icon="emptyIcon"
              :title="emptyTitle"
              :message="emptyMessage"
            >
              <p v-if="dialog.hasMicrophone" class="dialog-empty-hint">
                <AppIcon icon="mdi:headphones" size="sm" class="shrink-0" />
                <span>{{ t('dialog.emptyHeadphonesHint') }}</span>
              </p>
            </StateMessage>
          </template>
        </DialogFeed>
      </div>
      <button
        v-if="dialog.isHistoryOpen"
        type="button"
        tabindex="-1"
        class="history-backdrop"
        :aria-label="t('common.close')"
        @pointerdown="preventMouseFocus"
        @click="dialog.isHistoryOpen = false"
      />
      <DialogHistoryPanel
        v-if="dialog.isHistoryOpen"
        class="dialog-history-drawer"
        :autofocus-search="isViewMounted"
        @navigate="closeMobileHistory"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'

import AppIcon from '../components/common/AppIcon.vue'
import Button from '../components/common/Button.vue'
import ContentSearchBar from '../components/common/ContentSearchBar.vue'
import IconButton from '../components/common/IconButton.vue'
import InlineNotice from '../components/common/InlineNotice.vue'
import StateMessage from '../components/common/StateMessage.vue'
import DialogFeed from '../components/dialog/DialogFeed.vue'
import DialogHistoryPanel from '../components/dialog/DialogHistoryPanel.vue'
import DialogSelectionToolbar from '../components/dialog/DialogSelectionToolbar.vue'
import DialogToolbar from '../components/dialog/DialogToolbar.vue'
import { useContentSearch } from '../composables/use-content-search'
import { useI18n } from '../composables/use-i18n'
import { preventMouseFocus } from '../lib/ui/focus'
import { appNavigation } from '../navigation'
import { useDialogStore } from '../stores/dialog'

const RECORDING_CHECK_INTERVAL_MS = 15_000

const dialog = useDialogStore()
// history open when the page opens does not take the focus; opened later, its search does
const isViewMounted = ref(false)
onMounted(() => (isViewMounted.value = true))
const { t } = useI18n()
const dialogBodyRef = ref<HTMLElement | null>(null)
const contentSearch = useContentSearch({ containerRef: dialogBodyRef })

watch(
  () => dialog.isSearchOpen,
  (open) => {
    if (open) contentSearch.open()
    else contentSearch.close()
  },
  { immediate: true }
)
watch(contentSearch.isOpen, (open) => {
  if (dialog.isSearchOpen !== open) {
    if (open) dialog.openSearch()
    else dialog.closeSearch()
  }
})

// Linked recordings can synchronize outside the storage watcher's roots: a
// slow check finds them, and every return to the window does.
watch(
  () =>
    !dialog.areLanguagesLocked &&
    dialog.sessionBreaks.some((item) => item.recordingFile),
  (shouldCheck, _previous, onCleanup) => {
    if (!shouldCheck) return
    let isChecking = false
    const timer = setInterval(async () => {
      if (isChecking || document.hidden) return
      isChecking = true
      try {
        await dialog.refreshRecordingExists()
      } finally {
        isChecking = false
      }
    }, RECORDING_CHECK_INTERVAL_MS)
    const onVisible = () => {
      if (!document.hidden) void dialog.refreshRecordingExists()
    }
    document.addEventListener('visibilitychange', onVisible)
    onCleanup(() => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    })
  },
  { immediate: true }
)

const showHeadphonesNotice = computed(
  () => dialog.hasMicrophone && !dialog.config.isHeadphonesNoticeAcknowledged
)

async function confirmHeadphonesNotice() {
  await dialog.acknowledgeHeadphonesNotice()
}

// the mode turned off in the settings takes its view away
watch(
  () => dialog.isEnabled,
  (isEnabled) => {
    if (!isEnabled) void appNavigation.goToEditor()
  }
)

const emptyIcon = computed(() => {
  if (dialog.isActive) return 'mdi:waveform'
  return dialog.hasMicrophone ? 'mdi:account-voice' : 'mdi:monitor-speaker'
})

const emptyTitle = computed(() => {
  if (dialog.isActive) return t('dialog.waitingForSpeech')
  return t('dialog.emptyTitleCall')
})

const emptyMessage = computed(() => {
  if (dialog.isActive) return t('dialog.waitingForSpeechHint')
  return dialog.hasMicrophone
    ? t('dialog.emptyHintCall')
    : t('dialog.emptyHintComputer')
})

function retryTranslation(ids: string[]) {
  for (const id of ids) dialog.retryTranslation(id)
}

function openSttSettings() {
  void appNavigation.goToConfig('stt')
}

function closeMobileHistory() {
  if (window.matchMedia('(max-width: 47.5rem)').matches)
    dialog.isHistoryOpen = false
}
</script>

<style scoped>
.dialog-view {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  background-color: var(--app-surface);
}

.dialog-toolbar-slot {
  position: relative;
  flex-shrink: 0;
}

.dialog-selection-overlay {
  position: absolute;
  inset: 0;
}

.dialog-content {
  position: relative;
  flex: 1 1 0%;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: row;
}

.history-backdrop {
  display: none;
}

.dialog-history-drawer {
  flex-shrink: 0;
}

.dialog-error-dismiss {
  margin-inline-start: auto;
}

.dialog-error,
.dialog-headphones-notice {
  margin: var(--space-sm) var(--space-md) 0;
}

.dialog-body {
  position: relative;
  flex: 1 1 0%;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.dialog-empty {
  margin: auto;
  max-width: 28rem;
}

.dialog-empty-hint {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-xs);
  margin: var(--space-xs) 0 0;
  font-size: var(--text-caption);
  color: var(--app-text-faint);
  line-height: 1.4;
}

@media (max-width: 47.5rem) {
  .history-backdrop {
    display: block;
    position: absolute;
    inset: 0;
    z-index: calc(var(--z-popover) - 2);
    border: none;
    background-color: var(--app-backdrop, rgb(0 0 0 / 0.3));
    cursor: default;
  }

  .dialog-history-drawer {
    position: absolute;
    top: 0;
    bottom: 0;
    right: 0;
    left: auto;
    z-index: calc(var(--z-popover) - 1);
    box-shadow: var(--app-shadow-lg);
  }
}
</style>
