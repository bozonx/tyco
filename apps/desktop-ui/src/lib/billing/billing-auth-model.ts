import { computed, ref } from 'vue'
import type { BillingAuthStatus, BillingProductBalance } from '@tyco/shared'

export interface BillingAuthClient {
  getStatus: () => Promise<BillingAuthStatus>
  signIn: () => Promise<BillingAuthStatus>
  cancelSignIn: () => Promise<void>
  signOut: () => Promise<BillingAuthStatus>
  refreshAccount: () => Promise<BillingAuthStatus>
}

export interface BillingAuthModelDependencies {
  client: BillingAuthClient
  onSignedIn?: (status: BillingAuthStatus) => void | Promise<void>
  onSignedOut?: (status: BillingAuthStatus) => void | Promise<void>
  formatSignInError?: (error: unknown) => string
  formatSignOutError?: (error: unknown) => string
}

const DEFAULT_STATUS: BillingAuthStatus = {
  state: 'signedOut',
  account: null,
  isConfigured: true,
}

/**
 * Formats available milli-credits (balance minus active holds and debt) for
 * display.
 */
export function formatBillingCredits(
  balanceMilli: number,
  heldMilli: number,
  debtMilli = 0
): string {
  const available = (balanceMilli - heldMilli - debtMilli) / 1000
  const rounded = Math.round(available * 100) / 100
  return rounded.toFixed(rounded % 1 === 0 ? 0 : 2)
}

export type BillingCreditsTone = 'ok' | 'warning' | 'error' | 'extra'

export interface BillingCreditsView {
  availableMilli: number
  hasDebt: boolean
  hasPlanQuota: boolean
  hasExtra: boolean
  isPlanExhausted: boolean
  percent: number
  tone: BillingCreditsTone
}

/**
 * Computes percentage progress bar state matching billing portal semantics:
 * plan quota takes priority; extra credits appear separately.
 */
export function computeBillingCreditsView(
  product: BillingProductBalance
): BillingCreditsView {
  const availableMilli = Math.max(0, product.balanceMilli - product.heldMilli)
  const hasDebt = product.debtMilli > 0
  const hasPlanQuota = product.planQuotaMilli > 0
  const hasExtra = product.extraRemainingMilli > 0
  const isPlanExhausted = hasPlanQuota && product.planRemainingMilli <= 0

  const numerator = hasPlanQuota
    ? product.planRemainingMilli
    : product.extraGrantedMilli > 0
      ? product.extraRemainingMilli
      : availableMilli
  const denominator = hasPlanQuota
    ? product.planQuotaMilli
    : product.extraGrantedMilli > 0
      ? product.extraGrantedMilli
      : availableMilli

  const percent =
    denominator <= 0
      ? 0
      : Math.min(100, Math.max(0, Math.round((numerator / denominator) * 100)))

  const tone: BillingCreditsTone = hasDebt
    ? 'error'
    : percent === 0
      ? hasExtra
        ? 'extra'
        : 'error'
      : percent <= 20
        ? 'warning'
        : 'ok'

  return {
    availableMilli,
    hasDebt,
    hasPlanQuota,
    hasExtra,
    isPlanExhausted,
    percent,
    tone,
  }
}

export function createBillingAuthModel(deps: BillingAuthModelDependencies) {
  const status = ref<BillingAuthStatus>({ ...DEFAULT_STATUS })
  const isBusy = ref(false)
  const error = ref<string | null>(null)

  const isSignedIn = computed(() => status.value.state === 'signedIn')
  const isSigningIn = computed(() => status.value.state === 'signingIn')
  const isVaultUnavailable = computed(
    () => status.value.state === 'vaultUnavailable'
  )

  function applyStatus(next: BillingAuthStatus): void {
    status.value = next
  }

  async function refreshStatus(): Promise<BillingAuthStatus> {
    const next = await deps.client.getStatus()
    status.value = next
    return next
  }

  async function signIn(): Promise<BillingAuthStatus | null> {
    error.value = null
    isBusy.value = true
    status.value = { ...status.value, state: 'signingIn' }
    try {
      const next = await deps.client.signIn()
      status.value = next
      if (next.state === 'signedIn') {
        await deps.onSignedIn?.(next)
      }
      return next
    } catch (caught) {
      status.value = await deps.client
        .getStatus()
        .catch(() => ({ ...status.value, state: 'signedOut' as const }))
      error.value = deps.formatSignInError
        ? deps.formatSignInError(caught)
        : caught instanceof Error
          ? caught.message
          : String(caught)
      return null
    } finally {
      isBusy.value = false
    }
  }

  async function cancelSignIn(): Promise<void> {
    await deps.client.cancelSignIn()
  }

  async function signOut(): Promise<BillingAuthStatus | null> {
    error.value = null
    isBusy.value = true
    try {
      const next = await deps.client.signOut()
      status.value = next
      await deps.onSignedOut?.(next)
      return next
    } catch (caught) {
      error.value = deps.formatSignOutError
        ? deps.formatSignOutError(caught)
        : caught instanceof Error
          ? caught.message
          : String(caught)
      return null
    } finally {
      isBusy.value = false
    }
  }

  async function refreshAccount(): Promise<BillingAuthStatus | null> {
    error.value = null
    isBusy.value = true
    try {
      const next = await deps.client.refreshAccount()
      status.value = next
      return next
    } catch (caught) {
      error.value = deps.formatSignInError
        ? deps.formatSignInError(caught)
        : caught instanceof Error
          ? caught.message
          : String(caught)
      return null
    } finally {
      isBusy.value = false
    }
  }

  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  let refreshGeneration = 0
  let refreshingBalance = false

  function scheduleBalanceRefresh(): void {
    const generation = ++refreshGeneration
    const deadline = Date.now() + 10 * 60_000
    clearTimeout(refreshTimer)

    const refresh = async (attempt: number) => {
      if (generation !== refreshGeneration) return
      if (isBusy.value || refreshingBalance) {
        if (Date.now() < deadline) {
          refreshTimer = setTimeout(() => void refresh(attempt), 1000)
        }
        return
      }
      const previous = status.value
      refreshingBalance = true
      try {
        const session = isSignedIn.value
          ? previous
          : await deps.client.getStatus()
        if (status.value !== previous || isBusy.value) return
        if (session.state !== 'signedIn') return
        const next = await deps.client.refreshAccount()
        if (status.value === previous && !isBusy.value) applyStatus(next)
      } catch {
        // Keep the last known balance during transient network failures.
      } finally {
        refreshingBalance = false
      }
      if (
        generation === refreshGeneration &&
        isSignedIn.value &&
        Date.now() < deadline &&
        (attempt < 2 ||
          status.value.account?.products.some(
            (product) => product.heldMilli > 0
          ))
      ) {
        refreshTimer = setTimeout(
          () => void refresh(attempt + 1),
          attempt < 2 ? 3000 : 15_000
        )
      }
    }

    refreshTimer = setTimeout(() => void refresh(0), 500)
  }

  return {
    status,
    isBusy,
    error,
    isSignedIn,
    isSigningIn,
    isVaultUnavailable,
    applyStatus,
    refreshStatus,
    signIn,
    cancelSignIn,
    signOut,
    refreshAccount,
    scheduleBalanceRefresh,
  }
}
