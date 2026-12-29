<template>
  <FieldRow
    vertical
    density="compact"
    :label="t('commands.aiPromptLabel')"
    :info="t('commands.aiPromptInfo')"
    :warning="warnings"
  >
    <ActionTemplateField
      multiline
      can-use-variables
      :model-value="config.prompt"
      :placeholder="t('commands.aiPromptPlaceholder')"
      :modal-title="t('commands.aiPromptLabel')"
      auto-resize
      @update:model-value="emit('update', 'prompt', $event)"
    />
  </FieldRow>

  <p v-if="profile" class="ai-profile-context-note">
    {{ t('commands.profileContextNote') }}
  </p>

  <template v-if="profile && profileConfig">
    <FieldRow
      density="compact"
      :label="t('settings.profileFilesTitle')"
      :info="t('commands.profileFilesAccessInfo')"
    >
      <Badge v-if="!areFilesAvailable" tone="muted">
        {{ t('toolPermissions.sourceOffEverywhere') }}
      </Badge>
      <FieldSelect
        v-else
        size="sm"
        :aria-label="t('settings.profileFilesTitle')"
        :model-value="profileFilesAccess"
        :options="profileFilesAccessOptions"
        @update:model-value="
          updateProfileFilesAccess($event as ProfileCommandFilesAccess)
        "
      />
    </FieldRow>

    <FieldRow
      density="compact"
      :label="t('settings.profileMemoryTitle')"
      :info="t('commands.profileMemoryInfo')"
    >
      <Badge v-if="profile.memoryMode === 'off'" tone="muted">
        {{ t('commands.profileMemoryOffInProfile') }}
      </Badge>
      <FieldSelect
        v-else
        size="sm"
        :aria-label="t('settings.profileMemoryTitle')"
        :model-value="memoryMode"
        :options="memoryModeOptions"
        @update:model-value="
          updateMemoryMode($event as ProfileCommandMemoryMode)
        "
      />
    </FieldRow>

    <FieldRow
      vertical
      density="compact"
      :label="t('settings.projectsTitle')"
      :info="t('commands.profileProjectsAccessInfo')"
    >
      <Badge v-if="!areFilesAvailable" tone="muted">
        {{ t('toolPermissions.sourceOffEverywhere') }}
      </Badge>
      <p
        v-else-if="!connectedProjects.length"
        class="ai-profile-projects-empty"
      >
        {{ t('commands.profileProjectsNoneConnected') }}
      </p>
      <div v-else class="ai-tools-list">
        <div
          v-for="project in connectedProjects"
          :key="project.id"
          class="ai-tool-row"
        >
          <div class="ai-tool-row-main">
            <AppIcon
              icon="mdi:folder-outline"
              size="sm"
              class="ai-tool-row-icon"
              aria-hidden="true"
            />
            <span class="ai-tool-row-label">{{ project.name }}</span>
          </div>
          <FieldSelect
            size="sm"
            :aria-label="project.name"
            :model-value="project.access"
            :options="project.options"
            @update:model-value="
              updateProjectAccess(
                project.id,
                $event as ProfileCommandProjectAccess | 'none'
              )
            "
          />
        </div>
      </div>
    </FieldRow>
  </template>

  <FieldRow
    vertical
    density="compact"
    :label="t('commands.aiTools')"
    :info="t('commands.aiToolsInfo')"
  >
    <template #action>
      <Button
        size="sm"
        variant="neutral"
        icon="mdi:plus"
        type="button"
        @click="isAddModalOpen = true"
      >
        {{ t('commands.aiAddTool') }}
      </Button>
    </template>

    <div
      v-if="selectedCandidates.length || unavailable.length"
      class="ai-tools-container"
    >
      <div class="ai-tools-list">
        <div
          v-for="item in selectedCandidates"
          :key="refKey(item.ref)"
          class="ai-tool-row"
        >
          <div class="ai-tool-row-main">
            <AppIcon
              :icon="toolIcon(item.ref)"
              size="sm"
              class="ai-tool-row-icon"
              aria-hidden="true"
            />
            <span class="ai-tool-row-label">{{ item.label }}</span>
            <ToolHintBadges :annotations="item.annotations" />
            <Badge
              v-if="hasNoDescription(item.ref)"
              tone="warning"
              :title="t('commands.aiToolNoDescriptionHint')"
            >
              {{ t('commands.aiToolNoDescription') }}
            </Badge>
          </div>
          <IconButton
            size="sm"
            variant="ghost"
            icon="mdi:trash-can-outline"
            :label="t('common.delete')"
            type="button"
            @click="promptRemoveTool(item)"
          />
        </div>

        <template v-if="unavailable.length">
          <p class="ai-tools-unavailable-label">
            {{ t('commands.aiToolsUnavailable') }}
          </p>
          <div
            v-for="toolRef in unavailable"
            :key="refKey(toolRef)"
            class="ai-tool-row"
          >
            <div class="ai-tool-row-main">
              <AppIcon
                :icon="toolIcon(toolRef)"
                size="sm"
                class="ai-tool-row-icon"
                aria-hidden="true"
              />
              <span class="ai-tool-row-label">{{ toolRefLabel(toolRef) }}</span>
              <Badge tone="muted">{{ t('commands.aiToolUnavailable') }}</Badge>
            </div>
            <IconButton
              size="sm"
              variant="ghost"
              icon="mdi:trash-can-outline"
              :label="t('common.delete')"
              type="button"
              @click="promptRemoveUnavailable(toolRef)"
            />
          </div>
        </template>
      </div>
    </div>

    <AiCommandAddToolModal
      :open="isAddModalOpen"
      :candidate-groups="pickerGroups"
      :is-selected="isSelected"
      :profile-tools-count="profileToolsToAdd.length"
      @close="isAddModalOpen = false"
      @add="handleAddTool"
      @add-profile-tools="handleAddProfileTools"
    />

    <ConfirmModal
      :open="toolToRemove !== null"
      :title="t('commands.aiRemoveToolConfirmTitle')"
      :message="
        t('commands.aiRemoveToolConfirmMessage', {
          name: toolToRemove?.label ?? '',
        })
      "
      :confirm-text="t('common.delete')"
      @confirm="confirmRemoveTool"
      @cancel="toolToRemove = null"
    />
  </FieldRow>

  <FieldRow
    v-if="hasHttpTool"
    vertical
    density="compact"
    :label="t('chatTools.http.group')"
    :info="t('chatTools.http.commandSettingsHint')"
  >
    <HttpToolSettings
      kind="aiCommand"
      :shared="sharedHttp"
      :device="deviceHttp"
      :secret-variables="secretVariables"
      :has-value="hasSecretValue"
      @update="updateHttp"
    />
  </FieldRow>
