<template>
  <DisclosurePanel
    class="connection-card"
    :expanded="expanded"
    :title="label"
    :description="providerSummary(provider)"
    :icon="providerIcon(provider)"
    @toggle="emit('toggle')"
  >
    <template #status
      ><Badge :tone="statusTone(provider)">{{
        statusLabel(provider)
      }}</Badge></template
    >
    <div class="connection-body">
      <FieldRow :label="t('settings.baseUrl')">
        <ActionTemplateField
          without-text
          :can-use-variables="canUseVariables"
          :model-value="provider.baseUrl || ''"
          :placeholder="baseUrlPlaceholder(provider)"
          @update:model-value="emit('update', { baseUrl: $event })"
        />
      </FieldRow>

      <FieldRow
        v-if="provider.type === 'billing'"
        :label="t('settings.apiKey')"
        :hint="keyHint(provider)"
        vertical
      >
        <SecretKeyField
          :model-value="keyDrafts[provider.id] || ''"
          :has-key="hasKey(provider.id)"
          :save="() => saveKey(provider)"
          :remove="() => removeKey(provider.id)"
          @update:model-value="keyDrafts[provider.id] = $event"
        />
      </FieldRow>

      <div v-if="provider.type === 'billing'" class="models-block">
        <div class="models-header">
          <div class="models-title">
            <span>{{ t('settings.connectionModels') }}</span>
            <InfoTooltip :text="t('settings.billingModelsHint')" />
          </div>
          <Button
            size="sm"
            variant="neutral"
            icon="mdi:refresh"
            :disabled="isSyncingBillingModels || !hasKey(provider.id)"
            @click="syncBillingModels(provider)"
          >
            {{
              isSyncingBillingModels
                ? t('settings.refreshingModels')
                : t('settings.refreshModels')
            }}
          </Button>
        </div>
        <InlineNotice
          v-if="billingSyncError"
          kind="error"
          announcement="polite"
          class="mt-3"
          :message="billingSyncError"
        />
        <StateMessage
          v-if="!savedModelsFor(provider.id).length"
          density="compact"
          :message="t('settings.noBillingModels')"
        />
        <div v-else class="billing-model-list">
          <div
            v-for="model in savedModelsFor(provider.id)"
            :key="model.id"
            class="billing-model-row"
          >
            <div class="billing-model-main">
              <span class="billing-model-name">{{ modelLabel(model) }}</span>
              <span class="billing-model-id">{{ model.providerModelId }}</span>
            </div>
            <div class="billing-model-caps">
              <Badge v-if="model.contextWindowTokens" tone="neutral">
                {{ Math.round(model.contextWindowTokens / 1000) }}k
              </Badge>
              <Badge v-if="model.canUseImages" tone="neutral">
                {{ t('settings.vision') }}
              </Badge>
              <Badge v-if="model.canUseTools" tone="neutral">
                {{ t('settings.toolUse') }}
              </Badge>
              <Badge v-if="model.isThinkingEnabled" tone="neutral">
                {{ t('settings.thinkingMode') }}
              </Badge>
            </div>
          </div>
        </div>
      </div>

      <div v-else class="models-block">
        <div class="models-header">
          <div class="models-title">
            <span>{{ t('settings.connectionModels') }}</span>
            <InfoTooltip :text="t('settings.connectionModelsHint')" />
          </div>
          <Button
            size="sm"
            variant="neutral"
            icon="mdi:plus"
            @click="addModelToProvider(provider.id)"
          >
            {{ t('settings.addModel') }}
          </Button>
        </div>
        <StateMessage
          v-if="!modelsOf(provider.id).length"
          density="compact"
          :message="t('settings.noConnectionModels')"
        />
        <LlmModelEditor
          v-for="model in modelsOf(provider.id)"
          :key="model.id"
          :model="model"
          :providers="llm.providers"
          placeholder="qwen2.5:7b"
          :settings="settings"
          @remove="requestModelRemoval"
          @update="updateModel(model, $event)"
        />
      </div>

      <div class="connection-actions">
        <Button
          size="sm"
          variant="neutral"
          icon="mdi:connection"
          :disabled="
            connectionCheckStatusByProviderId[provider.id] === 'checking'
          "
          @click="checkConnection(provider)"
        >
          {{
            connectionCheckStatusByProviderId[provider.id] === 'checking'
              ? t('settings.checkingConnection')
              : t('settings.checkConnection')
          }}
        </Button>
        <InlineNotice
          v-if="connectionCheckStatusByProviderId[provider.id] === 'success'"
          kind="success"
          announcement="polite"
          :message="t('settings.connectionAvailable')"
        />
        <InlineNotice
          v-if="connectionCheckStatusByProviderId[provider.id] === 'error'"
          kind="error"
          announcement="polite"
          :message="connectionErrors[provider.id]"
        />
      </div>
    </div>

    <ConfirmModal
      :open="pendingModelId !== null"
      :title="t('settings.removeModel')"
      :message="t('settings.removeModelConfirm')"
      :confirm-text="t('common.delete')"
      @confirm="confirmModelRemoval"
      @cancel="pendingModelId = null"
    />
  </DisclosurePanel>
