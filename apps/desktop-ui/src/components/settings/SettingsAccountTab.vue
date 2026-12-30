<template>
  <div class="settings-stack">
    <SettingsSection
      :title="t('settings.billingAccount')"
      :description="t('settings.accountSectionHint')"
    >
      <SecretStorageNotice />

      <FieldRow
        :label="t('settings.accountStatus')"
        :hint="billingAccountHint"
        vertical
      >
        <div class="account-block">
          <div
            v-if="billingAuthStore.status.state === 'signingIn'"
            class="account-row"
          >
            <span class="account-text">{{
              t('settings.billingSigningIn')
            }}</span>
            <Button
              size="sm"
              variant="neutral"
              @click="void billingAuthStore.cancelSignIn()"
            >
              {{ t('common.cancel') }}
            </Button>
          </div>

          <div
            v-else-if="billingAuthStore.status.state === 'signedIn'"
            class="account-signed-in"
          >
            <div class="account-row">
              <div class="account-identity">
                <span class="account-name">{{ billingAccountLabel }}</span>
                <span v-if="billingBalanceLabel" class="account-balance">{{
                  billingBalanceLabel
                }}</span>
              </div>
              <div class="account-actions">
                <Button
                  size="sm"
                  variant="ghost"
                  icon="mdi:refresh"
                  :disabled="billingAuthStore.isBusy"
                  :aria-label="t('settings.billingRefreshAccount')"
                  @click="void billingAuthStore.refreshAccount()"
                />
                <Button
                  size="sm"
                  variant="neutral"
                  icon="mdi:logout"
                  :disabled="billingAuthStore.isBusy"
                  @click="void billingAuthStore.signOut()"
                >
                  {{ t('settings.billingSignOut') }}
                </Button>
              </div>
            </div>
            <InlineNotice
              v-if="billingAuthStore.status.account?.status === 'suspended'"
              kind="error"
              announcement="polite"
              :message="t('settings.billingAccountSuspended')"
            />
            <InlineNotice
              v-if="billingAuthStore.status.account?.emailVerified === false"
              kind="warning"
              announcement="polite"
              :message="t('settings.billingEmailNotVerified')"
            />
          </div>

          <div v-else class="account-row">
            <span class="account-text">{{
              billingAuthStore.status.state === 'vaultUnavailable'
                ? t('settings.billingVaultUnavailable')
                : t('settings.billingNotSignedIn')
            }}</span>
            <Button
              size="sm"
              variant="primary"
              icon="mdi:login"
              :disabled="
                billingAuthStore.isBusy ||
                billingAuthStore.status.state === 'vaultUnavailable' ||
                billingAuthStore.status.isConfigured === false
              "
              @click="void billingAuthStore.signIn()"
            >
              {{ t('settings.billingSignIn') }}
            </Button>
          </div>

          <InlineNotice
            v-if="billingAuthStore.error"
            kind="error"
            announcement="polite"
            :message="billingAuthStore.error"
          />
        </div>
      </FieldRow>

      <div v-if="billingProvider" class="account-connection-actions">
        <Button
          size="sm"
          variant="neutral"
          icon="mdi:connection"
          :disabled="connectionStatus === 'checking'"
          @click="void checkBillingConnection()"
        >
          {{
            connectionStatus === 'checking'
              ? t('settings.checkingConnection')
              : t('settings.checkConnection')
          }}
        </Button>
        <InlineNotice
          v-if="connectionStatus === 'success'"
          kind="success"
          announcement="polite"
          :message="t('settings.connectionAvailable')"
        />
        <InlineNotice
          v-if="connectionStatus === 'error' && connectionError"
          kind="error"
          announcement="polite"
          :message="connectionError"
        />
      </div>
    </SettingsSection>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useSettingsContext } from '../../composables/use-settings-context'
import { formatBillingCredits } from '../../lib/billing/billing-auth-model'
import { describeError } from '../../lib/errors/describe-error'
import { createLlmConnectionChecker } from '../../lib/llm/llm-connection'
import { createTauriTransport, tauriNetIpc } from '../../lib/net/tauri-net'
import {
  deviceVariableValues,
  withProviderVariables,
} from '../../lib/variables/command-variables'
import { useBillingAuthStore } from '../../stores/billing-auth'
import { useDesktopStore } from '../../stores/desktop'
import { useSecretsStore } from '../../stores/secrets'
import Button from '../common/Button.vue'
import FieldRow from '../common/FieldRow.vue'
import InlineNotice from '../common/InlineNotice.vue'
import SecretStorageNotice from './SecretStorageNotice.vue'
import SettingsSection from './SettingsSection.vue'
import { llmSecretId } from '@tyco/shared'

const { t } = useI18n()
const { draft: userConfig } = useSettingsContext()
const billingAuthStore = useBillingAuthStore()
const desktopStore = useDesktopStore()
const secretsStore = useSecretsStore()

const billingProvider = computed(() =>
  userConfig.value.llm.providers.find((provider) => provider.type === 'billing')
)

const connectionStatus = ref<'idle' | 'checking' | 'success' | 'error'>('idle')
const connectionError = ref<string | null>(null)

const tauriFetch = createTauriTransport(tauriNetIpc).fetch
const checkLlmConnection = createLlmConnectionChecker({
  fetch: tauriFetch,
  hasKey: (providerId) =>
    providerId === 'billing'
      ? billingAuthStore.isSignedIn
      : Object.hasOwn(secretsStore.secrets, llmSecretId(providerId)),
  getModelId: (providerId) =>
    userConfig.value.llm.models.find((model) => model.providerId === providerId)
      ?.providerModelId,
})

async function checkBillingConnection() {
  const provider = billingProvider.value
  if (!provider) return
  const resolved = withProviderVariables(
    userConfig.value.llm,
    deviceVariableValues(userConfig.value, desktopStore.userData)
  ).providers.find((item) => item.id === provider.id)
  if (!resolved) return
  connectionStatus.value = 'checking'
  connectionError.value = null
  try {
    await checkLlmConnection({ ...resolved })
    connectionStatus.value = 'success'
  } catch (error) {
    connectionStatus.value = 'error'
    connectionError.value = `${t('settings.connectionFailed')}\n${describeError(error, t)}`
  }
}

onMounted(() => {
  void billingAuthStore.refreshStatus()
})

const billingAccountLabel = computed(() => {
  const account = billingAuthStore.status.account
  if (!account) return t('settings.billingSignedIn')
  return (
    account.displayName?.trim() ||
    account.email?.trim() ||
    t('settings.billingSignedIn')
  )
})

const billingBalanceLabel = computed(() => {
  const product =
    billingAuthStore.status.account?.products?.find(
      (item) => item.productCode === 'tyco'
    ) ?? billingAuthStore.status.account?.products?.[0]
  if (!product) return null
  return t('settings.billingBalance', {
    balance: formatBillingCredits(
      product.balanceMilli,
      product.heldMilli,
      product.debtMilli
    ),
  })
})

const billingAccountHint = computed(() => {
  const account = billingAuthStore.status.account
  if (
    billingAuthStore.status.state === 'signedIn' &&
    account?.displayName?.trim() &&
    account?.email?.trim()
  ) {
    return account.email.trim()
  }
  return undefined
})
</script>

<style scoped>
.account-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}

.account-signed-in {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.account-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.account-identity {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.account-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--color-text);
  overflow-wrap: anywhere;
}

.account-balance,
.account-text {
  font-size: 12px;
  color: var(--color-text-muted);
}

.account-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.account-connection-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-md);
  padding: var(--space-md) var(--space-lg);
  border-top: 1px solid var(--app-border-subtle);
}
</style>
