<template>
  <section class="profile-info" :aria-label="profile.name">
    <div class="profile-info-head">
      <div class="profile-info-row">
        <span class="profile-info-name">{{ profile.name }}</span>
        <IconButton
          size="xs"
          variant="ghost"
          icon="mdi:cog-outline"
          :label="t('nav.settings')"
          @click="openSettings(profileTab(profile.id))"
        />
      </div>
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

    <div class="profile-info-projects">
      <div class="profile-info-row">
        <strong>{{ t('settings.projectsTitle') }}</strong>
        <Button
          size="xs"
          variant="ghost"
          icon="mdi:plus"
          @click="openCreateProject"
        >
          {{ t('settings.createProject') }}
        </Button>
      </div>
      <p v-if="!projects.length" class="profile-info-abilities">
        {{ t('settings.noConnectedProjects') }}
      </p>
      <ul v-else class="profile-info-project-list">
        <li
          v-for="project in projects"
          :key="project.id"
          class="profile-info-row"
        >
          <span class="profile-info-project-name">{{ project.name }}</span>
          <IconButton
            size="xs"
            variant="ghost"
            icon="mdi:message-plus-outline"
            :disabled="isGenerating"
            :label="t('chat.newProjectChat')"
            @click="emit('start-project-chat', project.id)"
          />
          <IconButton
            size="xs"
            variant="ghost"
            icon="mdi:folder-open-outline"
            :disabled="
              project.isExternal &&
              (project.isFolderUnavailable || !project.targetPath?.trim())
            "
            :label="t('settings.projectFolderOpen')"
            @click="openFolder(project.id)"
          />
          <IconButton
            size="xs"
            variant="ghost"
            icon="mdi:cog-outline"
            :label="t('nav.settings')"
            @click="openSettings(projectTab(project.id))"
          />
        </li>
      </ul>
      <SettingsCreateProjectModal
        v-model:open="isCreatingProject"
        :create="createProject"
      >
        <FieldCheckbox
          :model-value="linkCurrentChat"
          @update:model-value="linkCurrentChat = $event"
          :label="t('chat.linkCurrentProject')"
          :disabled="isGenerating"
        />
      </SettingsCreateProjectModal>
    </div>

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
import {
  type DeepReadonly,
  computed,
  onMounted,
  onScopeDispose,
  ref,
  watch,
} from 'vue'

import { useI18n } from '../../composables/use-i18n'
import {
  MEMORY_MODE_ICONS,
  useProfileSummary,
} from '../../composables/use-profile-summary'
import useToast from '../../composables/use-toast'
import type { ProjectForm } from '../../lib/ai-profiles/ai-projects-model'
import { createMemoryJournalModel } from '../../lib/ai-profiles/memory-journal-model'
import { workspaceOfRef } from '../../lib/ai-profiles/profile-ref'
import { effectiveProjectAccessLevel } from '../../lib/ai-profiles/project-access'
import { profileTab, projectTab } from '../../lib/settings/settings-navigation'
import { appNavigation } from '../../navigation'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import { useMenuModalsStore } from '../../stores/menu-modals'
import AppIcon from '../common/AppIcon.vue'
import Button from '../common/Button.vue'
import FieldCheckbox from '../common/FieldCheckbox.vue'
import IconButton from '../common/IconButton.vue'
import MemoryChangeList from '../memory/MemoryChangeList.vue'
import SettingsCreateProjectModal from '../settings/SettingsCreateProjectModal.vue'
import type { AiProfile } from '@tyco/shared'

const props = defineProps<{
  profile: DeepReadonly<AiProfile>
  isGenerating?: boolean
  chatId?: string
}>()
const emit = defineEmits<{
  'start-project-chat': [id: string]
  'link-project': [id: string, chatId: string | undefined]
}>()

const { t } = useI18n()
const { toastError } = useToast()
const aiProfilesStore = useAiProfilesStore()
const profileSummary = useProfileSummary()

const memoryMode = computed(() => props.profile.memoryMode ?? 'auto')
const workspace = computed(() => profileSummary.workspaceName(props.profile.id))

const menuModalsStore = useMenuModalsStore()

onMounted(() => void aiProfilesStore.loadAll())
watch(
  () => props.isGenerating,
  (isGenerating, wasGenerating) => {
    if (wasGenerating && !isGenerating) void aiProfilesStore.loadAll()
  }
)

const isCreatingProject = ref(false)
const projects = computed(() =>
  aiProfilesStore.projects
    .filter(
      (project) =>
        workspaceOfRef(project.id) === workspaceOfRef(props.profile.id) &&
        effectiveProjectAccessLevel(
          props.profile.projectPermissions,
          project.id
        )
    )
    .sort((first, second) => (second.lastUsedAt ?? 0) - (first.lastUsedAt ?? 0))
)

const linkCurrentChat = ref(false)
function openCreateProject() {
  linkCurrentChat.value = false
  isCreatingProject.value = true
}
async function createProject(data: ProjectForm) {
  const chatId = props.chatId
  const shouldLink = linkCurrentChat.value && !props.isGenerating
  const project = await aiProfilesStore.createProfileProject(
    props.profile.id,
    data
  )
  if (shouldLink) emit('link-project', project.id, chatId)
  return project
}

function openSettings(tab: string) {
  menuModalsStore.closeAll()
  void appNavigation.goToConfig(tab)
}

async function openFolder(projectId: string) {
  try {
    await aiProfilesStore.openProjectFolder(projectId)
    await aiProfilesStore.loadAll()
  } catch (error) {
    toastError(error)
  }
}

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

.profile-info-row {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
}

.profile-info-row > :first-child {
  flex: 1;
  min-width: 0;
}

.profile-info-project-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.profile-info-project-name {
  font-size: var(--text-caption);
}

.profile-info-projects,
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
