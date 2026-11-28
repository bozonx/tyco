<template>
  <div ref="containerRef" class="profile-memory" @focusout="onFocusout">
    <IconButton
      ref="triggerRef"
      size="sm"
      variant="ghost"
      :icon="icon"
      :label="label"
      :active="isOpen"
      :aria-expanded="isOpen"
      aria-haspopup="dialog"
      @click="toggleOpen"
    />
    <div
      v-if="isOpen"
      ref="panelRef"
      class="memory-popover"
      role="dialog"
      :aria-label="t('memoryJournal.recent')"
    >
      <div class="memory-popover-mode">{{ label }}</div>
      <h3 class="memory-popover-title">{{ t('memoryJournal.recent') }}</h3>

      <StateMessage
        v-if="isLoading && changes.length === 0"
        density="compact"
        kind="loading"
        :message="t('common.inProgress')"
      />
      <p v-else-if="changes.length === 0" class="memory-popover-empty">
        {{ t('memoryJournal.recentEmpty') }}
      </p>
      <ul v-else class="memory-changes">
        <li
          v-for="change in changes"
          :key="`${change.journalFile}:${change.timestampMs}:${change.file}`"
          class="memory-change"
        >
          <div class="memory-change-meta">
            <AppIcon :icon="MEMORY_CHANGE_ICONS[change.kind]" size="sm" />
            <span class="truncate">
              {{ t(MEMORY_CHANGE_LABEL_KEYS[change.kind]) }} · {{ change.file }}
            </span>
            <time
              class="memory-change-time"
              :datetime="new Date(change.timestampMs).toISOString()"
            >
              {{ formatTime(change.timestampMs) }}
            </time>
          </div>
          <div
            v-if="summarizeMemoryChange(change).text"
            class="memory-change-text"
            :class="{ 'is-removal': summarizeMemoryChange(change).isRemoval }"
          >
            {{ summarizeMemoryChange(change).text }}
          </div>
        </li>
      </ul>

      <div class="memory-popover-actions">
        <Button
          size="xs"
          variant="ghost"
          icon="mdi:open-in-new"
          :disabled="changes.length === 0"
          @click="journal.openLatest(profileId)"
        >
          {{ t('memoryJournal.openLatest') }}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          icon="mdi:cog-outline"
          @click="openSettings"
        >
          {{ t('chat.profileSettings') }}
        </Button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onScopeDispose, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { usePopover } from '../../composables/use-popover'
import useToast from '../../composables/use-toast'
import {
  MEMORY_CHANGE_ICONS,
  MEMORY_CHANGE_LABEL_KEYS,
  createMemoryJournalModel,
  summarizeMemoryChange,
} from '../../lib/ai-profiles/memory-journal-model'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import AppIcon from '../common/AppIcon.vue'
import Button from '../common/Button.vue'
import IconButton from '../common/IconButton.vue'
import StateMessage from '../common/StateMessage.vue'

const props = defineProps<{ profileId: string; icon: string; label: string }>()
const emit = defineEmits<{ (e: 'openSettings'): void }>()

const { t, locale } = useI18n()
const { toastError } = useToast()
const aiProfilesStore = useAiProfilesStore()
const {
  isOpen,
  containerRef,
  panelRef,
  triggerRef,
  toggle,
  close,
  onFocusout,
} = usePopover()

const journal = createMemoryJournalModel({
  listFiles: (id) => aiProfilesStore.listMemoryJournal(id),
  listChanges: (id, limit) => aiProfilesStore.listMemoryChanges(id, limit),
  open: (id, file) => aiProfilesStore.openMemoryJournal(id, file),
  clear: (id) => aiProfilesStore.deleteMemoryJournal(id),
  reportError: toastError,
})
const { changes, isLoading } = journal

/** The latest changes are read each time the popover opens */
function toggleOpen() {
  toggle()
  if (isOpen.value) void journal.loadChanges(props.profileId)
}

function openSettings() {
  close()
  emit('openSettings')
}

function formatTime(timestampMs: number) {
  const date = new Date(timestampMs)
  const isToday = date.toDateString() === new Date().toDateString()
  return new Intl.DateTimeFormat(
    locale.value,
    isToday
      ? { timeStyle: 'short' }
      : { dateStyle: 'short', timeStyle: 'short' }
  ).format(date)
}

watch(
  () => props.profileId,
  () => {
    close()
    journal.reset()
  }
)
onScopeDispose(() => journal.dispose())
</script>

<style scoped>
.profile-memory {
  position: relative;
}

.memory-popover {
  position: absolute;
  top: calc(100% + var(--space-xs));
  left: 0;
  z-index: var(--z-popover);
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  width: 20rem;
  max-width: calc(100vw - 2 * var(--space-md));
  padding: var(--space-md);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  box-shadow: var(--app-shadow-lg);
}

.memory-popover-mode {
  color: var(--app-text-muted);
  font-size: var(--text-caption);
}

.memory-popover-title {
  margin: 0;
  font-size: var(--text-control);
  font-weight: 600;
}

.memory-popover-empty {
  margin: 0;
  color: var(--app-text-muted);
  font-size: var(--text-caption);
}

.memory-changes {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  max-height: 18rem;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  list-style: none;
}

.memory-change {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.memory-change-meta {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  min-width: 0;
  color: var(--app-text-muted);
  font-size: var(--text-caption);
}

.memory-change-time {
  margin-left: auto;
  flex-shrink: 0;
}

.memory-change-text {
  overflow-wrap: anywhere;
  font-size: var(--text-control);
}

.memory-change-text.is-removal {
  color: var(--app-text-muted);
  text-decoration: line-through;
}

.memory-popover-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--space-xs);
}
</style>