</template>
<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { usePluginToolSources } from '../../composables/use-plugin-tool-sources'
import {
  aiCommandOperationConfigOf,
  callableCommands,
} from '../../lib/ai-commands/ai-command-config'
import {
  CURRENT_TIME_TOOL,
  isDebugChatToolsEnabled,
} from '../../lib/chat-tools/debug-chat-tools'
import { PROJECT_ROOT_PREFIX } from '../../lib/chat-tools/file-location'
import {
  COMMANDS_SOURCE,
  COMMAND_TOOL,
  type CatalogTool,
  FILES_SOURCE,
  HTTP_SOURCE,
  READ_ONLY_TOOL,
  canOfferCommandOperation,
  commandToolRef,
  isDestructiveTool,
  isOpenWorldTool,
  isSameToolRef,
  isSourceAvailable,
  isToolAvailable,
  whitelistHas,
} from '../../lib/chat-tools/tool-catalog'
import {
  CORE_CATALOG,
  toolSourceInfo,
} from '../../lib/chat-tools/tool-catalog-entries'
import { normalizeCommands } from '../../lib/commands/command-config'
import { commandIcon, commandLabel } from '../../lib/commands/command-runtime'
import {
  PROFILE_COMMAND_OPERATION_ID,
  effectiveProfileCommandFilesAccess,
  effectiveProfileCommandProjectAccess,
  profileAllowedToolsToAdd,
  profileCommandOperationConfigOf,
  profileCommandProfileKey,
  profileCommandProjectAccessLevels,
} from '../../lib/profile-commands/profile-command-config'
import { SETTINGS_CONTEXT_KEY } from '../../lib/settings/settings-context'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import { useIpcStore } from '../../stores/ipc'
import { useOperationsStore } from '../../stores/operations'
import { useSecretsStore } from '../../stores/secrets'
import AppIcon from '../common/AppIcon.vue'
import Badge from '../common/Badge.vue'
import Button from '../common/Button.vue'
import ConfirmModal from '../common/ConfirmModal.vue'
import FieldRow from '../common/FieldRow.vue'
import FieldSelect from '../common/FieldSelect.vue'
import IconButton from '../common/IconButton.vue'
import ToolHintBadges from '../common/ToolHintBadges.vue'
import ActionTemplateField from './ActionTemplateField.vue'
import AiCommandAddToolModal, {
  type ToolCandidate,
  type ToolCandidateGroup,
} from './AiCommandAddToolModal.vue'
import HttpToolSettings from './HttpToolSettings.vue'
import {
  type AiFileRoot,
  type CommandConfig,
  type HttpCommandSettings,
  type HttpSettings,
  type ProfileCommandFilesAccess,
  type ProfileCommandMemoryMode,
  type ProfileCommandProjectAccess,
  type ToolRef,
  type UserConfig,
} from '@tyco/shared'

