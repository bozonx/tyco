<template>
  <section class="profile-info" :aria-label="profile.name">
    <div class="profile-info-head">
      <span class="profile-info-name">{{ profile.name }}</span>
      <span v-if="workspace" class="profile-info-workspace">
        {{ t('nav.profileWorkspace', { name: workspace }) }}
      </span>
    </div>
    <p class="profile-info-abilities">
      {{
        t('nav.profileAbilities', {
          list: profileSummary.capabilitiesText(profile),
        })
      }}
    </p>

    <div class="profile-info-memory">
      <div class="profile-info-memory-mode">
        <AppIcon
          :icon="MEMORY_MODE_ICONS[memoryMode]"
          size="sm"
          aria-hidden="true"
        />
        <span>
          {{
            t('nav.profileMemory', {
              mode: t(profileSummary.memoryModeKey[memoryMode]),
            })
          }}
        </span>
      </div>
      <div v-if="memoryMode !== 'off'" class="profile-info-changes">
        <MemoryChangeList
          :changes="changes"
          :is-loading="isLoading"
          :empty-text="t('memoryJournal.recentEmpty')"
          :file-action-label="t('memoryJournal.openFile')"
          @select-file="openMemory"
        />
      </div>
    </div>

    <div class="profile-info-actions">
      <Button size="xs" variant="ghost" icon="mdi:brain" @click="openMemory()">
        {{ t('nav.openProfileMemory') }}
      </Button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { type DeepReadonly, computed, onScopeDispose, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import {
  MEMORY_MODE_ICONS,
  useProfileSummary,
} from '../../composables/use-profile-summary'
import useToast from '../../composables/use-toast'
import { createMemoryJournalModel } from '../../lib/ai-profiles/memory-journal-model'
import { appNavigation } from '../../navigation'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import { useMenuModalsStore } from '../../stores/menu-modals'
import AppIcon from '../common/AppIcon.vue'
import Button from '../common/Button.vue'
import MemoryChangeList from '../memory/MemoryChangeList.vue'
import type { AiProfile } from '@tyco/shared'

const props = defineProps<{ profile: DeepReadonly<AiProfile> }>()

const { t } = useI18n()
const { toastError } = useToast()
const aiProfilesStore = useAiProfilesStore()
const profileSummary = useProfileSummary()

const memoryMode = computed(() => props.profile.memoryMode ?? 'auto')
const workspace = computed(() => profileSummary.workspaceName(props.profile.id))

const menuModalsStore = useMenuModalsStore()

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
  memoryMode,
  (mode) => {
    if (mode !== 'off') void journal.loadChanges(props.profile.id)
  },
  { immediate: true }
)
onScopeDispose(() => journal.dispose())
</script>

<style scoped>
.profile-info {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: var(--space-sm);
  overflow: auto;
  overscroll-behavior: contain;
  overflow-wrap: anywhere;
}

.profile-info-head {
  display: flex;
  flex-direction: column;
}

.profile-info-name {
  font-size: var(--text-control);
  font-weight: 600;
}

.profile-info-workspace,
.profile-info-abilities,
.profile-info-memory-mode {
  color: var(--app-text-muted);
  font-size: var(--text-caption);
}

.profile-info-abilities {
  margin: 0;
  overflow-wrap: anywhere;
}

.profile-info-memory {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  padding-top: var(--space-sm);
  border-top: 1px solid var(--app-border-subtle);
}

.profile-info-memory-mode {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
}

.profile-info-actions {
  display: flex;
  justify-content: flex-end;
}
</style>
