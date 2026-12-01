<template>
  <section class="profile-memory" :aria-label="t('chat.sidebarMemory')">
    <div class="profile-memory-row">
      <h2 class="profile-memory-heading">
        <button type="button" class="profile-memory-link" @click="openMemory()">
          {{ t('chat.sidebarMemory') }} <span aria-hidden="true">→</span>
        </button>
        <span
          v-if="memoryMode === 'read-only'"
          class="profile-memory-indicator"
          role="img"
          :aria-label="t('settings.profileMemoryModeReadOnly')"
          :title="t('settings.profileMemoryModeReadOnly')"
        >
          <AppIcon icon="mdi:eye-outline" size="sm" aria-hidden="true" />
        </span>
      </h2>
      <IconButton
        size="xs"
        variant="ghost"
        icon="mdi:cog-outline"
        :label="t('nav.settings') + ' · ' + t('chat.sidebarMemory')"
        @click="openMemory()"
      />
    </div>
    <div v-if="memoryMode !== 'off'" class="profile-memory-changes">
      <MemoryChangeList
        :changes="changes"
        :is-loading="isLoading"
        :empty-text="t('memoryJournal.recentEmpty')"
        :file-action-label="t('memoryJournal.openFile')"
        @select-file="openMemory"
      />
    </div>
  </section>
</template>

<script setup lang="ts">
import { type DeepReadonly, computed, onScopeDispose, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import useToast from '../../composables/use-toast'
import { createMemoryJournalModel } from '../../lib/ai-profiles/memory-journal-model'
import { appNavigation } from '../../navigation'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import { useMenuModalsStore } from '../../stores/menu-modals'
import AppIcon from '../common/AppIcon.vue'
import IconButton from '../common/IconButton.vue'
import MemoryChangeList from '../memory/MemoryChangeList.vue'
import type { AiProfile } from '@tyco/shared'

const props = defineProps<{ profile: DeepReadonly<AiProfile> }>()

const { t } = useI18n()
const { toastError } = useToast()
const aiProfilesStore = useAiProfilesStore()
const menuModalsStore = useMenuModalsStore()

const memoryMode = computed(() => props.profile.memoryMode ?? 'auto')

function openMemory(file?: string) {
  menuModalsStore.closeAll()
  void appNavigation.goToProfileMemory(props.profile.id, file)
}

const journal = createMemoryJournalModel({
  listFiles: (id) => aiProfilesStore.listMemoryJournal(id),
  listChanges: (id, limit) => aiProfilesStore.listMemoryChanges(id, limit),
  open: (id, file) => aiProfilesStore.openMemoryJournal(id, file),
  clear: (id) => aiProfilesStore.deleteMemoryJournal(id),
  reportError: toastError,
})
const { changes, isLoading } = journal
watch(
  [() => props.profile.id, memoryMode],
  ([profileId, mode]) => {
    if (mode !== 'off') void journal.loadChanges(profileId)
  },
  { immediate: true }
)
onScopeDispose(() => journal.dispose())
</script>

<style scoped>
.profile-memory {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: var(--space-sm);
  overflow: auto;
  overscroll-behavior: contain;
  overflow-wrap: anywhere;
}

.profile-memory-row {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
}

.profile-memory-row > :first-child {
  flex: 1;
  min-width: 0;
}

.profile-memory-heading {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  margin: 0;
  font-size: var(--text-control);
  font-weight: 600;
}

.profile-memory-link {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.profile-memory-indicator {
  display: inline-flex;
  align-items: center;
  color: var(--app-text-muted);
}
</style>
