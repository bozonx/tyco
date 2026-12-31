<template>
  <DisclosurePanel
    class="connection-card"
    :expanded="expanded"
    :title="cardTitle"
    :description="providerSummary(provider)"
    :icon="providerIcon(provider)"
    @toggle="emit('toggle')"
  >
    <template v-if="provider.type !== 'billing'" #status
      ><Badge :tone="statusTone(provider)">{{
        statusLabel(provider)
      }}</Badge></template
    >
    <div class="connection-body">
      <FieldRow
        v-if="provider.type !== 'billing'"
        :label="t('settings.baseUrl')"
      >
        <ActionTemplateField
          without-text
          :can-use-variables="canUseVariables"
          :model-value="provider.baseUrl || ''"
          :placeholder="baseUrlPlaceholder(provider)"
          @update:model-value="emit('update', { baseUrl: $event })"
        />
      </FieldRow>

      <div
        v-if="provider.type === 'billing'"
        class="models-block models-block--flush"
      >
        <div class="models-header">
          <div class="models-title">
            <span>{{ t('settings.connectionModels') }}</span>
            <InfoTooltip :text="t('settings.billingModelsHint')" />
          </div>
        </div>
        <InlineNotice
          v-if="billingSyncError"
          kind="error"
          announcement="polite"
          class="mt-3"
          :message="billingSyncError"
        />
        <StateMessage
          v-if="!visibleBillingModelsFor(provider.id).length"
          density="compact"
          :message="t('settings.noBillingModels')"
        />
        <div v-else class="billing-model-list">
          <div
            v-for="model in visibleBillingModelsFor(provider.id)"
            :key="model.id"
            class="billing-model-row"
          >
            <div class="billing-model-main">
              <div class="billing-model-heading">
                <span class="billing-model-name">{{ modelLabel(model) }}</span>
                <Badge v-if="model.isDeprecated" tone="warning">
                  {{ t('settings.modelDeprecated') }}
                </Badge>
                <Badge v-if="model.contextWindowTokens" tone="neutral">
                  {{ Math.round(model.contextWindowTokens / 1000) }}k
                </Badge>
              </div>
              <span class="billing-model-id">{{ model.providerModelId }}</span>
            </div>
            <div class="billing-model-caps">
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

      <div v-if="provider.type !== 'billing'" class="connection-actions">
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
import { computed, ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import {
  modelLabel,
  referencedLlmModelIds,
  removeModel,
} from '../../lib/llm/llm-config'
import type { createLlmSettingsModel } from '../../lib/llm/llm-settings-model'
import type { SecretsStatus } from '../../lib/net/secrets'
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
import {
  type BillingAuthStatus,
  type LlmConfig,
  type LlmProvider,
  llmSecretId,
} from '@tyco/shared'

const props = defineProps<{
  expanded: boolean
  provider: LlmProvider
  label: string
  canUseVariables: boolean
  llm: LlmConfig
  settings: ReturnType<typeof createLlmSettingsModel>
  secrets: SecretsStatus
  billingAuth?: BillingAuthStatus
}>()
const emit = defineEmits<{
  (event: 'toggle'): void
  (
    event: 'update',
    patch: Partial<Pick<LlmProvider, 'name' | 'baseUrl' | 'isEnabled'>>
  ): void
}>()
const { t } = useI18n()
const {
  connectionCheckStatusByProviderId,
  connectionErrors,
  billingSyncError,
  addModelToProvider,
  isDraftModel,
  modelsOf,
  updateModel,
  discardDraftModel,
  checkConnection,
} = props.settings
const isBillingConnected = computed(
  () =>
    props.billingAuth?.state === 'signedIn' ||
    Object.hasOwn(props.secrets, llmSecretId('billing'))
)
const cardTitle = computed(() => {
  if (props.provider.type !== 'billing') return props.label
  const account = props.billingAuth?.account
  const displayName = account?.displayName?.trim()
  const email = account?.email?.trim()
  if (displayName && email && displayName !== email) {
    return `${displayName} · ${email}`
  }
  return displayName || email || props.label
})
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
const referencedModelIds = computed(() => referencedLlmModelIds(props.llm))
function visibleBillingModelsFor(id: string) {
  const models = savedModelsFor(id)
  const active = models.filter((model) => !model.isDeprecated)
  const usedDeprecated = models.filter(
    (model) => model.isDeprecated && referencedModelIds.value.has(model.id)
  )
  return [...active, ...usedDeprecated]
}
function providerSummary(provider: LlmProvider) {
  const count = t('settings.modelsCount', {
    count:
      provider.type === 'billing'
        ? visibleBillingModelsFor(provider.id).length
        : savedModelsFor(provider.id).length,
  })
  if (provider.type === 'billing') {
    return count
  }
  return provider.baseUrl?.trim()
    ? `${provider.baseUrl.trim()} · ${count}`
    : count
}
function statusLabel(provider: LlmProvider) {
  if (provider.isEnabled === false) return t('settings.providerDisabled')
  if (connectionCheckStatusByProviderId[provider.id] === 'success')
    return t('settings.connectionReady')
  if (provider.type === 'ollama') return t('settings.connectionUnchecked')
  return isBillingConnected.value
    ? t('settings.billingSignedIn')
    : t('settings.billingNotSignedIn')
}
function statusTone(provider: LlmProvider) {
  if (provider.isEnabled === false) return 'neutral'
  if (connectionCheckStatusByProviderId[provider.id] === 'success')
    return 'success'
  if (provider.type === 'billing' && isBillingConnected.value) return 'success'
  return 'neutral'
}
</script>
<style scoped>
.models-block {
  padding: var(--space-lg);
  border-top: 1px solid var(--app-border-subtle);
}
.models-block--flush {
  border-top: none;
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
  gap: 0.375rem;
  margin-top: var(--space-sm);
}
.billing-model-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
  padding: 0.45rem 0.7rem;
  border: 1px solid var(--app-border-subtle);
  border-radius: var(--radius-md);
  background: var(--app-surface-raised);
}
.billing-model-main {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  min-width: 0;
}
.billing-model-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-xs);
  min-width: 0;
}
.billing-model-name {
  font-size: var(--text-body);
  font-weight: 500;
  line-height: 1.25;
  color: var(--color-text-primary);
}
.billing-model-id {
  font-size: var(--text-micro);
  line-height: 1.25;
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}
.billing-model-caps {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--space-xs);
  flex-shrink: 0;
}
.connection-actions {
  justify-content: flex-start;
  padding: var(--space-md) var(--space-lg);
  border-top: 1px solid var(--app-border-subtle);
}
</style>
