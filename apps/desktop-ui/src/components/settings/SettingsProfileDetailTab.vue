<template>
  <div class="settings-stack">
    <SettingsDetailHeader
      :back-label="t('settings.aiProfilesTab')"
      @back="navigate(AI_OVERVIEW_TAB)"
    />

    <template v-if="isNew">
      <SettingsSection :title="t('settings.newProfile')">
        <form class="profile-create-form" @submit.prevent="handleCreate">
          <FieldRow :label="t('settings.profileName')">
            <FieldInput
              ref="nameInputRef"
              v-model="newName"
              autofocus
              :disabled="isCreating"
            />
          </FieldRow>
          <div class="profile-form-actions">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              icon="mdi:plus"
              :disabled="!newName.trim()"
              :loading="isCreating"
            >
              {{ t('settings.createProfile') }}
            </Button>
          </div>
        </form>
      </SettingsSection>
    </template>

    <template v-else-if="profile">
      <InlineNotice
        v-if="editor.hasConflict.value"
        kind="warning"
        appearance="surface"
        icon="mdi:sync-alert"
        :message="t('settings.profileChangedElsewhere')"
        data-testid="profile-conflict"
      >
        <Button size="sm" @click="resolveConflict(false)">
          {{ t('settings.conflictReload') }}
        </Button>
        <Button size="sm" variant="ghost" @click="resolveConflict(true)">
          {{ t('settings.conflictKeepMine') }}
        </Button>
      </InlineNotice>
      <SettingsSection>
        <FieldRow
          :label="t('settings.profileName')"
          :error="name.trim() ? undefined : t('settings.profileNameRequired')"
        >
          <FieldInput v-model="name" @update:model-value="changeName" />
        </FieldRow>
        <FieldRow
          :label="t('settings.profileFolder')"
          :info="t('settings.profileFolderFixedHint')"
        >
          <PathDisplay
            :path="`profiles/${splitRef(profile.id).id}`"
            can-open
            :open-label="t('settings.openProfileFolder')"
            @open="handleOpenFolder"
          />
        </FieldRow>
      </SettingsSection>

      <SettingsProfileToolsSection
        :sources="toolSources"
        :tools="profile.tools"
        :catalog="desktopStore.userConfig?.tools"
        :leak-targets="profile.chatApprovals?.leakTargets"
        @update="changeSettings({ tools: $event })"
        @remove-leak-target="removeLeakTarget"
      />

      <SettingsProfileHttpSection
        :tools="profile.tools"
        :catalog="desktopStore.userConfig?.tools"
        :http="profile.http"
        :device="deviceHttp"
        :chat-approvals="profile.chatApprovals?.http"
        :secret-variables="secretVariables"
        :has-value="hasSecretValue"
        @update-tools="changeSettings({ tools: $event })"
        @update-http="updateHttp"
        @remove-approval="removeHttpApproval"
      />

      <SettingsSection
        :title="t('commands.profileCommands')"
        :bare="profileCommands.length === 0"
      >
        <template #actions>
          <Button
            size="sm"
            variant="neutral"
            icon="mdi:plus"
            @click="createProfileCommand"
          >
            {{ t('commands.create') }}
          </Button>
        </template>
        <div v-if="profileCommands.length" class="settings-section-content">
          <Button
            v-for="command in profileCommands"
            :key="command.id"
            size="sm"
            variant="ghost"
            icon="mdi:robot-outline"
            @click="editCommand(command.id)"
          >
            {{ commandLabel(command) }}
          </Button>
        </div>
      </SettingsSection>

      <SettingsProfileCommandTools
        :commands="commands"
        :profile-id="profile.id"
        :tools="profile.tools"
        :catalog="desktopStore.userConfig?.tools"
        :current-platform="desktopStore.userData?.platform"
        @update="changeSettings({ tools: $event })"
      />

      <SettingsSection
        :title="t('settings.profileFilesTitle')"
        :info="t('settings.profileFilesAccessHint')"
        bare
      >
        <template #actions>
          <Badge v-if="!areFilesAvailable" tone="muted">
            {{ t('toolPermissions.sourceOffEverywhere') }}
          </Badge>
          <SegmentedControl
            v-else
            size="sm"
            :label="t('settings.profileFilesTitle')"
            :model-value="
              effectiveProfileFilesAccess(profile.profileFilesAccess)
            "
            :options="profileFilesOptions"
            @update:model-value="
              changeProfileFilesAccess($event as ProfileFilesAccess)
            "
          />
        </template>
      </SettingsSection>

      <SettingsSection
        id="profile-project-access"
        :title="t('settings.projectsTitle')"
        :info="t('settings.projectPermissionsHint')"
      >
        <template v-if="!areFilesAvailable" #actions>
          <Badge tone="muted">
            {{ t('toolPermissions.sourceOffEverywhere') }}
          </Badge>
        </template>
        <div
          class="settings-section-content"
          :class="{ 'opacity-60': !areFilesAvailable }"
          :inert="!areFilesAvailable"
        >
          <SettingsProfileProjectAccess
            :key="profile.id"
            :projects="projects"
            :permissions="profile.projectPermissions"
            @change="setProjectAccess"
            @open="(projectId) => navigate(projectTab(projectId))"
          />
        </div>
      </SettingsSection>

      <SettingsSection
        :title="t('settings.profileSoulPrompt')"
        :info="t('settings.profileSoulPromptHint')"
      >
        <div class="settings-section-content">
          <FieldPromptTextArea
            v-model="soulPrompt"
            :disabled="!editor.isSoulLoaded.value"
            :rows="8"
            auto-resize
            :max-auto-height="400"
            :aria-label="t('settings.profileSoulPrompt')"
            :modal-title="t('settings.profileSoulPrompt')"
            @update:model-value="changeSoul"
          />
          <div v-if="editor.soulLoadError.value" class="profile-form-actions">
            <Button
              size="sm"
              :disabled="editor.isSoulLoading.value"
              @click="editor.loadSoul()"
            >
              {{ t('common.retry') }}
            </Button>
          </div>
        </div>
      </SettingsSection>

      <SettingsProfileMemorySection
        :profile="profile"
        :focus="memoryFocus"
        @update:memory-mode="changeMemoryMode"
      />
    </template>

    <StateMessage
      v-else-if="aiProfilesStore.isLoaded"
      icon="mdi:account-question-outline"
      :title="t('settings.profileNotFound')"
      :message="t('settings.profileNotFoundHint')"
    >
      <Button size="sm" variant="neutral" @click="navigate(AI_OVERVIEW_TAB)">
        {{ t('settings.aiProfilesTab') }}
      </Button>
    </StateMessage>
    <StateMessage v-else kind="loading" :message="t('common.inProgress')" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { useBusyAction } from '../../composables/use-busy-action'
