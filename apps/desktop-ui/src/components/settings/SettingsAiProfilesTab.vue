<template>
  <div class="settings-stack">
    <div class="workspace-bar">
      <SegmentedControl
        size="sm"
        :label="t('settings.aiWorkspaces.workspace')"
        :model-value="activeWorkspace.workspaceId"
        :options="workspaceOptions"
        data-testid="workspace-switcher"
        :sortable-from="1"
        @update:model-value="selectWorkspace"
        @move="moveWorkspace"
      />
      <SettingsWorkspaceAttach @attached="selectWorkspace" />
    </div>

    <template v-if="!isActiveConnected">
      <StateMessage
        :message="t('settings.workspaceNotConnected')"
        data-testid="workspace-not-connected"
      />
      <SettingsWorkspaceSection :workspace="activeWorkspace" />
    </template>
    <template v-else>
      <SettingsSection
        :title="t('settings.aiProfilesTab')"
        :info="t('settings.aiProfilesHint')"
      >
        <template #actions>
          <Button
            size="sm"
            variant="primary"
            icon="mdi:plus"
            @click="showCreateProfileModal = true"
          >
            {{ t('settings.newProfile') }}
          </Button>
        </template>

        <div class="settings-section-content">
          <StateMessage
            v-if="activeProfiles.length === 0"
            density="compact"
            :message="t('settings.noProfilesYet')"
          />
          <template v-else>
            <div>
              <div class="settings-entity-list">
                <SettingsEntityItem
                  v-for="profile in activeProfiles"
                  :key="profile.id"
                  :title="profile.name"
                  :description="describeProfile(profile)"
                  openable
                  @open="navigate(profileTab(profile.id))"
                >
                  <template #actions>
                    <Button
                      size="xs"
                      variant="ghost"
                      square
                      icon="mdi:folder-open-outline"
                      :title="t('settings.openProfileFolder')"
                      :aria-label="t('settings.openProfileFolder')"
                      @click="openProfileFolder(profile.id)"
                    />
                    <DropdownMenu
                      size="xs"
                      square
                      hide-chevron
                      align="right"
                      icon="mdi:dots-vertical"
                      :title="t('commands.moreActions')"
                      :items="profileMenuItems(profile)"
                    />
                  </template>
                </SettingsEntityItem>
              </div>
            </div>
          </template>
        </div>
      </SettingsSection>

      <SettingsSection
        :title="t('settings.projectsTitle')"
        :info="t('settings.projectsHint')"
      >
        <template #actions>
          <Button
            size="sm"
            variant="primary"
            icon="mdi:plus"
            @click="openCreateProject()"
          >
            {{ t('settings.newProject') }}
          </Button>
        </template>

        <div class="settings-section-content">
          <SegmentedControl
            v-model="projectSortOrder"
            :label="t('settings.projectSortOrder')"
            :options="projectSortOptions"
            size="sm"
          />
          <InlineNotice
            v-if="projectsWithoutFolder.length > 1"
            density="compact"
            kind="warning"
            :message="
              t('settings.projectsWithoutFolder', {
                count: projectsWithoutFolder.length,
              })
            "
          />
          <StateMessage
            v-if="activeProjects.length === 0"
            density="compact"
            :message="t('settings.noProjectsYet')"
          />
          <template v-else>
            <div>
              <div class="settings-entity-list">
                <SettingsEntityItem
                  v-for="project in activeProjects"
                  :key="project.id"
                  :title="project.name"
                  :description="describeProject(project)"
                  :metadata="describeProjectActivity(project)"
                  openable
                  @open="navigate(projectTab(project.id))"
                >
                  <Badge
                    :tone="
                      projectProfileCounts.get(project.id)
                        ? 'neutral'
                        : 'warning'
                    "
                  >
                    {{
                      t('settings.projectProfileCount', {
                        count: projectProfileCounts.get(project.id) ?? 0,
                      })
                    }}
                  </Badge>
                  <Badge v-if="project.isExternal" tone="accent">
                    {{ t('settings.projectBadgeExternal') }}
                  </Badge>
                  <template #actions>
                    <Button
                      v-if="!isWithoutFolder(project)"
                      size="xs"
                      variant="ghost"
                      square
                      icon="mdi:folder-open-outline"
                      :title="t('settings.projectFolderOpen')"
                      :aria-label="t('settings.projectFolderOpen')"
                      @click="openProjectFolder(project)"
                    />
                    <DropdownMenu
                      size="xs"
                      square
                      hide-chevron
                      align="right"
                      icon="mdi:dots-vertical"
                      :title="t('commands.moreActions')"
                      :items="projectMenuItems(project)"
                    />
                  </template>
                </SettingsEntityItem>
              </div>
            </div>
          </template>
        </div>
      </SettingsSection>

      <SettingsWorkspaceHistorySection :workspace="activeWorkspace" />
      <SettingsWorkspaceSection :workspace="activeWorkspace" />
    </template>

    <SettingsCreateEntityModal
      :open="showCreateProfileModal"
      :title="t('settings.newProfile')"
      :label="t('settings.profileName')"
      :confirm-text="t('settings.createProfile')"
      :is-submitting="isCreatingProfile"
      @submit="handleCreateProfile"
      @close="showCreateProfileModal = false"
    />

    <SettingsCreateProjectModal
      v-model:open="showCreateProjectModal"
      :create="createProject"
      @created="navigate(projectTab($event.id))"
    >
      <FieldRow
        v-if="profiles.some(inActiveWorkspace)"
        vertical
        :separator="false"
        :label="t('settings.projectProfileAccess')"
      >
        <FieldCheckbox
          v-for="profile in profiles.filter(inActiveWorkspace)"
          :key="profile.id"
          :label="profile.name"
          :model-value="projectProfileIds.includes(profile.id)"
          @update:model-value="
            projectProfileIds = $event
              ? [...projectProfileIds, profile.id]
              : projectProfileIds.filter((id) => id !== profile.id)
          "
        />
      </FieldRow>
    </SettingsCreateProjectModal>

    <SettingsMoveToWorkspaceModal
      :kind="entityToMove?.kind ?? 'profile'"
      :entity="entityToMove"
      :is-submitting="isMoving"
      :command-warning="
        entityToMove?.kind === 'profile' ? commandWarning(entityToMove.id) : ''
      "
      @confirm="handleMove"
      @close="entityToMove = null"
    />

    <ConfirmModal
      :open="showDuplicateProfileConfirm"
      :title="t('settings.duplicateProfile')"
      :message="
        t('settings.duplicateProfileConfirm', {
          name: profileToDuplicate?.name ?? '',
        })
      "
      :confirm-text="t('settings.duplicateProfile')"
      @confirm="handleDuplicateProfile"
      @cancel="showDuplicateProfileConfirm = false"
    />

    <ConfirmModal
      :open="showDeleteProfileConfirm"
      :title="t('settings.deleteProfile')"
      :message="deleteProfileMessage"
      :confirm-text="t('settings.deleteProfile')"
      @confirm="handleDeleteProfile"
      @cancel="showDeleteProfileConfirm = false"
    />

    <ConfirmModal
      :open="showDeleteProjectConfirm"
      :title="
        projectToDelete?.isExternal
          ? t('settings.disconnectProject')
          : t('settings.deleteProject')
      "
      :message="
        t(
          projectToDelete?.isExternal
            ? 'settings.disconnectProjectConfirm'
            : 'settings.deleteInternalProjectConfirm',
          { name: projectToDelete?.name ?? '' }
        )
      "
      :confirm-text="
        projectToDelete?.isExternal
          ? t('settings.disconnectProjectAction')
          : t('settings.deleteProjectWithFiles')
      "
      :danger="!projectToDelete?.isExternal"
      @confirm="handleDeleteProject"
      @cancel="showDeleteProjectConfirm = false"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import { useBusyAction } from '../../composables/use-busy-action'
