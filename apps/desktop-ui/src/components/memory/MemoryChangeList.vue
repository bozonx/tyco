<template>
  <StateMessage
    v-if="isLoading && changes.length === 0"
    density="compact"
    kind="loading"
    :message="t('common.inProgress')"
  />
  <p v-else-if="changes.length === 0" class="memory-changes-empty">
    {{ emptyText }}
  </p>
  <ul v-else class="memory-changes">
    <li
      v-for="change in changes"
      :key="`${change.journalFile}:${change.timestampMs}:${change.file}`"
      class="memory-change"
    >
      <div class="memory-change-meta">
        <AppIcon
          :icon="MEMORY_CHANGE_ICONS[change.kind]"
          size="sm"
          aria-hidden="true"
        />
        <span class="truncate">{{
          t(MEMORY_CHANGE_LABEL_KEYS[change.kind])
        }}</span>
        <Badge
          interactive
          class="memory-change-file"
          :tone="change.file === selectedFile ? 'accent' : 'neutral'"
          :title="fileActionLabel"
          :aria-label="`${fileActionLabel}: ${change.file}`"
          :aria-pressed="
            selectedFile === undefined
              ? undefined
              : change.file === selectedFile
          "
          @click="emit('selectFile', change.file)"
        >
          <span class="truncate">{{ change.file }}</span>
        </Badge>
        <time
          class="memory-change-time"
          :datetime="new Date(change.timestampMs).toISOString()"
        >
          {{ formatMemoryChangeTime(change.timestampMs, locale) }}
        </time>
      </div>
      <div
        v-if="summaries.get(change)?.text"
        class="memory-change-text"
        :class="{ 'is-removal': summaries.get(change)?.isRemoval }"
      >
        {{ summaries.get(change)?.text }}
      </div>
    </li>
  </ul>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import {
  MEMORY_CHANGE_ICONS,
  MEMORY_CHANGE_LABEL_KEYS,
  formatMemoryChangeTime,
  summarizeMemoryChange,
} from '../../lib/ai-profiles/memory-journal-model'
import AppIcon from '../common/AppIcon.vue'
import Badge from '../common/Badge.vue'
import StateMessage from '../common/StateMessage.vue'
import type { ProfileMemoryJournalEntry } from '@tyco/shared'

/**
 * The latest changes of a profile's memory, each naming its memory file. The
 * file button opens memory settings from the chat sidebar and filters by file
 * within memory settings.
 */
const props = defineProps<{
  changes: readonly ProfileMemoryJournalEntry[]
  isLoading: boolean
  emptyText: string
  /** What a click on a file does, e.g. "Open the file" */
  fileActionLabel: string
  /** The file the list is filtered by; the file buttons toggle it when given */
  selectedFile?: string
}>()

const emit = defineEmits<{ (e: 'selectFile', file: string): void }>()

const { t, locale } = useI18n()

const summaries = computed(
  () =>
    new Map(
      props.changes.map((change) => [change, summarizeMemoryChange(change)])
    )
)
</script>

<style scoped>
.memory-changes-empty {
  margin: 0;
  color: var(--app-text-muted);
  font-size: var(--text-caption);
}

.memory-changes {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  margin: 0;
  padding: 0;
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

.memory-change-file {
  min-width: 0;
  max-width: 10rem;
  flex-shrink: 1;
  cursor: pointer;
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
</style>
