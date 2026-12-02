<template>
  <SettingsSection
    :title="t('settings.profileTools')"
    :info="t('settings.profileToolsHint')"
  >
    <div class="settings-section-content">
      <SettingsToolSource
        v-for="entry in sources"
        :key="sourceKey(entry.source)"
        :icon="entry.icon"
        :title="sourceLabel(entry)"
        :info="sourceInfo(entry)"
        :off="!isAvailable(entry) || stateOfSource(entry) === 'off'"
      >
        <template #actions>
          <Badge v-if="!isAvailable(entry)" tone="muted">
            {{ t('toolPermissions.sourceOffEverywhere') }}
          </Badge>
          <SegmentedControl
            v-else
            size="sm"
            :label="sourceLabel(entry)"
            :model-value="stateOfSource(entry)"
            :options="stateOptions"
            @update:model-value="setSourceState(entry, $event as ToolState)"
          />
        </template>
        <template v-if="isAvailable(entry) && stateOfSource(entry) !== 'off'">
          <SettingsToolRow
            v-for="tool in entry.tools"
            :key="tool.name"
            :name="tool.name"
            :label="toolLabel(tool)"
            :annotations="tool.annotations"
          >
            <Badge v-if="!isToolAvailable(catalog, tool)" tone="muted">
              {{ t('toolPermissions.toolOffEverywhere') }}
            </Badge>
            <SegmentedControl
              v-else
              size="sm"
              :label="toolLabel(tool)"
              :model-value="stateOf(tool)"
              :options="stateOptions"
              @update:model-value="
                emit('update', withToolState(tools, tool, $event as ToolState))
              "
            />
          </SettingsToolRow>
        </template>
      </SettingsToolSource>
      <slot />
      <div
        v-if="leakTargets?.length"
        class="tool-chat-approvals"
        data-testid="tool-leak-approvals"
      >
        <span class="tool-chat-approvals-title">
          {{ t('toolPermissions.chatApprovalsTitle') }}
        </span>
        <div class="tool-chat-approvals-list">
          <div
            v-for="target in leakTargets"
            :key="target"
            class="tool-chat-approval-row"
          >
            <span class="tool-chat-approval-target">
              {{ formatLeakTarget(target) }}
            </span>
            <Button
              size="xs"
              variant="ghost"
              icon="mdi:close"
              :aria-label="t('common.remove')"
              @click="emit('removeLeakTarget', target)"
            />
          </div>
        </div>
      </div>
    </div>
  </SettingsSection>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import {
  effectiveToolState,
  isSourceAvailable,
  isToolAvailable,
  sourceKey,
  sourceState,
  withSourceState,
  withToolState,
} from '../../lib/chat-tools/tool-catalog'
import {
  type CatalogSourceEntry,
  type CatalogToolEntry,
  toolSourceInfo,
} from '../../lib/chat-tools/tool-catalog-entries'
import Badge from '../common/Badge.vue'
import Button from '../common/Button.vue'
import SegmentedControl from '../common/SegmentedControl.vue'
import SettingsSection from './SettingsSection.vue'
import SettingsToolRow from './SettingsToolRow.vue'
import SettingsToolSource from './SettingsToolSource.vue'
import type {
  ProfileToolSettings,
  ToolCatalogSettings,
  ToolState,
} from '@tyco/shared'

const props = defineProps<{
  sources: readonly CatalogSourceEntry[]
  tools: ProfileToolSettings | undefined
  catalog: ToolCatalogSettings | undefined
  leakTargets?: readonly string[]
}>()
const emit = defineEmits<{
  update: [tools: ProfileToolSettings]
  removeLeakTarget: [target: string]
}>()
defineSlots<{
  /** The sources picked one by one: MCP servers */
  default?: () => unknown
}>()
const { t } = useI18n()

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

const isAvailable = (entry: CatalogSourceEntry) =>
  isSourceAvailable(props.catalog, entry.source)
const stateOfSource = (entry: CatalogSourceEntry) =>
  sourceState(props.catalog, props.tools, entry.tools)

/** Sets every tool of the source at once; a tool may differ afterwards */
function setSourceState(entry: CatalogSourceEntry, state: ToolState) {
  const updated = withSourceState(props.tools, entry.tools, state)
  if (updated) emit('update', updated)
}
const stateOf = (tool: CatalogToolEntry) =>
  effectiveToolState(props.catalog, props.tools, tool)

const sourceLabel = (entry: CatalogSourceEntry) =>
  entry.label ?? t(entry.labelKey ?? '')
const toolLabel = (tool: CatalogToolEntry) =>
  tool.label ?? t(tool.labelKey ?? tool.name)

const sourceInfo = (entry: CatalogSourceEntry) => toolSourceInfo(entry, t)

const formatLeakTarget = (target: string) =>
  target.startsWith('host:') ? target.slice(5) : target
</script>

<style scoped>
.tool-chat-approvals {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
  padding-top: var(--space-sm);
  border-top: 1px solid var(--app-border-subtle);
}
.tool-chat-approvals-title {
  font-size: var(--text-caption);
  font-weight: 500;
  color: var(--app-text-muted);
}
.tool-chat-approvals-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}
.tool-chat-approval-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
  padding: var(--space-xs) var(--space-sm);
  border-radius: var(--radius-sm);
  background: var(--app-surface-raised);
}
.tool-chat-approval-target {
  font-size: var(--text-caption);
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}
</style>