import { useI18n } from '../../composables/use-i18n'
import { useSettingsContext } from '../../composables/use-settings-context'
import useToast from '../../composables/use-toast'
import type { ProjectForm } from '../../lib/ai-profiles/ai-projects-model'
import {
  moveTargets,
  profilesLosingProject,
} from '../../lib/ai-profiles/entity-move'
import { splitRef, workspaceOfRef } from '../../lib/ai-profiles/profile-ref'
import { isProjectEmpty } from '../../lib/ai-profiles/project-files'
import { workspaceLabel } from '../../lib/ai-profiles/workspace-groups'
import { commandsForProfile } from '../../lib/profile-commands/profile-command-config'
import { profileTab, projectTab } from '../../lib/settings/settings-navigation'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import { useSettingsSessionStore } from '../../stores/settings-session'
import Badge from '../common/Badge.vue'
import Button from '../common/Button.vue'
import ConfirmModal from '../common/ConfirmModal.vue'
import DropdownMenu, { type DropdownMenuItem } from '../common/DropdownMenu.vue'
import FieldCheckbox from '../common/FieldCheckbox.vue'
import FieldRow from '../common/FieldRow.vue'
import InlineNotice from '../common/InlineNotice.vue'
import SegmentedControl from '../common/SegmentedControl.vue'
import StateMessage from '../common/StateMessage.vue'
import SettingsCreateEntityModal from './SettingsCreateEntityModal.vue'
import SettingsCreateProjectModal from './SettingsCreateProjectModal.vue'
import SettingsEntityItem from './SettingsEntityItem.vue'
import SettingsMoveToWorkspaceModal from './SettingsMoveToWorkspaceModal.vue'
import SettingsSection from './SettingsSection.vue'
import SettingsWorkspaceAttach from './SettingsWorkspaceAttach.vue'
import SettingsWorkspaceHistorySection from './SettingsWorkspaceHistorySection.vue'
import SettingsWorkspaceSection from './SettingsWorkspaceSection.vue'
import type { AiProject, WorkspaceInfo } from '@tyco/shared'

