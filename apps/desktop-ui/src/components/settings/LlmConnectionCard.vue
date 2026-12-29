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
      <FieldRow
        v-if="provider.type === 'billing'"
        :label="t('settings.billingModelsEnabled')"
        :hint="t('settings.billingModelsEnabledHint')"
      >
        <FieldSwitch
          :model-value="provider.isEnabled !== false"
          @update:model-value="emit('update', { isEnabled: $event })"
        />
      </FieldRow>

      <FieldRow
        v-if="provider.type !== 'billing' || canUseVariables"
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

      <FieldRow
        v-if="provider.type === 'billing'"
        :label="t('settings.billingAccount')"
        :hint="billingAccountHint"
        vertical
      >
        <div class="billing-account-block">
          <div
            v-if="billingAuth?.state === 'signingIn'"
            class="billing-account-row"
          >
            <span class="billing-account-text">{{
              t('settings.billingSigningIn')
            }}</span>
            <Button size="sm" variant="neutral" @click="emit('cancelSignIn')">
              {{ t('common.cancel') }}
            </Button>
          </div>
          <div
            v-else-if="billingAuth?.state === 'signedIn'"
            class="billing-account-signed-in"
          >
            <div class="billing-account-row">
              <div class="billing-account-identity">
                <span class="billing-account-name">{{
                  billingAccountLabel
                }}</span>
                <span
                  v-if="billingBalanceLabel"
                  class="billing-account-balance"
                  >{{ billingBalanceLabel }}</span
                >
              </div>
              <div class="billing-account-actions">
                <Button
                  size="sm"
                  variant="ghost"
                  icon="mdi:account-circle-outline"
                  @click="emit('openAccount')"
                >
                  {{ t('settings.manageAccount') }}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="mdi:refresh"
                  :disabled="billingAuthBusy"
                  :aria-label="t('settings.billingRefreshAccount')"
                  @click="emit('refreshAccount')"
                />
                <Button
                  size="sm"
                  variant="neutral"
                  icon="mdi:logout"
                  :disabled="billingAuthBusy"
                  @click="emit('signOut')"
                >
                  {{ t('settings.billingSignOut') }}
                </Button>
              </div>
            </div>
            <InlineNotice
              v-if="billingAuth.account?.status === 'suspended'"
              kind="error"
              announcement="polite"
              :message="t('settings.billingAccountSuspended')"
            />
          </div>
          <div v-else class="billing-account-row">
            <span class="billing-account-text">{{
              billingAuth?.state === 'vaultUnavailable'
                ? t('settings.billingVaultUnavailable')
                : t('settings.billingNotSignedIn')
            }}</span>
            <div class="billing-account-actions">
              <Button
                size="sm"
                variant="primary"
                icon="mdi:login"
                :disabled="
                  billingAuthBusy ||
                  billingAuth?.state === 'vaultUnavailable' ||
                  billingAuth?.isConfigured === false
                "
                @click="emit('signIn')"
              >
                {{ t('settings.billingSignIn') }}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon="mdi:account-circle-outline"
                @click="emit('openAccount')"
              >
                {{ t('settings.manageAccount') }}
              </Button>
            </div>
          </div>
          <InlineNotice
            v-if="billingAuthError"
            kind="error"
            announcement="polite"
            :message="billingAuthError"
          />
        </div>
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
            :disabled="isSyncingBillingModels || !isBillingConnected"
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
import { computed, ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { formatBillingCredits } from '../../lib/billing/billing-auth-model'
import { modelLabel, removeModel } from '../../lib/llm/llm-config'
import type { createLlmSettingsModel } from '../../lib/llm/llm-settings-model'
import type { SecretsStatus } from '../../lib/net/secrets'
import Badge from '../common/Badge.vue'
import Button from '../common/Button.vue'
import ConfirmModal from '../common/ConfirmModal.vue'
import DisclosurePanel from '../common/DisclosurePanel.vue'
import FieldRow from '../common/FieldRow.vue'
import FieldSwitch from '../common/FieldSwitch.vue'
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
  billingAuthBusy?: boolean
  billingAuthError?: string | null
}>()
const emit = defineEmits<{
  (event: 'toggle'): void
  (
    event: 'update',
    patch: Partial<Pick<LlmProvider, 'name' | 'baseUrl' | 'isEnabled'>>
  ): void
  (event: 'signIn'): void
  (event: 'cancelSignIn'): void
  (event: 'signOut'): void
  (event: 'refreshAccount'): void
  (event: 'openAccount'): void
}>()
const { t } = useI18n()
const {
  connectionCheckStatusByProviderId,
  connectionErrors,
  isSyncingBillingModels,
  billingSyncError,
  addModelToProvider,
  isDraftModel,
  modelsOf,
  updateModel,
  discardDraftModel,
  checkConnection,
  syncBillingModels,
} = props.settings
const isBillingConnected = computed(
  () =>
    props.billingAuth?.state === 'signedIn' ||
    Object.hasOwn(props.secrets, llmSecretId('billing'))
)
const billingAccountLabel = computed(() => {
  const account = props.billingAuth?.account
  return (
    account?.displayName?.trim() ||
    account?.email?.trim() ||
    t('settings.billingSignedIn')
  )
})
const billingBalanceLabel = computed(() => {
  const product =
    props.billingAuth?.account?.products?.find(
      (item) => item.productCode === 'tyco'
    ) ?? props.billingAuth?.account?.products?.[0]
  if (!product) return undefined
  return t('settings.billingBalance', {
    balance: formatBillingCredits(product.balanceMilli, product.heldMilli),
  })
})
const billingAccountHint = computed(() => {
  const account = props.billingAuth?.account
  if (
    props.billingAuth?.state === 'signedIn' &&
    account?.displayName?.trim() &&
    account?.email?.trim()
  ) {
    return account.email.trim()
  }
  return undefined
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
function providerSummary(provider: LlmProvider) {
  const count = t('settings.modelsCount', {
    count: savedModelsFor(provider.id).length,
  })
  if (provider.type === 'billing' && !props.canUseVariables) {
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
.billing-account-block,
.billing-account-signed-in {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  width: 100%;
}
.billing-account-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  flex-wrap: wrap;
}
.billing-account-identity {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.billing-account-name {
  font-weight: 500;
  color: var(--color-text-primary);
}
.billing-account-balance,
.billing-account-text {
  font-size: var(--text-meta);
  color: var(--color-text-muted);
}
.billing-account-actions {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
}
</style>
