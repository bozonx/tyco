<template>
  <SettingsSection
    :title="t('chatTools.commands.profileGroup')"
    :info="t('chatTools.commands.groupHint')"
  >
    <template v-if="settings" #description>
      <InlineAction @click="settings.navigate('commands')">
        {{ t('chatTools.commands.openSettings') }}
      </InlineAction>
    </template>
    <template #actions>
      <Badge v-if="!isAvailable" tone="muted">
        {{ t('toolPermissions.sourceOffEverywhere') }}
      </Badge>
      <SegmentedControl
        v-else-if="supportedCommands.length"
        size="sm"
        :label="t('chatTools.commands.profileGroup')"
        :model-value="groupState"
        :options="stateOptions"
        @update:model-value="setGroupState($event as ToolState)"
      />
    </template>
    <div
      class="settings-section-content profile-command-tools"
      :class="{ 'opacity-60': isOff }"
      :inert="isOff"
    >
      <div v-if="!supportedCommands.length" class="profile-command-empty">
        {{ t('chatTools.commands.noCommandsHint') }}
      </div>

      <template v-if="supportedCommands.length">
        <div class="profile-command-tools-actions">
          <SegmentedControl
            size="sm"
            :label="t('chatTools.commands.pickMode')"
            :model-value="isPicking ? 'some' : 'all'"
            :options="pickModeOptions"
            @update:model-value="setPicking($event === 'some')"
          />
          <template v-if="isPicking && supportedCommands.length > 1">
            <Button
              size="xs"
              variant="ghost"
              :disabled="allSelected"
              @click="selectAll"
            >
              {{ t('chatTools.commands.selectAll') }}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              :disabled="noneSelected"
              @click="deselectAll"
            >
              {{ t('chatTools.commands.deselectAll') }}
            </Button>
          </template>
        </div>
        <ul class="profile-command-tools-list">
          <li
            v-for="command in visibleCommands"
            :key="command.id"
            class="profile-command-item"
            :title="command.description"
          >
            <FieldCheckbox
              v-if="isPicking"
              :model-value="isPicked(command.id)"
              :label="commandLabel(command)"
              @update:model-value="toggle(command.id, $event)"
            />
            <span v-else class="profile-command-title">
              {{ commandLabel(command) }}
            </span>
          </li>
        </ul>
      </template>
    </div>
  </SettingsSection>
</template>

<script setup lang="ts">
import { computed, inject } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { isCommandOfferedByDefaultForProfile } from '../../lib/chat-tools/command-tools'
import {
  COMMANDS_SOURCE,
  COMMAND_TOOL,
  type CatalogTool,
  isCommandPicked,
  isSourceAvailable,
  sourceState,
  withPickedCommands,
  withSourceState,
} from '../../lib/chat-tools/tool-catalog'
import { commandRecipientRevision } from '../../lib/commands/command-revision'
import { commandLabel } from '../../lib/commands/command-runtime'
import { SETTINGS_CONTEXT_KEY } from '../../lib/settings/settings-context'
import { isOnPlatform } from '../../lib/variables/command-variables'
import Badge from '../common/Badge.vue'
import Button from '../common/Button.vue'
import FieldCheckbox from '../common/FieldCheckbox.vue'
import InlineAction from '../common/InlineAction.vue'
import SegmentedControl from '../common/SegmentedControl.vue'
import SettingsSection from './SettingsSection.vue'
import type {
  CommandConfig,
  ProfileToolSettings,
  ToolCatalogSettings,
  ToolState,
} from '@tyco/shared'

/**
 * The commands a profile's chat may run: all of them, new ones too, or only
 * those picked; and whether a run asks first
 */
const props = defineProps<{
  commands: readonly CommandConfig[]
  profileId?: string
  tools: ProfileToolSettings | undefined
  catalog: ToolCatalogSettings | undefined
  currentPlatform?: string
  revision?: (command: CommandConfig) => string
  canOffer?: (command: CommandConfig) => boolean
}>()

const emit = defineEmits<{ update: [tools: ProfileToolSettings] }>()

const { t } = useI18n()

/** Absent outside the settings window, e.g. in isolated tests */
const settings = inject(SETTINGS_CONTEXT_KEY, null)

const stateOptions = computed(() => [
  {
    id: 'off',
    name: t('settings.accessOff'),
    title: t('settings.accessOffHint'),
  },
  {
    id: 'ask',
    name: t('settings.accessAsk'),
    title: t('settings.accessAskHint'),
  },
  {
    id: 'allow',
    name: t('settings.accessAllow'),
    title: t('settings.accessAllowHint'),
  },
])

