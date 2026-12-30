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
    </SettingsSection>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { formatBillingCredits } from '../../lib/billing/billing-auth-model'
import { useBillingAuthStore } from '../../stores/billing-auth'
import Button from '../common/Button.vue'
import FieldRow from '../common/FieldRow.vue'
import InlineNotice from '../common/InlineNotice.vue'
import SecretStorageNotice from './SecretStorageNotice.vue'
import SettingsSection from './SettingsSection.vue'

const { t } = useI18n()
const billingAuthStore = useBillingAuthStore()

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
</style>