import { useI18n } from '../../composables/use-i18n'
import { usePluginToolSources } from '../../composables/use-plugin-tool-sources'
import { useRetryToast } from '../../composables/use-retry-toast'
import { useSettingsContext } from '../../composables/use-settings-context'
import { useSettingsDraft } from '../../composables/use-settings-draft'
import useToast from '../../composables/use-toast'
import {
  effectiveProfileFilesAccess,
  withDeviceProfileHttpSettings,
  withRemovedProfileHttpApproval,
  withRemovedProfileLeakTarget,
} from '../../lib/ai-profiles/profile-chat-approvals'
import { createProfileEditor } from '../../lib/ai-profiles/profile-editor'
import {
  configProfileFields,
  splitRef,
  workspaceOfRef,
} from '../../lib/ai-profiles/profile-ref'
import {
  type ProjectAccessLevel,
  withProjectAccess,
} from '../../lib/ai-profiles/project-access'
import {
  FILES_SOURCE,
  HTTP_SOURCE,
  isSourceAvailable,
} from '../../lib/chat-tools/tool-catalog'
import { CORE_CATALOG } from '../../lib/chat-tools/tool-catalog-entries'
import { createCommand } from '../../lib/commands/command-config'
import { commandLabel } from '../../lib/commands/command-runtime'
import type { ConfigFocus } from '../../lib/navigation/navigation'
import {
  PROFILE_COMMAND_OPERATION_ID,
  commandsForProfile,
} from '../../lib/profile-commands/profile-command-config'
import {
  AI_OVERVIEW_TAB,
  NEW_ENTITY_ID,
  projectTab,
} from '../../lib/settings/settings-navigation'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import { useDesktopStore } from '../../stores/desktop'
import { useOperationsStore } from '../../stores/operations'
import { useSecretsStore } from '../../stores/secrets'
import Badge from '../common/Badge.vue'
import Button from '../common/Button.vue'
import FieldInput from '../common/FieldInput.vue'
import FieldPromptTextArea from '../common/FieldPromptTextArea.vue'
import FieldRow from '../common/FieldRow.vue'
import InlineNotice from '../common/InlineNotice.vue'
import PathDisplay from '../common/PathDisplay.vue'
import SegmentedControl from '../common/SegmentedControl.vue'
import StateMessage from '../common/StateMessage.vue'
import SettingsDetailHeader from './SettingsDetailHeader.vue'
import SettingsProfileCommandTools from './SettingsProfileCommandTools.vue'
import SettingsProfileHttpSection from './SettingsProfileHttpSection.vue'
import SettingsProfileMemorySection from './SettingsProfileMemorySection.vue'
import SettingsProfileProjectAccess from './SettingsProfileProjectAccess.vue'
import SettingsProfileToolsSection from './SettingsProfileToolsSection.vue'
import SettingsSection from './SettingsSection.vue'
import type {
  AddressClass,
  HttpSettings,
  ProfileFilesAccess,
  ProfileToolSettings,
} from '@tyco/shared'