const props = defineProps<{
  command: CommandConfig
  userConfig?: UserConfig
  warnings: string[]
}>()
const emit = defineEmits<{
  update: [field: string, value: unknown]
  'update-config': [config: Record<string, unknown>]
}>()
const { t } = useI18n()

const config = computed(() =>
  aiCommandOperationConfigOf(props.command.operationConfig)
)

const profileConfig = computed(() =>
  props.command.operationId === PROFILE_COMMAND_OPERATION_ID
    ? profileCommandOperationConfigOf(props.command.operationConfig)
    : undefined
)
const toolRefs = computed(
  () => profileConfig.value?.tools ?? config.value.tools
)
const sharedHttp = computed(
  () => profileConfig.value?.http ?? config.value.http
)
const aiProfiles = useAiProfilesStore()
const ipc = useIpcStore()
const profileKey = computed(() =>
  profileConfig.value ? profileCommandProfileKey(profileConfig.value) : ''
)
const profile = computed(() =>
  profileKey.value ? aiProfiles.getProfile(profileKey.value) : undefined
)
const areFilesAvailable = computed(() =>
  isSourceAvailable(props.userConfig?.tools, FILES_SOURCE)
)

const fileRoots = ref<AiFileRoot[]>([])
watch(
  [profile, () => aiProfiles.projects],
  async ([current], _previous, onCleanup) => {
    fileRoots.value = []
    if (!current) return
    let isCurrent = true
    onCleanup(() => {
      isCurrent = false
    })
    const result = await ipc.call('list_ai_file_roots', {
      context: { kind: 'profile', profileId: current.id },
      attachments: [],
    })
    if (isCurrent && result.success) fileRoots.value = result.result
  },
  { immediate: true }
)

const connectedProjects = computed(() =>
  fileRoots.value
    .filter(
      (root) => root.path.startsWith(PROJECT_ROOT_PREFIX) && !root.unavailable
    )
    .map((root) => {
      const id = root.path.slice(PROJECT_ROOT_PREFIX.length)
      const levels = profileCommandProjectAccessLevels(root)
      return {
        id,
        name: root.name ?? id,
        access:
          effectiveProfileCommandProjectAccess(
            root,
            profileConfig.value?.projectPermissions?.[id]
          ) ?? 'none',
        options: projectAccessOptions.value.filter(
          (option) =>
            option.id === 'none' || levels.some((level) => level === option.id)
        ),
      }
    })
)

const profileFilesAccess = computed<ProfileCommandFilesAccess>(() =>
  effectiveProfileCommandFilesAccess(profileConfig.value?.profileFilesAccess)
)

const profileFilesAccessOptions = computed(() => [
  { id: 'none', name: t('settings.accessOff') },
  { id: 'read', name: t('commands.profileFilesAccessReadOnly') },
  ...(profileFilesAccess.value === 'readAndCreate'
    ? [
        {
          id: 'readAndCreate',
          name: t('settings.profileFilesReadAndCreate'),
          disabled: true,
        },
      ]
    : []),
  { id: 'write', name: t('settings.profileFilesWrite') },
  { id: 'full', name: t('settings.profileFilesFull') },
])

const projectAccessOptions = computed(() => [
  { id: 'none', name: t('settings.accessOff') },
  { id: 'read', name: t('commands.profileFilesAccessReadOnly') },
  { id: 'write', name: t('commands.profileProjectAccessWrite') },
  { id: 'full', name: t('settings.profileFilesFull') },
])

const memoryMode = computed<ProfileCommandMemoryMode>(
  () => profileConfig.value?.memoryMode ?? 'read-only'
)
const memoryModeOptions = computed(() => [
  { id: 'read-only', name: t('settings.profileMemoryModeReadOnly') },
  { id: 'off', name: t('settings.profileMemoryModeOff') },
])

