<template>
  <SettingsAccessList
    :entries="entries"
    :candidates="candidates"
    :add-label="t('settings.connectProject')"
    :empty-message="
      projects.length === 0
        ? t('settings.noProjectsYet')
        : t('settings.noConnectedProjects')
    "
    openable
    @change="requestAccessChange"
    @open="(projectId) => emit('open', projectId)"
  />
  <ConfirmModal
    :open="Boolean(projectToDisconnect)"
    :title="t('settings.disconnectProject')"
    :message="
      t('settings.disconnectProfileProjectConfirm', {
        name: projectToDisconnect?.name ?? '',
      })
    "
    :confirm-text="t('settings.disconnectProjectAction')"
    @confirm="confirmDisconnect"
    @cancel="projectToDisconnect = undefined"
  />
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import {
  type ProjectAccessLevel,
  effectiveProjectAccessLevel,
} from '../../lib/ai-profiles/project-access'
import ConfirmModal from '../common/ConfirmModal.vue'
import SettingsAccessList, {
  type AccessListCandidate,
  type AccessListEntry,
} from './SettingsAccessList.vue'
import type { AiProject, ProjectPermission } from '@tyco/shared'

const props = defineProps<{
  projects: readonly AiProject[]
  permissions: Readonly<Record<string, ProjectPermission>>
}>()
const emit = defineEmits<{
  change: [projectId: string, level: ProjectAccessLevel | undefined]
  open: [projectId: string]
}>()
const { t } = useI18n()
const projectToDisconnect = ref<AiProject>()

function requestAccessChange(
  projectId: string,
  level: ProjectAccessLevel | undefined
) {
  if (level !== undefined) {
    emit('change', projectId, level)
    return
  }
  projectToDisconnect.value = props.projects.find(
    (project) => project.id === projectId
  )
}

function confirmDisconnect() {
  const project = projectToDisconnect.value
  projectToDisconnect.value = undefined
  if (project && effectiveProjectAccessLevel(props.permissions, project.id)) {
    emit('change', project.id, undefined)
  }
}

const entries = computed<AccessListEntry[]>(() =>
  props.projects.flatMap((project) => {
    const level = effectiveProjectAccessLevel(props.permissions, project.id)
    if (!level) return []
    return [
      {
        id: project.id,
        title: project.name,
        description: project.description || undefined,
        level,
        // the profile keeps its access; the folder is set on each device
        warning:
          project.isExternal && !project.targetPath?.trim()
            ? t('settings.projectFolderNotSetOnDevice')
            : undefined,
      },
    ]
  })
)

const candidates = computed<AccessListCandidate[]>(() =>
  props.projects
    .filter(
      (project) => !effectiveProjectAccessLevel(props.permissions, project.id)
    )
    .map((project) => ({ id: project.id, label: project.name }))
)
</script>
