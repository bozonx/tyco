<template>
  <div class="credits-bar" :title="tooltipText">
    <div class="credits-bar__header">
      <span class="credits-bar__label">{{ barLabel }}</span>
      <div class="credits-bar__badges">
        <span
          v-if="view.hasExtra && view.hasPlanQuota"
          class="credits-bar__badge credits-bar__badge--extra"
        >
          {{ t('settings.billingExtraCredits') }}
        </span>
        <span v-if="hasBar" class="credits-bar__percent">
          {{ view.percent }}%
        </span>
        <span v-else class="credits-bar__empty">
          {{ t('settings.billingNoCredits') }}
        </span>
      </div>
    </div>

    <div
      class="credits-bar__track"
      role="progressbar"
      :aria-valuenow="view.percent"
      aria-valuemin="0"
      aria-valuemax="100"
    >
      <div
        class="credits-bar__fill"
        :class="`credits-bar__fill--${view.tone}`"
        :style="{ width: `${view.percent}%` }"
      />
    </div>

    <p v-if="product.heldMilli > 0" class="credits-bar__status">
      {{
        t('settings.billingCreditsTooltipAvailable', {
          available: formatBillingCredits(
            product.balanceMilli,
            product.heldMilli,
            product.debtMilli
          ),
        })
      }}
      ·
      {{
        t('settings.billingCreditsReserved', {
          reserved: formatBillingCredits(product.heldMilli, 0, 0),
        })
      }}
    </p>
    <p
      v-if="view.isPlanExhausted && view.hasExtra"
      class="credits-bar__status credits-bar__status--extra"
    >
      {{ t('settings.billingExtraCreditsActive') }}
    </p>
    <p
      v-else-if="view.isPlanExhausted"
      class="credits-bar__status credits-bar__status--error"
    >
      {{ t('settings.billingPlanExhausted') }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import {
  computeBillingCreditsView,
  formatBillingCredits,
} from '../../lib/billing/billing-auth-model'
import type { BillingProductBalance } from '@tyco/shared'

const props = defineProps<{ product: BillingProductBalance }>()

const { t } = useI18n()

const view = computed(() => computeBillingCreditsView(props.product))

const hasBar = computed(
  () =>
    !view.value.hasDebt &&
    (view.value.hasPlanQuota ||
      props.product.extraGrantedMilli > 0 ||
      view.value.availableMilli > 0)
)

const barLabel = computed(() => {
  if (props.product.activePlanName?.trim()) {
    return props.product.activePlanName.trim()
  }
  if (view.value.hasPlanQuota) return t('settings.billingPlanQuota')
  if (view.value.hasExtra) return t('settings.billingExtraCredits')
  return t('settings.billingPlanQuota')
})

const tooltipText = computed(() => {
  const { product } = props
  if (view.value.hasPlanQuota && view.value.hasExtra) {
    return t('settings.billingCreditsTooltipWithExtra', {
      remaining: formatBillingCredits(product.planRemainingMilli, 0, 0),
      quota: formatBillingCredits(product.planQuotaMilli, 0, 0),
      extra: formatBillingCredits(product.extraRemainingMilli, 0, 0),
    })
  }
  if (view.value.hasPlanQuota) {
    return t('settings.billingCreditsTooltipPlan', {
      remaining: formatBillingCredits(product.planRemainingMilli, 0, 0),
      quota: formatBillingCredits(product.planQuotaMilli, 0, 0),
    })
  }
  return t('settings.billingCreditsTooltipAvailable', {
    available: formatBillingCredits(
      product.balanceMilli,
      product.heldMilli,
      product.debtMilli
    ),
  })
})
</script>

<style scoped>
.credits-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  padding-top: 2px;
}

.credits-bar__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.credits-bar__label {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.credits-bar__badges {
  display: flex;
  align-items: center;
  gap: 6px;
}

.credits-bar__badge {
  font-size: 11px;
  font-weight: 500;
  padding: 1px 6px;
  border-radius: 999px;
}

.credits-bar__badge--extra {
  color: var(--color-success);
  background: color-mix(in srgb, var(--color-success) 14%, transparent);
}

.credits-bar__percent {
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--color-text);
}

.credits-bar__empty {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.credits-bar__track {
  width: 100%;
  height: 6px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--color-border);
}

.credits-bar__fill {
  height: 100%;
  border-radius: 999px;
  transition: width 180ms ease;
}

.credits-bar__fill--ok {
  background: var(--color-accent);
}

.credits-bar__fill--warning {
  background: var(--color-warning);
}

.credits-bar__fill--error {
  background: var(--color-danger);
}

.credits-bar__fill--extra {
  background: var(--color-text-secondary);
  opacity: 0.4;
}

.credits-bar__status {
  margin: 0;
  font-size: 11.5px;
  font-weight: 500;
}

.credits-bar__status--extra {
  color: var(--color-success);
}

.credits-bar__status--error {
  color: var(--color-danger);
}
</style>