const { t, locale } = useI18n()
const { navigate, draft } = useSettingsContext()
const { toastError, toastKey } = useToast()
const aiProfilesStore = useAiProfilesStore()
const session = useSettingsSessionStore()

const profiles = computed(() => aiProfilesStore.profiles)
const projects = computed(() => aiProfilesStore.projects)

/** The workspace shown; the main one when the chosen one is gone */
const activeWorkspace = computed<WorkspaceInfo>(
  () =>
    aiProfilesStore.workspaces.find(
      (workspace) => workspace.workspaceId === session.lastWorkspaceId
    ) ??
    aiProfilesStore.workspaces.find((workspace) => workspace.isMain) ?? {
      workspaceId: '',
      name: '',
      path: '',
      isMain: true,
      status: 'connected',
      isWritableByOthers: false,
      chatHistory: {},
    }
)
const isActiveConnected = computed(
  () => activeWorkspace.value.status === 'connected'
)
const workspaceOptions = computed(() =>
  (aiProfilesStore.workspaces.length
    ? aiProfilesStore.workspaces
    : [activeWorkspace.value]
  ).map((workspace) => ({
    id: workspace.workspaceId,
    name: workspaceLabel(workspace, t('settings.aiWorkspaces.main')),
    icon: workspace.status === 'connected' ? undefined : 'mdi:alert-outline',
  }))
)
/** Drags an attached workspace; the main one stays first */
async function moveWorkspace(from: number, to: number) {
  if (!(await aiProfilesStore.moveAttachedWorkspace(from, to)))
    toastKey('settings.saveFailed', 'error')
}
function selectWorkspace(workspaceId: string) {
  session.lastWorkspaceId = workspaceId
}
const inActiveWorkspace = (item: { id: string }) =>
  workspaceOfRef(item.id) === activeWorkspace.value.workspaceId
const activeProfiles = computed(() => profiles.value.filter(inActiveWorkspace))
const projectSortOrder = computed({
  get: () => draft.value.aiVaults?.projectSortOrder ?? 'activity',
  set: (order: 'activity' | 'name') => {
    draft.value.aiVaults.projectSortOrder = order
  },
})
const projectSortOptions = computed(() => [
  { id: 'activity' as const, name: t('settings.projectSortActivity') },
  { id: 'name' as const, name: t('settings.projectSortName') },
])
const activeProjects = computed(() => {
  const collator = new Intl.Collator(locale?.value)
  return projects.value.filter(inActiveWorkspace).sort((first, second) => {
    const activity = (second.lastUsedAt ?? 0) - (first.lastUsedAt ?? 0)
    return (
      (projectSortOrder.value === 'activity' && activity) ||
      collator.compare(first.name, second.name)
    )
  })
})
const projectProfileCounts = computed(
  () =>
    new Map(
      activeProjects.value.map((project) => [
        project.id,
        profilesLosingProject(project.id, profiles.value).length,
      ])
    )
)
const activityDateFormat = computed(
  () =>
    new Intl.DateTimeFormat(locale?.value, {
      dateStyle: 'medium',
      timeStyle: 'short',
    })
)
function describeProjectActivity(project: AiProject) {
  return t('settings.projectActivityOnDevice', {
    date: project.lastUsedAt
      ? activityDateFormat.value.format(project.lastUsedAt)
      : '—',
  })
}
/** The workspace a new profile or project goes to */
const targetWorkspaceId = computed(() => activeWorkspace.value.workspaceId)

/** An external project with no folder on this device */
const isWithoutFolder = (project: AiProject) =>
  project.isExternal && !project.targetPath?.trim()
const projectsWithoutFolder = computed(() =>
  activeProjects.value.filter(isWithoutFolder)
)

async function openProfileFolder(profileId: string) {
  try {
    await aiProfilesStore.openWorkspaceDir(profileId)
  } catch (error) {
    toastError(error)
  }
}

