<template>
  <Teleport to="body">
    <div
      ref="panelRef"
      class="profile-card"
      role="dialog"
      :aria-label="profile.name"
      :style="style"
      :data-theme="theme"
      @pointerenter="emit('enter')"
      @pointerleave="emit('leave')"
    >
      <div class="profile-card-head">
        <span class="profile-card-name truncate">{{ profile.name }}</span>
        <span v-if="workspace" class="profile-card-workspace truncate">
          {{ t('nav.profileWorkspace', { name: workspace }) }}
        </span>
      </div>
      <p class="profile-card-abilities">
        {{
          t('nav.profileAbilities', {
            list: profileSummary.capabilitiesText(profile),
          })
        }}
      </p>

      <div class="profile-card-memory">
        <div class="profile-card-memory-mode">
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
        <div v-if="memoryMode !== 'off'" class="profile-card-changes">
          <MemoryChangeList
            :changes="changes"
            :is-loading="isLoading"
            :empty-text="t('memoryJournal.recentEmpty')"
            :file-action-label="t('memoryJournal.openFile')"
            @select-file="emit('openMemory', $event)"
          />
        </div>
      </div>

      <div class="profile-card-actions">
        <Button
          size="xs"
          variant="ghost"
          icon="mdi:brain"
          @click="emit('openMemory')"
        >
          {{ t('nav.openProfileMemory') }}
        </Button>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { type DeepReadonly, computed, onScopeDispose, ref } from 'vue'

import { useAnchoredPanel } from '../../composables/use-anchored-panel'
import { useDismissibleLayer } from '../../composables/use-dismissible-layer'
import { useI18n } from '../../composables/use-i18n'
import {
  MEMORY_MODE_ICONS,
  useProfileSummary,
} from '../../composables/use-profile-summary'
import useToast from '../../composables/use-toast'
import { createMemoryJournalModel } from '../../lib/ai-profiles/memory-journal-model'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import AppIcon from '../common/AppIcon.vue'
import Button from '../common/Button.vue'
import MemoryChangeList from '../memory/MemoryChangeList.vue'
import type { AiProfile } from '@tyco/shared'

/**
 * The card of a profile tab: what the profile can do and the latest changes of
 * its memory, each opening its memory file in the settings. It shows while the
 * pointer rests on the tab or on the card.
 */
const props = defineProps<{
  profile: DeepReadonly<AiProfile>
  anchor: HTMLElement
}>()

const emit = defineEmits<{
  (e: 'enter'): void
  (e: 'leave'): void
  (e: 'close'): void
  /** Opens the memory settings, on `file` when given */
  (e: 'openMemory', file?: string): void
}>()

const { t } = useI18n()
const { toastError } = useToast()
const aiProfilesStore = useAiProfilesStore()
const profileSummary = useProfileSummary()

const panelRef = ref<HTMLElement | null>(null)
const memoryMode = computed(() => props.profile.memoryMode ?? 'auto')
const workspace = computed(() => profileSummary.workspaceName(props.profile.id))

const { style, theme } = useAnchoredPanel({
  isOpen: () => true,
  anchor: () => props.anchor,
  panel: () => panelRef.value,
  placement: () => 'bottom',
  align: () => 'start',
})

useDismissibleLayer({
  isOpen: () => true,
  elements: () => [props.anchor, panelRef.value],
  dismiss: () => emit('close'),
  keydown: (event) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  },
})

const journal = createMemoryJournalModel({
  listFiles: (id) => aiProfilesStore.listMemoryJournal(id),
  listChanges: (id, limit) => aiProfilesStore.listMemoryChanges(id, limit),
  open: (id, file) => aiProfilesStore.openMemoryJournal(id, file),
  clear: (id) => aiProfilesStore.deleteMemoryJournal(id),
  reportError: toastError,
})
const { changes, isLoading } = journal
// read each time the card opens: the memory changes in the background
if (memoryMode.value !== 'off') void journal.loadChanges(props.profile.id)
onScopeDispose(() => journal.dispose())
</script>

<style scoped>
.profile-card {
  position: fixed;
  z-index: var(--z-popover);
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  width: 22rem;
  max-width: calc(100vw - 2 * var(--space-md));
  padding: var(--space-md);
  border: 1px solid var(--app-border);
  border-radius: var(--radius-md);
  background: var(--app-surface-raised);
  box-shadow: var(--app-shadow-lg);
  color: var(--color-base-content);
}

.profile-card-head {
  display: flex;
  align-items: baseline;
  gap: var(--space-sm);
  min-width: 0;
}

.profile-card-name {
  font-size: var(--text-control);
  font-weight: 600;
}

.profile-card-workspace,
.profile-card-abilities,
.profile-card-memory-mode {
  color: var(--app-text-muted);
  font-size: var(--text-caption);
}

.profile-card-abilities {
  margin: 0;
  overflow-wrap: anywhere;
}

.profile-card-memory {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  padding-top: var(--space-sm);
  border-top: 1px solid var(--app-border-subtle);
}

.profile-card-memory-mode {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
}

.profile-card-changes {
  max-height: 18rem;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.profile-card-actions {
  display: flex;
  justify-content: flex-end;
}
</style>
