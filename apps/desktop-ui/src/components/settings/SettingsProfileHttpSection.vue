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
      <div
        v-if="allApprovals.length"
        class="http-chat-approvals"
        data-testid="http-chat-approvals"
      >
        <span class="http-chat-approvals-title">
          {{ t('chatTools.http.chatApprovalsTitle') }}
        </span>
        <div class="http-chat-approvals-list">
          <div
            v-for="item in allApprovals"
            :key="`${item.addressClass}:${item.origin}`"
            class="http-chat-approval-row"
          >
            <div class="http-chat-approval-info">
              <span class="http-chat-approval-origin">{{ item.origin }}</span>
              <span class="http-chat-approval-badges">
                <Badge v-if="item.access" tone="muted">
                  {{
                    t(
                      item.access === 'write'
                        ? 'chatTools.http.approvalWrite'
                        : 'chatTools.http.approvalRead'
                    )
                  }}
                </Badge>
                <Badge
                  v-for="varId in item.secretVariableIds ?? []"
                  :key="varId"
                  tone="muted"
                >
                  {{ secretVariableName(varId) }}
                </Badge>
                <Badge v-if="isDeviceHttpApproval(item)" tone="muted">
                  {{ t('chatTools.http.onThisDevice') }}
                </Badge>
              </span>
            </div>
            <Button
              size="xs"
              variant="ghost"
              icon="mdi:close"
              :aria-label="t('common.remove')"
              @click="emit('removeApproval', item.origin, item.addressClass)"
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
import { isDeviceHttpApproval } from '../../lib/ai-profiles/profile-chat-approvals'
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
import Button from '../common/Button.vue'
import SegmentedControl from '../common/SegmentedControl.vue'
import HttpToolSettings from './HttpToolSettings.vue'
import SettingsSection from './SettingsSection.vue'
import type {
  AddressClass,
  HttpAccess,
  HttpOriginApproval,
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
  /** Kept on this device: the local destinations and local approvals */
  device: HttpSettings | undefined
  /** Remembered public HTTP origin approvals synced with the profile */
  chatApprovals?: readonly HttpOriginApproval[]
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
  removeApproval: [origin: string, addressClass: AddressClass]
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

const allApprovals = computed<HttpOriginApproval[]>(() => [
  ...(props.chatApprovals ?? []),
  ...(props.device?.chatApprovals ?? []),
])

const secretVariableName = (variableId: string) =>
  props.secretVariables.find((item) => item.id === variableId)?.name ??
  variableId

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
  const split = splitHttpAccess(withEveryHttpAccess(next), props.device)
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

<style scoped>
.http-chat-approvals {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
  padding-top: var(--space-sm);
  border-top: 1px solid var(--app-border-subtle);
}
.http-chat-approvals-title {
  font-size: var(--text-caption);
  font-weight: 500;
  color: var(--app-text-muted);
}
.http-chat-approvals-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}
.http-chat-approval-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
  padding: var(--space-xs) var(--space-sm);
  border-radius: var(--radius-sm);
  background: var(--app-surface-raised);
}
.http-chat-approval-info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-xs);
  min-width: 0;
}
.http-chat-approval-origin {
  font-size: var(--text-caption);
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}
.http-chat-approval-badges {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}
</style>