function updateMemoryMode(value: ProfileCommandMemoryMode) {
  emit('update', 'memoryMode', value === 'read-only' ? undefined : value)
}

function updateProfileFilesAccess(value: ProfileCommandFilesAccess) {
  if (value !== 'readAndCreate') emit('update', 'profileFilesAccess', value)
}

function updateProjectAccess(
  projectId: string,
  value: ProfileCommandProjectAccess | 'none'
) {
  const project = connectedProjects.value.find(
    (entry) => entry.id === projectId
  )
  if (!project?.options.some((option) => option.id === value)) return
  const next = { ...profileConfig.value?.projectPermissions }
  if (value === 'none') delete next[projectId]
  else next[projectId] = value
  emit(
    'update',
    'projectPermissions',
    Object.keys(next).length > 0 ? next : undefined
  )
}

const commands = computed(() => normalizeCommands(props.userConfig?.commands))

// the device part lives in the settings draft; elsewhere there is none
const settingsContext = inject(SETTINGS_CONTEXT_KEY, null)
const secretsStore = useSecretsStore()
const hasHttpTool = computed(
  () =>
    settingsContext !== null &&
    whitelistHas(toolRefs.value, HTTP_SOURCE, 'http_request')
)
const deviceHttp = computed(
  () =>
    settingsContext?.draft.value.tools?.httpLocal?.commands?.[props.command.id]
)
const secretVariables = computed(() =>
  (props.userConfig?.variables ?? []).filter((variable) => variable.isSecret)
)
const hasSecretValue = (variableId: string) =>
  Object.hasOwn(secretsStore.secrets, `var.${variableId}`)
/** The shared part goes with the command, the local one stays on the device */
const updateHttp = (
  shared: HttpSettings | HttpCommandSettings | undefined,
  device: HttpSettings | undefined
) => {
  emit('update', 'http', shared)
  if (!settingsContext) return
  const draft = settingsContext.draft
  const tools = draft.value.tools ?? { sources: {} }
  const commandsPart = { ...tools.httpLocal?.commands }
  if (device) commandsPart[props.command.id] = device
  else delete commandsPart[props.command.id]
  draft.value.tools = {
    ...tools,
    httpLocal: { ...tools.httpLocal, commands: commandsPart },
  }
}
const pluginSources = usePluginToolSources()

const isAddModalOpen = ref(false)
const toolToRemove = ref<{ ref: ToolRef; label: string } | null>(null)

const operationsStore = useOperationsStore()
const commandOf = (ref: ToolRef) =>
  ref.sourceKind === 'commands' && ref.toolName
    ? commands.value.find((command) => command.id === ref.toolName)
    : undefined
/** A command the agent cannot tell the purpose of: it has no description */
const hasNoDescription = (ref: ToolRef) => {
  const command = commandOf(ref)
  return command !== undefined && !command.description.trim()
}

function toolIcon(ref: ToolRef): string {
  const command = commandOf(ref)
  if (command) return commandIcon(command, operationsStore)
  return (
    candidateGroups.value.find((group) =>
      group.items.some(
        (item) =>
          item.ref.sourceKind === ref.sourceKind &&
          item.ref.sourceId === ref.sourceId
      )
    )?.icon ?? 'mdi:wrench-outline'
  )
}

const COMMANDS_ICON = 'mdi:lightning-bolt-outline'

/** The tools not switched off everywhere: nothing offers the others */
const available = <T extends CatalogTool>(tools: readonly T[]) =>
  tools.filter((tool) => isToolAvailable(props.userConfig?.tools, tool))