async function openProjectFolder(project: AiProject) {
  try {
    await aiProfilesStore.openProjectFolder(project.id)
    await aiProfilesStore.loadAll()
  } catch (error) {
    toastError(error)
  }
}

async function setProjectFolder(project: AiProject) {
  try {
    await aiProfilesStore.setProjectFolder(project.id)
  } catch (error) {
    toastError(error)
  }
}

/** The folder of a profile when it has a custom one */
function describeProfile(profile: { id: string }): string {
  const { id } = splitRef(profile.id)
  return id.startsWith('profile-') ? '' : id
}

/** The description of a project or folder setup notices */
function describeProject(project: AiProject): string {
  if (isWithoutFolder(project)) return t('settings.projectFolderNotSetOnDevice')
  if (project.isInsideSyncedFolder)
    return t('settings.projectInsideSyncedFolder')
  return project.description?.trim() || ''
}

onMounted(() => {
  void aiProfilesStore.loadAll()
})

// ---------------------------------------------------------------------------
// Actions menu for profile
// ---------------------------------------------------------------------------

function profileMenuItems(profile: {
  readonly id: string
  readonly name: string
}): DropdownMenuItem[] {
  return [
    {
      label: t('settings.duplicateProfile'),
      icon: 'mdi:content-copy',
      action: () => askDuplicateProfile(profile),
    },
    ...moveItem('profile', profile),
    {
      label: t('common.delete'),
      icon: 'mdi:trash-can-outline',
      action: () => askDeleteProfile(profile),
    },
  ]
}

const showDuplicateProfileConfirm = ref(false)
const profileToDuplicate = ref<{ id: string; name: string } | null>(null)

function askDuplicateProfile(profile: { id: string; name: string }) {
  profileToDuplicate.value = profile
  showDuplicateProfileConfirm.value = true
}

async function handleDuplicateProfile() {
  if (!profileToDuplicate.value) return
  const profile = profileToDuplicate.value
  showDuplicateProfileConfirm.value = false
  try {
    const copy = await aiProfilesStore.duplicateProfile(
      profile.id,
      t('settings.profileCopyName', { name: profile.name })
    )
    navigate(profileTab(copy.id))
  } catch (error) {
    toastError(error)
  } finally {
    profileToDuplicate.value = null
  }
}

const showDeleteProfileConfirm = ref(false)
const profileToDelete = ref<{ id: string; name: string } | null>(null)
const chatCount = ref<number | null>(null)

function commandWarning(profileId: string) {
  const count = commandsForProfile(draft.value.commands ?? [], profileId).length
  return count ? t('commands.profileCommandsUnavailable', { count }) : ''
}

const deleteProfileMessage = computed(() => {
  const profileName = profileToDelete.value?.name ?? ''
  const message =
    chatCount.value === null
      ? t('settings.deleteProfileConfirmUncounted', { name: profileName })
      : t('settings.deleteProfileConfirm', {
          name: profileName,
          count: chatCount.value,
        })
  const warning = profileToDelete.value
    ? commandWarning(profileToDelete.value.id)
    : ''
  return [message, warning].filter(Boolean).join(' ')
})

let profileDeleteRequest = 0

async function askDeleteProfile(profile: { id: string; name: string }) {
  const request = ++profileDeleteRequest
  showDeleteProfileConfirm.value = false
  profileToDelete.value = profile
  const count = await aiProfilesStore.countChats(profile.id).catch(() => null)

  let isProfileEmpty = false
  if (count === 0) {
    try {
      const [soul, memory] = await Promise.all([
        aiProfilesStore.readSoul(profile.id).catch(() => null),
        aiProfilesStore.listMemoryTopics(profile.id).catch(() => null),
      ])
      isProfileEmpty =
        soul !== null && memory !== null && !soul.trim() && memory.length === 0
    } catch {
      isProfileEmpty = false
    }
  }

  if (request !== profileDeleteRequest) return
  chatCount.value = count
  if (isProfileEmpty && !commandWarning(profile.id)) {
    await handleDeleteProfile()
    return
  }
  showDeleteProfileConfirm.value = true
}

async function handleDeleteProfile() {
  if (!profileToDelete.value) return
  const request = profileDeleteRequest
  try {
    await aiProfilesStore.deleteProfile(profileToDelete.value.id)
  } catch (error) {
    toastError(error)
  } finally {
    if (request === profileDeleteRequest) {
      showDeleteProfileConfirm.value = false
      profileToDelete.value = null
    }
  }
}

// ---------------------------------------------------------------------------
// Actions menu for project
// ---------------------------------------------------------------------------

