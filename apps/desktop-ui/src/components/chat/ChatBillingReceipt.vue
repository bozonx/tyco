<template>
  <p v-if="label" class="text-xs opacity-70" role="status">
    {{ label }}
  </p>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useLlmStore } from '../../stores/llm'

const props = defineProps<{ ids: string[] }>()
const { t, locale } = useI18n()
const state = ref<'pending' | 'charged' | 'released' | 'unavailable'>('pending')
const milli = ref(0n)
const label = computed(() => {
  if (state.value === 'pending') return t('chat.billingPending')
  if (state.value === 'released') return t('chat.billingReleased')
  if (state.value === 'unavailable') return t('chat.billingUnavailable')
  return t('chat.billingCharged', {
    amount: new Intl.NumberFormat(locale.value, {
      maximumFractionDigits: 3,
    }).format(Number(milli.value) / 1000),
  })
})

watch(
  () => props.ids,
  (ids, _previous, onCleanup) => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    onCleanup(() => {
      controller.abort()
      clearTimeout(timer)
    })
    const billing = useLlmStore()
    const deadline = Date.now() + 15 * 60_000
    let consecutiveFailures = 0
    state.value = 'pending'

    const read = async () => {
      try {
        const receipts = await Promise.all(
          [...new Set(ids)].map((id) =>
            billing.fetchBillingReceipt(
              id,
              AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])
            )
          )
        )
        if (controller.signal.aborted) return
        consecutiveFailures = 0
        if (receipts.every((receipt) => receipt.state !== 'pending')) {
          const charged = receipts.filter(
            (receipt) => receipt.state === 'charged'
          )
          milli.value = charged.reduce(
            (sum, receipt) => sum + BigInt(receipt.chargedMilli),
            0n
          )
          state.value = charged.length ? 'charged' : 'released'
          return
        }
      } catch {
        if (controller.signal.aborted) return
        if (++consecutiveFailures >= 4) {
          state.value = 'unavailable'
          return
        }
      }
      if (Date.now() < deadline) timer = setTimeout(() => void read(), 3000)
    }
    void read()
  },
  { immediate: true }
)
</script>