</template>
<script setup lang="ts">
import { ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useSettingsVariables } from '../../composables/use-settings-variables'
import { modelLabel, removeModel } from '../../lib/llm/llm-config'
import type { createLlmSettingsModel } from '../../lib/llm/llm-settings-model'
import { type SecretsStatus, httpOrigin } from '../../lib/net/secrets'
import { providerBaseUrl } from '../../lib/variables/command-variables'
import Badge from '../common/Badge.vue'
import Button from '../common/Button.vue'
import ConfirmModal from '../common/ConfirmModal.vue'
import DisclosurePanel from '../common/DisclosurePanel.vue'
import FieldRow from '../common/FieldRow.vue'
import InfoTooltip from '../common/InfoTooltip.vue'
import InlineNotice from '../common/InlineNotice.vue'
import StateMessage from '../common/StateMessage.vue'
import ActionTemplateField from './ActionTemplateField.vue'
import LlmModelEditor from './LlmModelEditor.vue'
import SecretKeyField from './SecretKeyField.vue'
import { type LlmConfig, type LlmProvider, llmSecretId } from '@tyco/shared'

const variables = useSettingsVariables()
const props = defineProps<{
  expanded: boolean
  provider: LlmProvider
  label: string
  canUseVariables: boolean
  llm: LlmConfig
  settings: ReturnType<typeof createLlmSettingsModel>
  secrets: SecretsStatus
}>()
const emit = defineEmits<{
  (event: 'toggle'): void
  (event: 'update', patch: Partial<Pick<LlmProvider, 'name' | 'baseUrl'>>): void
}>()
const { t } = useI18n()
const {
  keyDrafts,
  connectionCheckStatusByProviderId,
  connectionErrors,
  isSyncingBillingModels,
  billingSyncError,
  saveKey,
  removeKey,
  addModelToProvider,
  isDraftModel,
  modelsOf,
  updateModel,
  discardDraftModel,
  checkConnection,
  syncBillingModels,
} = props.settings
const pendingModelId = ref<string | null>(null)
/** A draft holds nothing saved, so it goes without a confirmation */
function requestModelRemoval(id: string) {
  if (isDraftModel(id)) discardDraftModel(id)
  else pendingModelId.value = id
}
function confirmModelRemoval() {
  if (pendingModelId.value) {
    removeModel(props.llm, pendingModelId.value)
    pendingModelId.value = null
  }
}
function providerIcon(provider: LlmProvider) {
  return provider.type === 'billing'
    ? 'mdi:cloud-outline'
    : 'mdi:server-network'
}
function baseUrlPlaceholder(provider: LlmProvider) {
  return provider.type === 'billing'
    ? 'http://localhost:3011/api/v1'
    : 'http://localhost:11434/v1'
}
function savedModelsFor(id: string) {
  return props.llm.models.filter((model) => model.providerId === id)
}
function providerSummary(provider: LlmProvider) {
  const count = t('settings.modelsCount', {
    count: savedModelsFor(provider.id).length,
  })
  return provider.baseUrl?.trim()
    ? `${provider.baseUrl.trim()} · ${count}`
    : count
}
function hasKey(providerId: string) {
  return Object.hasOwn(props.secrets, llmSecretId(providerId))
}
function statusLabel(provider: LlmProvider) {
  if (connectionCheckStatusByProviderId[provider.id] === 'success')
    return t('settings.connectionReady')
  if (provider.type === 'ollama') return t('settings.connectionUnchecked')
  return hasKey(provider.id)
    ? t('settings.connectionConfigured')
    : t('settings.connectionNotConfigured')
}
function statusTone(provider: LlmProvider) {
  return connectionCheckStatusByProviderId[provider.id] === 'success'
    ? 'success'
    : 'neutral'
}
function keyHint(provider: LlmProvider) {
  const origins = props.secrets[llmSecretId(provider.id)]?.origins
  const url = providerBaseUrl(provider, variables())
  const origin = url.ok ? httpOrigin(url.value) : null
  return origins && origin && !origins.includes(origin)
    ? t('settings.apiKeyBoundTo', { origin: origins.join(', ') })
    : undefined
}
</script>
<style scoped>
.models-block {
  padding: var(--space-lg);
  border-top: 1px solid var(--app-border-subtle);
}
.models-header,
.connection-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
}
.models-title {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  font-size: var(--text-body);
  font-weight: 600;
}
.billing-model-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
  margin-top: var(--space-md);
}
.billing-model-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  padding: var(--space-sm) var(--space-md);
  border: 1px solid var(--app-border-subtle);
  border-radius: var(--radius-md);
  background: var(--app-surface-raised);
}
.billing-model-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.billing-model-name {
  font-weight: 500;
  color: var(--color-text-primary);
}
.billing-model-id {
  font-size: var(--text-meta);
  color: var(--color-text-muted);
  font-family: var(--font-mono);
}
.billing-model-caps {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}
.connection-actions {
  justify-content: flex-start;
  padding: var(--space-md) var(--space-lg);
  border-top: 1px solid var(--app-border-subtle);
}
</style>
