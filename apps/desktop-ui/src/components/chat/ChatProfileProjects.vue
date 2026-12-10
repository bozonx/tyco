<template>
  <section class="profile-projects" :aria-label="t('settings.projectsTitle')">
    <div class="profile-projects-row profile-files-row">
      <strong>{{ t('settings.profileFilesTitle') }}</strong>
      <IconButton
        size="xs"
        variant="ghost"
        icon="mdi:folder-open-outline"
        :label="t('settings.openProfileFolder')"
        @click="openProfileFolder"
      />
    </div>
    <div class="profile-projects-row">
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
    <p v-if="!projects.length" class="profile-projects-empty">
      {{ t('settings.noConnectedProjects') }}
    </p>
    <ul v-else class="profile-projects-list">
      <li
        v-for="project in projects"
        :key="project.id"
        class="profile-projects-row"
        :class="{ 'is-current-project': project.id === currentProjectRef }"
        :aria-current="project.id === currentProjectRef ? 'true' : undefined"
      >
        <div class="profile-projects-name">
          {{ project.name }}
          <Button
            v-if="isProjectFolderUnavailable(project)"
            class="h-auto min-h-(--control-size-xs) max-w-full py-1"
            size="xs"
            variant="ghost"
            icon="mdi:alert-outline"
            :title="t('chat.projectSettings')"
            @click="openSettings(projectTab(project.id))"
          >
            <span class="text-left">{{
              t('chat.projectFolderUnavailable')
            }}</span>
          </Button>
        </div>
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
          :disabled="isProjectFolderUnavailable(project)"
          :label="t('settings.projectFolderOpen')"
          @click="openFolder(project.id)"
        />
        <DropdownMenu
          size="xs"
          square
          hide-chevron
          icon="mdi:dots-horizontal"
          :title="t('common.more')"
          align="right"
          :items="getProjectMenuItems(project.id)"
        />
      </li>
    </ul>
    <SettingsCreateProjectModal
      v-model:open="isCreatingProject"
      :create="createProject"
    />
  </section>
</template>

<script setup lang="ts">
import { type DeepReadonly, computed, onMounted, ref, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import useToast from '../../composables/use-toast'
import type { ProjectForm } from '../../lib/ai-profiles/ai-projects-model'
import { joinRef, workspaceOfRef } from '../../lib/ai-profiles/profile-ref'
import {
  effectiveProjectAccessLevel,
  isProjectFolderUnavailable,
} from '../../lib/ai-profiles/project-access'
import { projectTab } from '../../lib/settings/settings-navigation'
import { appNavigation } from '../../navigation'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import { useMenuModalsStore } from '../../stores/menu-modals'
import Button from '../common/Button.vue'
import DropdownMenu, { type DropdownMenuItem } from '../common/DropdownMenu.vue'
import IconButton from '../common/IconButton.vue'
import SettingsCreateProjectModal from '../settings/SettingsCreateProjectModal.vue'
import type { AiProfile } from '@tyco/shared'

const props = defineProps<{
  profile: DeepReadonly<AiProfile>
  isGenerating?: boolean
  projectId?: string
}>()
const emit = defineEmits<{
  'start-project-chat': [id: string]
  'open-project-chats': [id: string]
}>()

const { t } = useI18n()
const { toastError } = useToast()
const aiProfilesStore = useAiProfilesStore()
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

function openCreateProject() {
  isCreatingProject.value = true
}

function createProject(data: ProjectForm) {
  return aiProfilesStore.createProfileProject(props.profile.id, data)
}

const currentProjectRef = computed(() =>
  props.projectId
    ? joinRef(workspaceOfRef(props.profile.id), props.projectId)
    : undefined
)

function openSettings(tab: string) {
  menuModalsStore.closeAll()
  void appNavigation.goToConfig(tab)
}

function getProjectMenuItems(projectId: string): DropdownMenuItem[] {
  return [
    {
      label: t('chat.openProjectChats'),
      icon: 'mdi:message-text-outline',
      action: () => emit('open-project-chats', projectId),
    },
    {
      label: t('nav.settings'),
      icon: 'mdi:cog-outline',
      action: () => openSettings(projectTab(projectId)),
    },
  ]
}

async function openProfileFolder() {
  try {
    await aiProfilesStore.openWorkspaceDir(props.profile.id)
  } catch (error) {
    toastError(error)
  }
}

async function openFolder(projectId: string) {
  try {
    await aiProfilesStore.openProjectFolder(projectId)
    await aiProfilesStore.loadAll()
  } catch (error) {
    toastError(error)
  }
}
</script>

<style scoped>
.profile-projects {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: var(--space-sm);
  overflow: auto;
  overscroll-behavior: contain;
  overflow-wrap: anywhere;
}

.profile-files-row {
  padding-bottom: var(--space-sm);
  border-bottom: 1px solid var(--app-border-subtle);
}

.profile-projects-row {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
}

.profile-projects-row > :first-child {
  flex: 1;
  min-width: 0;
}

.profile-projects-empty {
  margin: 0;
  color: var(--app-text-muted);
  font-size: var(--text-caption);
  overflow-wrap: anywhere;
}

.profile-projects-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.profile-projects-name {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  font-size: var(--text-caption);
}
</style>