/** What the agent may be allowed to call, by source */
const candidateGroups = computed<ToolCandidateGroup[]>(() => {
  const coreGroup = (id: 'web' | 'http' | 'system'): ToolCandidateGroup => {
    const entry = CORE_CATALOG.find((item) => item.source.id === id)!
    return {
      id,
      label: t(entry.labelKey!),
      icon: entry.icon,
      info: toolSourceInfo(entry, t),
      emptyMessage: '',
      items: available(entry.tools).map((tool): ToolCandidate => ({
        ref: { sourceKind: 'core', sourceId: id, toolName: tool.name },
        label: t(tool.labelKey!),
        annotations: tool.annotations,
      })),
    }
  }
  return [
    coreGroup('web'),
    coreGroup('http'),
    coreGroup('system'),
    {
      id: 'commands',
      label: t('chatTools.commands.group'),
      icon: COMMANDS_ICON,
      emptyMessage: t('commands.aiNoOtherCommands'),
      // any command but this one
      items: callableCommands(props.command, commands.value)
        .filter(
          (command) =>
            command.isEnabled &&
            isToolAvailable(props.userConfig?.tools, {
              source: COMMANDS_SOURCE,
              name: command.id,
            }) &&
            canOfferCommandOperation(
              operationsStore.get(command.operationId),
              props.userConfig?.tools
            )
        )
        .map((command): ToolCandidate => ({
          ref: commandToolRef(
            command.id,
            operationsStore.recipientRevision(command, props.userConfig)
          ),
          label: commandLabel(command),
          annotations: COMMAND_TOOL,
        })),
    },
    ...(isDebugChatToolsEnabled()
      ? [
          {
            id: 'debug',
            label: CURRENT_TIME_TOOL.label,
            icon: CURRENT_TIME_TOOL.icon,
            emptyMessage: '',
            items: [
              {
                ref: {
                  sourceKind: 'core' as const,
                  sourceId: 'debug',
                  toolName: CURRENT_TIME_TOOL.id,
                },
                label: CURRENT_TIME_TOOL.label,
                annotations: READ_ONLY_TOOL,
              },
            ],
          },
        ]
      : []),
    ...pluginSources.value
      .filter((entry) =>
        isSourceAvailable(props.userConfig?.tools, entry.source)
      )
      .map((entry) => ({
        id: `plugin:${entry.source.id}`,
        label: entry.label ?? entry.source.id,
        icon: entry.icon,
        info: toolSourceInfo(entry, t),
        emptyMessage: '',
        items: available(entry.tools).map((tool): ToolCandidate => ({
          ref: {
            sourceKind: 'plugin',
            sourceId: entry.source.id,
            toolName: tool.name,
            ...(tool.recipientRevision
              ? { recipientRevision: tool.recipientRevision }
              : {}),
          },
          label: t(tool.labelKey ?? tool.name),
          annotations: tool.annotations,
        })),
      })),
  ]
})

const candidates = computed(() =>
  candidateGroups.value.flatMap((group) => group.items)
)

/** The tools the profile runs without asking that the command lacks */
const profileToolsToAdd = computed(() => {
  if (!profileConfig.value || !profile.value) return []
  const tools: CatalogTool[] = [
    ...CORE_CATALOG.filter(
      (entry) => entry.source.id === 'web' || entry.source.id === 'system'
    ).flatMap((entry) => available(entry.tools)),
    ...pluginSources.value
      .filter((entry) =>
        isSourceAvailable(props.userConfig?.tools, entry.source)
      )
      .flatMap((entry) => available(entry.tools)),
    ...candidates.value
      .filter((item) => item.ref.sourceKind === 'commands' && item.ref.toolName)
      .map((item) => ({
        source: COMMANDS_SOURCE,
        name: item.ref.toolName!,
        recipientRevision: item.ref.recipientRevision,
        annotations: {},
      })),
  ]
  return profileAllowedToolsToAdd(
    profileConfig.value,
    props.command.id,
    profile.value.tools,
    props.userConfig?.tools,
    tools
  )
})

function handleAddProfileTools() {
  emit('update', 'tools', [...toolRefs.value, ...profileToolsToAdd.value])
  isAddModalOpen.value = false
}
/** The hints of a whole source: the strongest of its tools */
const sourceAnnotations = (items: readonly ToolCandidate[]) => ({
  readOnlyHint: items.every((item) => item.annotations.readOnlyHint === true),
  destructiveHint: items.some((item) => isDestructiveTool(item.annotations)),
  openWorldHint: items.some((item) => isOpenWorldTool(item.annotations)),
})
function sourceCandidate(group: ToolCandidateGroup): ToolCandidate | undefined {
  const first = group.items[0]
  if (
    !first ||
    group.items.some((item) => item.ref.recipientRevision !== undefined)
  )
    return undefined
  const { sourceKind, sourceId } = first.ref
  return {
    ref: { sourceKind, sourceId },
    label: `${group.label} · ${t('history.filterAll')}`,
    annotations: sourceAnnotations(group.items),
  }
}

const pickerGroups = computed(() =>
  candidateGroups.value.map((group) => {
    if (!profileConfig.value || group.items.length < 2) return group
    const source = sourceCandidate(group)
    return source ? { ...group, items: [source, ...group.items] } : group
  })
)