const pickModeOptions = computed(() => [
  { id: 'all', name: t('chatTools.commands.pickAll') },
  { id: 'some', name: t('chatTools.commands.pickSome') },
])

function hasDescription(command: CommandConfig): boolean {
  return Boolean(command.description?.trim())
}

function isCurrentPlatform(command: CommandConfig): boolean {
  return isOnPlatform(command.platforms, props.currentPlatform ?? '')
}

function isSupported(command: CommandConfig): boolean {
  return (
    hasDescription(command) &&
    isCurrentPlatform(command) &&
    (props.canOffer?.(command) ?? true)
  )
}

const supportedCommands = computed(() => props.commands.filter(isSupported))
const defaultSupportedCommands = computed(() =>
  props.profileId
    ? supportedCommands.value.filter((cmd) =>
        isCommandOfferedByDefaultForProfile(cmd, props.profileId!)
      )
    : supportedCommands.value
)
const visibleCommands = computed(() =>
  isPicking.value ? supportedCommands.value : defaultSupportedCommands.value
)
const isAvailable = computed(() =>
  isSourceAvailable(props.catalog, COMMANDS_SOURCE)
)

/** The commands as tools, for their policy; every one, picked or not */
const commandTools = computed<CatalogTool[]>(() =>
  supportedCommands.value.map((command) => ({
    source: COMMANDS_SOURCE,
    name: command.id,
    recipientRevision: (props.revision ?? commandRecipientRevision)(command),
    annotations: COMMAND_TOOL,
  }))
)

/** The policy of the commands, whichever are picked */
const groupState = computed(() =>
  sourceState(
    props.catalog,
    withPickedCommands(props.tools, undefined),
    commandTools.value
  )
)

const isOff = computed(() => !isAvailable.value || groupState.value === 'off')

function setGroupState(state: ToolState) {
  const updated = withSourceState(props.tools, commandTools.value, state)
  if (updated) emit('update', updated)
}

const isPicking = computed(() => Boolean(props.tools?.pickedCommandIds))
const isPicked = (commandId: string) => isCommandPicked(props.tools, commandId)

/**
 * The ids of commands that still exist: a removed command leaves its id in the
 * profile, which is a file of its own, until the list is changed
 */
const existingPickedIds = () => {
  const ids = new Set(props.commands.map((command) => command.id))
  return (props.tools?.pickedCommandIds ?? []).filter((id) => ids.has(id))
}

const pick = (commandIds: readonly string[] | undefined) =>
  emit('update', withPickedCommands(props.tools, commandIds))

/** Picking starts from what is offered by default for this profile */
function setPicking(isOn: boolean) {
  if (isOn === isPicking.value) return
  pick(
    isOn
      ? defaultSupportedCommands.value.map((command) => command.id)
      : undefined
  )
}

function toggle(commandId: string, isOn: boolean) {
  const others = existingPickedIds().filter((id) => id !== commandId)
  pick(isOn ? [...others, commandId] : others)
}

const allSelected = computed(() =>
  supportedCommands.value.every((command) => isPicked(command.id))
)
const noneSelected = computed(
  () => !supportedCommands.value.some((command) => isPicked(command.id))
)

function selectAll() {
  pick([
    ...new Set([
      ...existingPickedIds(),
      ...supportedCommands.value.map((command) => command.id),
    ]),
  ])
}

function deselectAll() {
  const supported = new Set(supportedCommands.value.map((c) => c.id))
  pick(existingPickedIds().filter((id) => !supported.has(id)))
}
</script>

<style scoped>
.profile-command-tools {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  padding-block: var(--space-xs);
}

.profile-command-tools-actions {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
}

.profile-command-tools-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--app-border-subtle);
  border-radius: var(--radius-md);
  background-color: var(--app-border-subtle);
  overflow: hidden;
}

.profile-command-tools-list > .profile-command-item {
  min-width: 0;
  padding: var(--space-xs) var(--space-md);
  border-bottom: none;
  background-color: var(--app-surface-raised);
}

.profile-command-tools-list > .profile-command-item:hover {
  background-color: var(--app-hover);
}

.profile-command-tools-list > .profile-command-item:last-child:nth-child(odd) {
  grid-column: span 2;
}

.profile-command-title {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.profile-command-empty {
  padding: var(--space-sm);
  color: var(--app-text-muted);
  font-size: var(--text-caption);
}
</style>
