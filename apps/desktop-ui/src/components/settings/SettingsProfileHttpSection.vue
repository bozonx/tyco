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
        @update:model-value="setState($event as HttpAccess)"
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
        @update="
          (shared, local) =>
            emit('updateHttp', shared as HttpSettings | undefined, local)
        "
      />
    </div>
  </SettingsSection>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import {
  emptyHttpSettings,
  isEmptyHttpSettings,
  mergedHttpAccess,
  sharedHttpAccess,
  splitHttpAccess,
  withEveryHttpAccess,
} from '../../lib/chat-tools/http-access'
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
  HttpAccess,
  HttpSettings,
  ProfileToolSettings,
  ToolCatalogSettings,
} from '@tyco/shared'

/**
 * The HTTP tool of a profile in a section of its own, switched in the header
 * like a tool source: "Off" turns the tool off and keeps its rows, "Ask" and
 * "Allow" set every row and turn it on; rows that differ leave the header
 * unset. Below, the access by kind of destination and the secret variables
 */
const props = defineProps<{
  tools: ProfileToolSettings | undefined
  catalog: ToolCatalogSettings | undefined
  /** Synced with the profile */
  http: HttpSettings | undefined
  /** Kept on this device: the local destinations */
  device: HttpSettings | undefined
  secretVariables: readonly { id: string; name: string }[]
  hasValue: (variableId: string) => boolean
}>()
const emit = defineEmits<{
  updateTools: [tools: ProfileToolSettings]
  /** With `tools` when the header switched the tool on in the same change */
  updateHttp: [
    shared: HttpSettings | undefined,
    device: HttpSettings | undefined,
    tools?: ProfileToolSettings,
  ]
}>()
const { t } = useI18n()

const entry = CORE_CATALOG.find((item) => item.source === HTTP_SOURCE)!

const isAvailable = computed(() =>
  entry.tools.every((tool) => isToolAvailable(props.catalog, tool))
)
const isToolOff = computed(
  () => sourceState(props.catalog, props.tools, entry.tools) === 'off'
)

/** Off, the access every row shares, or nothing when they differ */
const state = computed(() =>
  isToolOff.value
    ? 'off'
    : sharedHttpAccess(
        'profile',
        mergedHttpAccess(props.http?.access, props.device?.access)
      )
)
const isOff = computed(() => !isAvailable.value || isToolOff.value)

const stateOptions = computed(() => [
  {
    id: 'off',
    name: t('settings.accessOff'),
    title: t('settings.accessOffHint'),
  },
  {
    id: 'ask',
    name: t('settings.accessAsk'),
    title: t('chatTools.http.accessAskHint'),
  },
  {
    id: 'allow',
    name: t('settings.accessAllow'),
    title: t('chatTools.http.accessAllowHint'),
  },
])

function setState(next: HttpAccess) {
  const updated = withSourceState(
    props.tools,
    entry.tools,
    next === 'off' ? 'off' : 'allow'
  )
  if (next === 'off') {
    if (updated) emit('updateTools', updated)
    return
  }
  const split = splitHttpAccess(withEveryHttpAccess(next))
  const shared = {
    ...(props.http ?? emptyHttpSettings()),
    access: split.shared,
  }
  emit(
    'updateHttp',
    isEmptyHttpSettings(shared) ? undefined : shared,
    split.device,
    updated
  )
}
</script>