const toolRefLabel = (ref: ToolRef) =>
  candidates.value.find(
    (item) =>
      item.ref.sourceKind === ref.sourceKind &&
      item.ref.sourceId === ref.sourceId &&
      item.ref.toolName === ref.toolName
  )?.label ??
  ref.toolName ??
  ref.sourceId

const refKey = (ref: ToolRef) =>
  [ref.sourceKind, ref.sourceId, ref.toolName, ref.recipientRevision].join(':')

const isSelected = (ref: ToolRef) =>
  whitelistHas(
    toolRefs.value,
    { kind: ref.sourceKind, id: ref.sourceId },
    ref.toolName ?? '',
    ref.recipientRevision
  )

const selectedCandidates = computed(() => {
  if (!profileConfig.value)
    return candidates.value.filter((item) => isSelected(item.ref))
  // Existing whole-source grants stay visible even for single-tool groups.
  return candidateGroups.value
    .flatMap((group) => {
      const source = sourceCandidate(group)
      return source ? [source, ...group.items] : group.items
    })
    .filter((item) =>
      toolRefs.value.some((ref) => isSameToolRef(ref, item.ref))
    )
})

/** What the whitelist names that is not there now: it is left out of a run */
const unavailable = computed(() =>
  toolRefs.value.filter(
    (ref) =>
      !candidates.value.some(
        (item) =>
          isSameToolRef(item.ref, ref) ||
          (item.ref.recipientRevision === undefined &&
            ref.toolName === undefined &&
            item.ref.sourceKind === ref.sourceKind &&
            item.ref.sourceId === ref.sourceId)
      )
  )
)

function toggleTool(ref: ToolRef, isAllowed: boolean) {
  // a whole source on the list is split into its tools to take one off
  const expanded = toolRefs.value.flatMap((item) =>
    !profileConfig.value &&
    ref.recipientRevision === undefined &&
    item.sourceKind !== 'commands' &&
    item.toolName === undefined &&
    item.sourceKind === ref.sourceKind &&
    item.sourceId === ref.sourceId
      ? candidates.value
          .filter(
            (candidate) =>
              candidate.ref.sourceKind === ref.sourceKind &&
              candidate.ref.sourceId === ref.sourceId
          )
          .map((candidate) => candidate.ref)
      : [item]
  )
  const others = expanded.filter(
    (item) =>
      !isSameToolRef(item, ref) &&
      !(
        isAllowed &&
        ref.recipientRevision !== undefined &&
        item.sourceKind === ref.sourceKind &&
        item.sourceId === ref.sourceId &&
        (item.toolName === undefined ||
          (item.toolName === ref.toolName &&
            item.recipientRevision === undefined))
      ) &&
      !(
        isAllowed &&
        ref.toolName === undefined &&
        item.sourceKind === ref.sourceKind &&
        item.sourceId === ref.sourceId
      )
  )
  emit('update', 'tools', isAllowed ? [...others, ref] : others)
}

function handleAddTool(ref: ToolRef) {
  toggleTool(ref, true)
  isAddModalOpen.value = false
}

function promptRemoveTool(item: ToolCandidate) {
  toolToRemove.value = { ref: item.ref, label: item.label }
}

function promptRemoveUnavailable(ref: ToolRef) {
  toolToRemove.value = { ref, label: ref.toolName ?? ref.sourceId }
}

function confirmRemoveTool() {
  if (!toolToRemove.value) return
  toggleTool(toolToRemove.value.ref, false)
  toolToRemove.value = null
}
</script>
<style scoped>
.ai-profile-context-note,
.ai-profile-projects-empty {
  margin: 0;
  font-size: var(--text-caption);
  color: var(--app-text-muted);
}

.ai-tools-container {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}

.ai-tools-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
  max-height: 16rem;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.ai-tool-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
  padding: var(--space-xs) var(--space-sm);
  border: 1px solid var(--app-border-subtle);
  border-radius: var(--radius-md);
  background-color: var(--app-surface-raised);
}

.ai-tool-row-main {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  min-width: 0;
  flex: 1;
}

.ai-tool-row-icon {
  flex-shrink: 0;
  color: var(--color-primary);
}

.ai-tool-row-label {
  font-size: var(--text-body);
  color: var(--color-base-content);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ai-tools-unavailable-label {
  margin: var(--space-xs) 0 0;
  font-size: var(--text-caption);
  font-weight: 600;
  color: var(--app-text-muted);
}
</style>
