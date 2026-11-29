<template>
  <FieldRow
    vertical
    density="compact"
    :label="t('commands.aiPromptLabel')"
    :info="t('commands.aiPromptInfo')"
    :warning="warnings"
  >
    <div class="flex items-start gap-1">
      <FieldPromptTextArea
        class="flex-1"
        :model-value="config.prompt"
        :placeholder="t('commands.aiPromptPlaceholder')"
        :modal-title="t('commands.aiPromptLabel')"
        auto-resize
        @update:model-value="emit('update', 'prompt', $event)"
      />
      <VariableInsertMenu
        @insert="emit('update', 'prompt', `${config.prompt}${$event}`)"
      />
    </div>
    <VariableReferenceHints :templates="[config.prompt]" />
  </FieldRow>
  <div v-if="profile" class="ai-capabilities-summary">
    <span>{{ t('commands.profileCapabilitiesSummary') }}</span>
    <InfoTooltip :aria-label="t('commands.profileCapabilities')">
      <p class="ai-capabilities-title">
        {{ t('commands.profileCapabilities') }}
      </p>
      <ul class="ai-capabilities">
        <li v-if="profileFileActions.length">
          {{ t('chat.fileLocation.profileFiles') }}:
          {{ profileFileActions.join(', ') }}
        </li>
        <li v-if="fileCapabilities?.readableProjectCount">
          {{
            t('commands.profileProjectsSummary', {
              readCount: fileCapabilities.readableProjectCount,
              writeCount: fileCapabilities.writableProjectCount,
            })
          }}
        </li>
        <li v-if="profile.memoryMode !== 'off'">
          {{ t('settings.profileMemoryTitle') }}:
          {{ t('settings.profileMemoryModeReadOnly') }}
        </li>
        <li v-for="group in allowedGroups" :key="group.id">
          {{ group.label }}:
          {{ group.items.map((item) => item.label).join(', ') }}
        </li>
        <li v-if="!hasCapabilities">
          {{ t('commands.profileNoCapabilities') }}
        </li>
      </ul>
      <p v-if="askingCandidates.length" class="ai-capabilities-note">
        {{ t('commands.profileAsksToolsNote') }}
      </p>
      <p v-if="hasAskingFiles" class="ai-capabilities-note">
        {{ t('commands.profileAsksFilesNote') }}
      </p>
    </InfoTooltip>
    <Button
      v-if="hasAskingFiles && settingsContext"
      size="xs"
      variant="ghost"
      @click="
        settingsContext.navigate(
          `${profileTab(profileKey)}#profile-project-access`
        )
      "
    >
      {{ t('settings.projectsTitle') }}
    </Button>
  </div>
  <FieldRow
    vertical
    density="compact"
    :label="
      t(profileConfig ? 'commands.profileExtraTools' : 'commands.aiTools')
    "
    :info="
      t(
        profileConfig
          ? 'commands.profileExtraToolsInfo'
          : 'commands.aiToolsInfo'
      )
    "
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
            <ToolHintBadges :annotations="item.annotations" warnings-only />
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
              <span class="ai-tool-row-label">{{
                toolRef.toolName ?? toolRef.sourceId
              }}</span>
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
      @close="isAddModalOpen = false"
      @add="handleAddTool"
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
      :shared="config.http"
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
import { profileCommandFileCapabilities } from '../../lib/chat-tools/file-tools'
import {
  COMMANDS_SOURCE,
  COMMAND_TOOL,
  type CatalogTool,
  FILES_SOURCE,
  HTTP_SOURCE,
  READ_ONLY_TOOL,
  commandToolRef,
  isGrantedByCommand,
  isOpenWorldTool,
  isSameToolRef,
  isSourceAvailable,
  isToolAvailable,
  toolStateIn,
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
  profileCommandOperationConfigOf,
  profileCommandProfileKey,
  profileCommandScope,
} from '../../lib/profile-commands/profile-command-config'
import { SETTINGS_CONTEXT_KEY } from '../../lib/settings/settings-context'
import { profileTab } from '../../lib/settings/settings-navigation'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import { useIpcStore } from '../../stores/ipc'
import { useOperationsStore } from '../../stores/operations'
import { useSecretsStore } from '../../stores/secrets'
import AppIcon from '../common/AppIcon.vue'
import Badge from '../common/Badge.vue'
import Button from '../common/Button.vue'
import ConfirmModal from '../common/ConfirmModal.vue'
import FieldPromptTextArea from '../common/FieldPromptTextArea.vue'
import FieldRow from '../common/FieldRow.vue'
import IconButton from '../common/IconButton.vue'
import InfoTooltip from '../common/InfoTooltip.vue'
import ToolHintBadges from '../common/ToolHintBadges.vue'
import AiCommandAddToolModal, {
  type ToolCandidate,
  type ToolCandidateGroup,
} from './AiCommandAddToolModal.vue'
import HttpToolSettings from './HttpToolSettings.vue'
import VariableInsertMenu from './VariableInsertMenu.vue'
import VariableReferenceHints from './VariableReferenceHints.vue'
import {
  type AiFileRoot,
  type CommandConfig,
  type HttpCommandSettings,
  type HttpSettings,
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
  () => profileConfig.value?.extraTools ?? config.value.tools
)
const aiProfiles = useAiProfilesStore()
const ipc = useIpcStore()
const profileKey = computed(() =>
  profileConfig.value ? profileCommandProfileKey(profileConfig.value) : ''
)
const profile = computed(() =>
  profileKey.value ? aiProfiles.getProfile(profileKey.value) : undefined
)
const scope = computed(() =>
  profile.value && profileConfig.value
    ? profileCommandScope(
        profileConfig.value,
        props.command.id,
        profile.value,
        props.userConfig?.tools
      )
    : undefined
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

const fileCapabilities = computed(() =>
  scope.value
    ? profileCommandFileCapabilities(scope.value, fileRoots.value)
    : undefined
)
const profileFileActions = computed(() => [
  ...(fileCapabilities.value?.canReadProfile
    ? [t('chatTools.files.readFile')]
    : []),
  ...(fileCapabilities.value?.canCreateProfileFile
    ? [t('chatTools.files.newFile')]
    : []),
])
const hasAskingFiles = computed(
  () =>
    Boolean(
      scope.value && isSourceAvailable(scope.value.catalog, FILES_SOURCE)
    ) &&
    fileRoots.value.some(
      (root) =>
        !root.unavailable &&
        [root.read, root.write, root.delete].includes('ask')
    )
)

const commands = computed(() => normalizeCommands(props.userConfig?.commands))

// the device part lives in the settings draft; elsewhere there is none
const settingsContext = inject(SETTINGS_CONTEXT_KEY, null)
const secretsStore = useSecretsStore()
const hasHttpTool = computed(
  () =>
    !profileConfig.value &&
    settingsContext !== null &&
    whitelistHas(config.value.tools, HTTP_SOURCE, 'http_request')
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
            !profileConfig.value ||
            (command.isEnabled &&
              isToolAvailable(props.userConfig?.tools, {
                source: COMMANDS_SOURCE,
                name: command.id,
              }))
        )
        .map((command): ToolCandidate => ({
          ref: commandToolRef(command.id),
          label: commandLabel(command),
          // what a command does is not known: it shows no hints
          annotations: {},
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
/** The hints of a whole source: the strongest of its tools */
const sourceAnnotations = (items: readonly ToolCandidate[]) => ({
  readOnlyHint: items.every((item) => item.annotations.readOnlyHint === true),
  destructiveHint: items.some(
    (item) => item.annotations.destructiveHint === true
  ),
  openWorldHint: items.some((item) => item.annotations.openWorldHint === true),
})
const pickerGroups = computed(() =>
  candidateGroups.value.map((group) => {
    const first = group.items[0]
    if (!profileConfig.value || !first) return group
    const { sourceKind, sourceId } = first.ref
    const source: ToolCandidate = {
      ref: { sourceKind, sourceId },
      label: `${group.label} · ${t('history.filterAll')}`,
      annotations: sourceAnnotations(group.items),
    }
    // what the profile asks for comes first: a command runs it only if added
    const asking = group.items
      .filter((item) => isAsking(item))
      .map((item) => ({ ...item, note: t('commands.profileAsksNote') }))
    const others = group.items.filter((item) => !isAsking(item))
    return { ...group, items: [source, ...asking, ...others] }
  })
)

const catalogTool = (item: ToolCandidate): CatalogTool => ({
  source: { kind: item.ref.sourceKind, id: item.ref.sourceId },
  name: item.ref.toolName ?? '',
  // a command counts as reaching outside, though it shows no hints
  annotations:
    item.ref.sourceKind === 'commands' ? COMMAND_TOOL : item.annotations,
})
const allowedGroups = computed(() => {
  const current = scope.value
  if (!current) return []
  return candidateGroups.value
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        const tool = catalogTool(item)
        return (
          toolStateIn(current, tool) === 'allow' &&
          (profile.value?.memoryMode === 'off' ||
            !isOpenWorldTool(tool.annotations) ||
            isGrantedByCommand(current, tool))
        )
      }),
    }))
    .filter((group) => group.items.length)
})
/** A tool the profile asks for: the command, which asks nothing, has it off */
function isAsking(item: ToolCandidate) {
  const current = scope.value
  if (!current) return false
  const tool = catalogTool(item)
  return (
    toolStateIn({ ...current, kind: 'profile' }, tool) === 'ask' &&
    toolStateIn(current, tool) === 'off'
  )
}
const askingCandidates = computed(() => candidates.value.filter(isAsking))
const hasCapabilities = computed(
  () =>
    allowedGroups.value.length > 0 ||
    profileFileActions.value.length > 0 ||
    Boolean(fileCapabilities.value?.readableProjectCount) ||
    Boolean(fileCapabilities.value?.writableProjectCount) ||
    profile.value?.memoryMode !== 'off'
)