const props = defineProps<{
  profileId: string
  /** Opens the memory section, a file of it too, when given */
  memoryFocus?: ConfigFocus
}>()
const { navigate, draft, editCommand } = useSettingsContext()
const secretsStore = useSecretsStore()
const deviceHttp = computed(
  () => draft.value.tools?.httpLocal?.profiles?.[props.profileId]
)
const secretVariables = computed(() =>
  (desktopStore.userConfig?.variables ?? []).filter(
    (variable) => variable.isSecret
  )
)
const hasSecretValue = (variableId: string) =>
  Object.hasOwn(secretsStore.secrets, `var.${variableId}`)
/** The shared part goes with the profile, the local one stays on the device */
const updateHttp = (
  shared: HttpSettings | undefined,
  device: HttpSettings | undefined,
  profileTools?: ProfileToolSettings
) => {
  void changeSettings(
    profileTools ? { http: shared, tools: profileTools } : { http: shared }
  )
  draft.value.tools = withDeviceProfileHttpSettings(
    draft.value.tools,
    props.profileId,
    device
  )
}

const profileFilesOptions = computed(() => [
  {
    id: 'readAndCreate',
    name: t('settings.profileFilesReadAndCreate'),
    title: t('settings.profileFilesReadAndCreateHint'),
  },
  {
    id: 'write',
    name: t('settings.profileFilesWrite'),
    title: t('settings.profileFilesWriteHint'),
  },
  {
    id: 'full',
    name: t('settings.profileFilesFull'),
    title: t('settings.profileFilesFullHint'),
  },
])

function changeProfileFilesAccess(level: ProfileFilesAccess) {
  void changeSettings({
    profileFilesAccess: level === 'readAndCreate' ? undefined : level,
  })
}

function removeHttpApproval(origin: string, addressClass: AddressClass) {
  const { shared, device } = withRemovedProfileHttpApproval(
    profile.value?.chatApprovals,
    deviceHttp.value,
    origin,
    addressClass
  )
  if (shared !== profile.value?.chatApprovals) {
    void changeSettings({ chatApprovals: shared })
  }
  if (device !== deviceHttp.value) {
    draft.value.tools = withDeviceProfileHttpSettings(
      draft.value.tools,
      props.profileId,
      device
    )
  }
}

function removeLeakTarget(target: string) {
  const next = withRemovedProfileLeakTarget(
    profile.value?.chatApprovals,
    target
  )
  void changeSettings({ chatApprovals: next })
}

const { t } = useI18n()
const { toastError } = useToast()
const aiProfilesStore = useAiProfilesStore()
const desktopStore = useDesktopStore()

const commands = computed(() => desktopStore.userConfig?.commands ?? [])

const pluginToolSources = usePluginToolSources()
// the projects decide on the file tools: they have no switch of their own;
// HTTP requests have a section of their own
const toolSources = computed(() => [
  ...CORE_CATALOG.filter(
    (entry) => entry.source !== FILES_SOURCE && entry.source !== HTTP_SOURCE
  ),
  ...pluginToolSources.value,
])

const areFilesAvailable = computed(() =>
  isSourceAvailable(desktopStore.userConfig?.tools, FILES_SOURCE)
)

const isNew = computed(() => props.profileId === NEW_ENTITY_ID)
const profile = computed(() => aiProfilesStore.getProfile(props.profileId))
const profileCommands = computed(() =>
  commandsForProfile(draft.value.commands ?? [], props.profileId)
)
const operationsStore = useOperationsStore()

