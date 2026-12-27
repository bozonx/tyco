<template>
  <div class="custom-action-fields">
    <FieldRow
      group
      class="action-field"
      vertical
      density="compact"
      :label="t('settings.actionWebhookUrlLabel')"
      :info="t('settings.actionWebhookUrlInfo', { placeholder: TEXT })"
      :warning="urlWarnings"
    >
      <div class="action-field-row">
        <SegmentedControl
          class="shrink-0"
          :model-value="webhook.method || 'POST'"
          :label="t('settings.actionWebhookMethod')"
          :options="[
            { id: 'POST', name: 'POST' },
            { id: 'GET', name: 'GET' },
          ]"
          @update:model-value="update('method', $event)"
        />
        <ActionTemplateField
          can-use-variables
          can-use-secret-variables
          :model-value="webhook.url"
          placeholder="https://"
          @update:model-value="update('url', $event)"
        />
      </div>
    </FieldRow>

    <FieldRow
      v-if="(webhook.method || 'POST') === 'POST'"
      class="action-field"
      vertical
      density="compact"
      :label="t('settings.actionWebhookBodyLabel')"
      :info="t('settings.actionWebhookBodyInfo', { placeholder: TEXT })"
      :warning="warningsOf('payloadTemplate')"
    >
      <ActionTemplateField
        multiline
        can-use-variables
        can-use-secret-variables
        :model-value="webhook.payloadTemplate"
        :placeholder="t('settings.actionWebhookPayloadPlaceholder')"
        @update:model-value="update('payloadTemplate', $event)"
      />
    </FieldRow>

    <FieldRow
      class="action-field"
      vertical
      density="compact"
      :label="t('settings.actionWebhookHeadersLabel')"
      :info="t('settings.actionWebhookHeadersInfo')"
      :warning="warningsOf('headers')"
    >
      <div v-if="headerRows.length" class="header-rows">
        <div
          v-for="(header, headerIndex) in headerRows"
          :key="headerIndex"
          class="action-field-row"
        >
          <FieldInput
            class="header-name"
            :aria-label="t('settings.actionWebhookHeaderName')"
            :model-value="header[0]"
            :placeholder="t('settings.actionWebhookHeaderName')"
            @update:model-value="updateHeader(headerIndex, 0, $event)"
          />
          <ActionTemplateField
            can-use-variables
            can-use-secret-variables
            without-text
            :aria-label="t('settings.actionWebhookHeaderValue')"
            :model-value="header[1]"
            :placeholder="t('settings.actionWebhookHeaderValue')"
            @update:model-value="updateHeader(headerIndex, 1, $event)"
          />
          <IconButton
            variant="ghost"
            size="sm"
            @click="removeHeader(headerIndex)"
            :label="t('common.remove')"
            icon="mdi:close"
          />
        </div>
      </div>
      <p v-if="hasPlainCredential" class="action-field-hint text-muted">
        {{ t('settings.actionWebhookHeaderUseSecretVariable') }}
      </p>
      <p v-if="duplicateHeaders.size" class="action-field-warning">
        {{ t('settings.actionWebhookHeaderDuplicate') }}
      </p>
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          icon="mdi:plus"
          @click="addHeader"
        >
          {{ t('common.add') }}
        </Button>
      </div>
    </FieldRow>
  </div>
</template>
<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'

import { useCommandValidation } from '../../composables/use-command-validation'
import { useI18n } from '../../composables/use-i18n'
import { useSettingsVariables } from '../../composables/use-settings-variables'
import { webhookOperationConfig } from '../../lib/commands/command-config'
import {
  type WebhookHeaderRow,
  addWebhookHeaderRow,
  duplicateWebhookHeaderRows,
  isSameWebhookHeaders,
  isSensitiveHeaderName,
  removeWebhookHeaderRow,
  updateWebhookHeaderRow,
  webhookHeaderRows,
  webhookHeadersFromRows,
} from '../../lib/commands/webhook-header-rows'
import { webhookSendsSecretOverHttp } from '../../lib/custom-actions/webhook-executor'
import { SETTINGS_CONTEXT_KEY } from '../../lib/settings/settings-context'
import Button from '../common/Button.vue'
import FieldInput from '../common/FieldInput.vue'
import FieldRow from '../common/FieldRow.vue'
import IconButton from '../common/IconButton.vue'
import SegmentedControl from '../common/SegmentedControl.vue'
import ActionTemplateField from './ActionTemplateField.vue'
import type { CommandConfig } from '@tyco/shared'
import {
  ACTION_TEXT_PLACEHOLDER as TEXT,
  variableReferences,
} from '@tyco/shared'

const props = defineProps<{ command: CommandConfig }>()
const emit = defineEmits<{ update: [field: string, value: unknown] }>()
const { t } = useI18n()
const warningsOf = useCommandValidation(() => props.command)
function update(field: string, value: unknown) {
  emit('update', field, value)
}

const webhook = computed(() => webhookOperationConfig(props.command))
const context = inject(SETTINGS_CONTEXT_KEY, null)
const settingsVariables = useSettingsVariables()
const urlWarnings = computed(() => [
  ...warningsOf('url'),
  ...(webhookSendsSecretOverHttp(
    webhook.value,
    context?.draft.value.variables ?? [],
    settingsVariables()
  )
    ? [t('settings.actionWebhookSecretOverHttp')]
    : []),
])
// the rows live here, so a row without a name or with a repeated one is kept
// while it is edited; the config gets the named headers
const headerRows = ref<WebhookHeaderRow[]>([])
const configHeaders = computed(() =>
  props.command.operationId === 'webhook' ? webhook.value.headers : {}
)
watch(
  [() => props.command.id, configHeaders],
  ([id], [previousId]) => {
    if (
      id === previousId &&
      isSameWebhookHeaders(
        webhookHeadersFromRows(headerRows.value),
        configHeaders.value
      )
    )
      return
    headerRows.value = webhookHeaderRows(configHeaders.value)
  },
  { immediate: true }
)
const duplicateHeaders = computed(() =>
  duplicateWebhookHeaderRows(headerRows.value)
)

/** The names of the secret variables of the settings */
const secretNames = computed(
  () =>
    new Set(
      (context?.draft.value.variables ?? [])
        .filter((variable) => variable.isSecret)
        .map((variable) => variable.name)
    )
)
/**
 * A header named like a credential, e.g. `Authorization`, whose value is typed
 * as it is: a secret variable would keep it out of the config
 */
const hasPlainCredential = computed(() =>
  headerRows.value.some(
    ([name, value]) =>
      isSensitiveHeaderName(name) &&
      value.trim() !== '' &&
      !variableReferences(value).some((ref) => secretNames.value.has(ref))
  )
)

function setHeaders(rows: WebhookHeaderRow[]) {
  headerRows.value = rows
  const headers = webhookHeadersFromRows(rows)
  if (!isSameWebhookHeaders(headers, configHeaders.value))
    update('headers', headers)
}

function updateHeader(index: number, part: 0 | 1, value: string) {
  setHeaders(updateWebhookHeaderRow(headerRows.value, index, part, value))
}

function addHeader() {
  const rows = addWebhookHeaderRow(headerRows.value)
  if (rows) setHeaders(rows)
}

function removeHeader(index: number) {
  setHeaders(removeWebhookHeaderRow(headerRows.value, index))
}
</script>
<style scoped>
.action-field-warning {
  font-size: var(--text-caption);
  color: var(--color-warning);
}

.action-field-hint {
  font-size: var(--text-caption);
}

.header-rows {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm, 0.5rem);
}

.header-name {
  width: 10rem;
  flex: none;
}
</style>
