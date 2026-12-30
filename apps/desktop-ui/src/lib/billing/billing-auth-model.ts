import { computed, ref } from 'vue'
import type { BillingAuthStatus } from '@tyco/shared'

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
  }
}