function createProfileCommand() {
  const operation = operationsStore.get(PROFILE_COMMAND_OPERATION_ID)
  const command = createCommand(
    PROFILE_COMMAND_OPERATION_ID,
    undefined,
    operation
  )
  command.operationConfig = {
    ...command.operationConfig,
    ...configProfileFields(props.profileId),
  }
  draft.value.commands = [command, ...(draft.value.commands ?? [])]
  editCommand(command.id)
}
// a profile reaches only the projects of its own workspace
const projects = computed(() =>
  aiProfilesStore.projects.filter(
    (project) => workspaceOfRef(project.id) === workspaceOfRef(props.profileId)
  )
)

// ---------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------

const newName = ref('')
const nameInputRef = ref<{ focus?: () => void } | null>(null)
const { isBusy: isCreating, run: runCreating } = useBusyAction()

onMounted(() => {
  if (isNew.value) {
    void nextTick(() => {
      nameInputRef.value?.focus?.()
    })
  }
})

async function handleCreate() {
  if (!newName.value.trim() || isCreating.value) return
  await runCreating(async () => {
    const created = await aiProfilesStore.createProfile({
      name: newName.value,
      soul: t('settings.profileDefaultSoul'),
      settings: {},
    })
    navigate(`ai-profile:${created.id}`)
  })
}

// ---------------------------------------------------------------------------
// Advanced settings toggle
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Settings: typed ones are stored a moment after they change, picked ones
// at once
// ---------------------------------------------------------------------------

const editor = createProfileEditor({
  getProfile: () => aiProfilesStore.getProfile(props.profileId),
  updateProfile: (patch, expectedRevision) =>
    aiProfilesStore.updateProfile(props.profileId, patch, expectedRevision),
  readSoul: () => aiProfilesStore.readSoulWithRevision(props.profileId),
  writeSoul: (content, expectedRevision) =>
    aiProfilesStore.writeSoul(props.profileId, content, expectedRevision),
  hasProfileConflict: () =>
    Boolean(aiProfilesStore.profileConflicts[props.profileId]),
  resolveProfileConflict: (keepMine) =>
    aiProfilesStore.resolveProfileConflict(props.profileId, keepMine),
  reportError: useRetryToast(),
})

async function resolveConflict(keepMine: boolean) {
  try {
    await editor.resolveConflict(keepMine)
  } catch (error) {
    toastError(error)
  }
}
const {
  name,
  soulPrompt,
  changeName,
  changeSoul,
  changeMemoryMode,
  changeSettings,
} = editor

// the fields take the profile once it is there; the settings may open
// before the workspace is read
watch(
  () => Boolean(profile.value),
  (isThere) => {
    if (isThere && profile.value) void editor.load(profile.value)
  },
  { immediate: true }
)

/**
 * The files may be edited by hand while the app is in the background: back in
 * it, the page shows them as they are, so that a save does not undo the edit
 */
async function syncFromDisk() {
  if (isNew.value || !profile.value) return
  try {
    const stored = await aiProfilesStore.refreshProfile(props.profileId)
    if (stored) await editor.syncFromStored(stored)
  } catch {
    // the page keeps what it shows; the profile may be gone meanwhile
  }
}
// a change another device or editor made, read when the watcher reported it:
// a page without edits takes it silently
watch(
  [
    () => profile.value?.revision,
    () => aiProfilesStore.profileStorageRevisions?.[props.profileId],
  ],
  () => {
    if (!editor.hasConflict.value) void syncFromDisk()
  }
)
function syncWhenVisible() {
  if (document.visibilityState === 'visible') void syncFromDisk()
}
onMounted(() => {
  window.addEventListener('focus', syncWhenVisible)
  document.addEventListener('visibilitychange', syncWhenVisible)
})
onBeforeUnmount(() => {
  window.removeEventListener('focus', syncWhenVisible)
  document.removeEventListener('visibilitychange', syncWhenVisible)
})

function setProjectAccess(
  projectId: string,
  level: ProjectAccessLevel | undefined
) {
  if (!profile.value) return
  void changeSettings({
    projectPermissions: withProjectAccess(
      profile.value.projectPermissions,
      projectId,
      level
    ),
  })
}

useSettingsDraft(editor.flush)

// ---------------------------------------------------------------------------
// Folder
// ---------------------------------------------------------------------------

async function handleOpenFolder() {
  try {
    await aiProfilesStore.openWorkspaceDir(props.profileId)
  } catch (error) {
    toastError(error)
  }
}
</script>

<style scoped>
.profile-create-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
}

.profile-form-actions {
  display: flex;
  justify-content: flex-end;
}
</style>