const refKey = (ref: ToolRef) =>
  [ref.sourceKind, ref.sourceId, ref.toolName ?? ''].join(':')

const isSelected = (ref: ToolRef) =>
  whitelistHas(
    toolRefs.value,
    { kind: ref.sourceKind, id: ref.sourceId },
    ref.toolName ?? ''
  )

const selectedCandidates = computed(() => {
  if (!profileConfig.value)
    return candidates.value.filter((item) => isSelected(item.ref))
  return pickerGroups.value
    .flatMap((group) => group.items)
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
          (ref.toolName === undefined &&
            item.ref.sourceKind === ref.sourceKind &&
            item.ref.sourceId === ref.sourceId)
      )
  )
)

function toggleTool(ref: ToolRef, isAllowed: boolean) {
  // a whole source on the list is split into its tools to take one off
  const expanded = toolRefs.value.flatMap((item) =>
    !profileConfig.value &&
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
        ref.toolName === undefined &&
        item.sourceKind === ref.sourceKind &&
        item.sourceId === ref.sourceId
      )
  )
  emit(
    'update',
    profileConfig.value ? 'extraTools' : 'tools',
    isAllowed ? [...others, ref] : others
  )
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
.ai-capabilities-summary {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  font-size: var(--text-caption);
  color: var(--app-text-muted);
}

.ai-capabilities-title {
  margin: 0 0 var(--space-xs);
  font-weight: 600;
}

.ai-capabilities {
  margin: 0;
  list-style: disc;
  padding-inline-start: var(--space-lg);
}

.ai-capabilities-note {
  margin: var(--space-xs) 0 0;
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