function projectMenuItems(project: AiProject): DropdownMenuItem[] {
  const items: DropdownMenuItem[] = []
  if (isWithoutFolder(project)) {
    items.push({
      label: t('settings.projectSetFolder'),
      icon: 'mdi:folder-plus-outline',
      action: () => setProjectFolder(project),
    })
  }
  return [
    ...items,
    ...moveItem('project', project),
    project.isExternal
      ? {
          label: t('settings.disconnectProjectAction'),
          icon: 'mdi:link-variant-off',
          action: () => askDeleteProject(project),
        }
      : {
          label: t('common.delete'),
          icon: 'mdi:trash-can-outline',
          action: () => askDeleteProject(project),
        },
  ]
}

const showDeleteProjectConfirm = ref(false)
const projectToDelete = ref<AiProject | null>(null)

/** Asks before deleting a project, unless deleting it loses nothing */
let projectDeleteRequest = 0

async function askDeleteProject(project: AiProject) {
  const request = ++projectDeleteRequest
  showDeleteProjectConfirm.value = false
  projectToDelete.value = project
  const fileCount = project.isExternal
    ? null
    : await aiProfilesStore
        .inspectProjectTransfer(project.id)
        .then((preview) => preview.files.fileCount)
        .catch(() => null)
  if (request !== projectDeleteRequest) return
  if (isProjectEmpty(project, profiles.value, fileCount)) {
    await handleDeleteProject()
    return
  }
  showDeleteProjectConfirm.value = true
}

async function handleDeleteProject() {
  if (!projectToDelete.value) return
  const request = projectDeleteRequest
  try {
    await aiProfilesStore.deleteProject(projectToDelete.value.id)
  } catch (error) {
    toastError(error)
  } finally {
    if (request === projectDeleteRequest) {
      showDeleteProjectConfirm.value = false
      projectToDelete.value = null
    }
  }
}

// ---------------------------------------------------------------------------
// Move to another workspace
// ---------------------------------------------------------------------------

const entityToMove = ref<{
  kind: 'profile' | 'project'
  id: string
  name: string
} | null>(null)
const { isBusy: isMoving, run: runMoving } = useBusyAction()

function moveItem(
  kind: 'profile' | 'project',
  entity: { readonly id: string; readonly name: string }
): DropdownMenuItem[] {
  if (moveTargets(entity.id, aiProfilesStore.workspaces).length === 0) return []
  return [
    {
      label: t('settings.moveToWorkspace.action'),
      icon: 'mdi:folder-move-outline',
      action: () => {
        entityToMove.value = { kind, id: entity.id, name: entity.name }
      },
    },
  ]
}

async function handleMove(workspaceId: string) {
  const entity = entityToMove.value
  if (!entity) return
  await runMoving(async () => {
    try {
      if (entity.kind === 'profile')
        await aiProfilesStore.moveProfile(entity.id, workspaceId)
      else await aiProfilesStore.moveProject(entity.id, workspaceId)
      entityToMove.value = null
      selectWorkspace(workspaceId)
    } catch (error) {
      toastError(error)
    }
  })
}

// ---------------------------------------------------------------------------
// Create profile & project
// ---------------------------------------------------------------------------

const showCreateProfileModal = ref(false)
const { isBusy: isCreatingProfile, run: runCreatingProfile } = useBusyAction()

async function handleCreateProfile(name: string) {
  await runCreatingProfile(async () => {
    const created = await aiProfilesStore.createProfile({
      name,
      workspaceId: targetWorkspaceId.value,
      soul: t('settings.profileDefaultSoul'),
      settings: {},
    })
    showCreateProfileModal.value = false
    navigate(profileTab(created.id))
  })
}

const showCreateProjectModal = ref(false)
const projectProfileIds = ref<string[]>([])
function openCreateProject() {
  projectProfileIds.value = []
  showCreateProjectModal.value = true
}

const createProject = async (data: ProjectForm) => {
  const selected = projectProfileIds.value.filter((id) =>
    profiles.value.some(
      (profile) => profile.id === id && inActiveWorkspace(profile)
    )
  )
  const created = await aiProfilesStore.createProject({
    ...data,
    workspaceId: targetWorkspaceId.value,
  })
  const grants = await Promise.allSettled(
    selected.map((id) =>
      aiProfilesStore.setProjectAccess(id, created.id, 'readWrite')
    )
  )
  for (const grant of grants) {
    if (grant.status === 'rejected') toastError(grant.reason)
  }
  return created
}
</script>

<style scoped>
.workspace-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
}

.workspace-bar > :last-child {
  margin-left: auto;
}
</style>
