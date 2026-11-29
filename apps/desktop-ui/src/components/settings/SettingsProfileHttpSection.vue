<template>
  <SettingsSection
    :title="t('chatTools.http.group')"
    :info="t('chatTools.http.profileSettingsHint')"
  >
    <template #actions>
      <Badge v-if="!isAvailable" tone="muted">
        {{ t('toolPermissions.sourceOffEverywhere') }}
      </Badge>
      <SegmentedControl
        v-else
        size="sm"
        :label="t('chatTools.http.group')"
        :model-value="state"
        :options="stateOptions"
        @update:model-value="setState($event as ToolState)"
      />
    </template>
    <div
      class="settings-section-content"
      :class="{ 'opacity-60': isOff }"
      :inert="isOff"
    >
      <HttpToolSettings
        kind="profile"
        :shared="http"
        :device="device"
        :secret-variables="secretVariables"
        :has-value="hasValue"
        @update="(shared, local) => emit('updateHttp', shared, local)"
      />
    </div>
  </SettingsSection>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import {
  HTTP_SOURCE,
  isToolAvailable,
  sourceState,
  withSourceState,
} from '../../lib/chat-tools/tool-catalog'
import { CORE_CATALOG } from '../../lib/chat-tools/tool-catalog-entries'
import Badge from '../common/Badge.vue'
import SegmentedControl from '../common/SegmentedControl.vue'
import HttpToolSettings from './HttpToolSettings.vue'
import SettingsSection from './SettingsSection.vue'
import type {
  HttpSettings,
  ProfileToolSettings,
  ToolCatalogSettings,
  ToolState,
} from '@tyco/shared'

/**
 * The HTTP tool of a profile in a section of its own: switched in the header,
 * its network access, rules and granted secret variables below. It is not in
 * the list of tools, since its rules, not a policy, decide each call
 */
const props = defineProps<{
  tools: ProfileToolSettings | undefined
  catalog: ToolCatalogSettings | undefined
  /** Synced with the profile */
  http: HttpSettings | undefined
  /** Kept on this device: the local destinations */
  device: HttpSettings | undefined
  secretVariables: readonly {
    id: string
    name: string
    aiHttpOrigin?: string
  }[]
  hasValue: (variableId: string) => boolean
}>()
const emit = defineEmits<{
  updateTools: [tools: ProfileToolSettings]
  updateHttp: [
    shared: HttpSettings | undefined,
    device: HttpSettings | undefined,
  ]
}>()
const { t } = useI18n()

const entry = CORE_CATALOG.find((item) => item.source === HTTP_SOURCE)!

const isAvailable = computed(() =>
  entry.tools.every((tool) => isToolAvailable(props.catalog, tool))
)

/** Off or "by rules": the rules decide each call, "allow" means the same */
const state = computed(() => {
  const own = sourceState(props.catalog, props.tools, entry.tools)
  return own === 'off' ? 'off' : 'ask'
})
const isOff = computed(() => !isAvailable.value || state.value === 'off')

const stateOptions = computed(() => [
  {
    id: 'off',
    name: t('settings.accessOff'),
    title: t('settings.accessOffHint'),
  },
  {
    id: 'ask',
    name: t('toolPermissions.byRules'),
    title: t('toolPermissions.byRulesHint'),
  },
])

function setState(next: ToolState) {
  const updated = withSourceState(props.tools, entry.tools, next)
  if (updated) emit('updateTools', updated)
}
</script>
