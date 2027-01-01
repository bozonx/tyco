import { describe, expect, it, vi } from 'vitest'
import type { BillingAuthStatus } from '@tyco/shared'

import {
  computeBillingCreditsView,
  createBillingAuthModel,
  formatBillingCredits,
  type BillingAuthClient,
} from './billing-auth-model'

function makeClient(
  overrides: Partial<BillingAuthClient> = {}
): BillingAuthClient {
  return {
    getStatus: vi.fn<() => Promise<BillingAuthStatus>>(async () => ({
      state: 'signedOut',
      account: null,
      isConfigured: true,
    })),
    signIn: vi.fn<() => Promise<BillingAuthStatus>>(async () => ({
      state: 'signedIn',
      account: {
        accountId: 'acc-1',
        email: 'user@example.com',
        emailVerified: true,
        displayName: 'Alice',
        status: 'active',
        products: [
          {
            productId: 'p-1',
            productCode: 'tyco',
            productName: 'TyCo',
            balanceMilli: 10_000,
            heldMilli: 1_500,
            debtMilli: 0,
            planQuotaMilli: 10_000,
            planRemainingMilli: 8_500,
            extraRemainingMilli: 0,
            extraGrantedMilli: 0,
            activePlanName: 'Pro',
          },
        ],
      },
      isConfigured: true,
    })),
    cancelSignIn: vi.fn<() => Promise<void>>(async () => undefined),
    signOut: vi.fn<() => Promise<BillingAuthStatus>>(async () => ({
      state: 'signedOut',
      account: null,
      isConfigured: true,
    })),
    refreshAccount: vi.fn<() => Promise<BillingAuthStatus>>(async () => ({
      state: 'signedIn',
      account: null,
      isConfigured: true,
    })),
    ...overrides,
  }
}

describe('billing-auth-model', () => {
  it('refreshes the balance until a pending reserve has cleared', async () => {
    vi.useFakeTimers()
    try {
      const client = makeClient()
      const held = await client.signIn()
      const released = {
        ...held,
        account: {
          ...held.account!,
          products: held.account!.products.map((product) => ({
            ...product,
            heldMilli: 0,
          })),
        },
      }
      vi.mocked(client.refreshAccount)
        .mockResolvedValueOnce(held)
        .mockResolvedValueOnce(held)
        .mockResolvedValueOnce(released)
      const model = createBillingAuthModel({ client })
      model.applyStatus(held)
      model.scheduleBalanceRefresh()
      await vi.advanceTimersByTimeAsync(500)
      expect(model.status.value.account?.products[0]?.heldMilli).toBe(1500)
      await vi.advanceTimersByTimeAsync(6000)
      expect(model.status.value.account?.products[0]?.heldMilli).toBe(0)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(client.refreshAccount).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('formats available milli-credits cleanly', () => {
    expect(formatBillingCredits(5000, 0)).toBe('5')
    expect(formatBillingCredits(10_000, 1_500)).toBe('8.50')
    expect(formatBillingCredits(10_000, 1_500, 2_000)).toBe('6.50')
    expect(formatBillingCredits(0, 0, 500)).toBe('-0.50')
    expect(formatBillingCredits(0, 0)).toBe('0')
  })

  it('computes credits progress bar state for plan quota and extra credits', () => {
    const base = {
      productId: 'p-1',
      productCode: 'tyco',
      productName: 'TyCo',
      activePlanName: 'Pro',
    }
    expect(
      computeBillingCreditsView({
        ...base,
        balanceMilli: 7_500,
        heldMilli: 0,
        debtMilli: 0,
        planQuotaMilli: 10_000,
        planRemainingMilli: 7_500,
        extraRemainingMilli: 0,
        extraGrantedMilli: 0,
      })
    ).toMatchObject({
      hasPlanQuota: true,
      hasExtra: false,
      isPlanExhausted: false,
      percent: 75,
      tone: 'ok',
    })

    expect(
      computeBillingCreditsView({
        ...base,
        balanceMilli: 2_000,
        heldMilli: 0,
        debtMilli: 0,
        planQuotaMilli: 10_000,
        planRemainingMilli: 0,
        extraRemainingMilli: 2_000,
        extraGrantedMilli: 5_000,
      })
    ).toMatchObject({
      hasPlanQuota: true,
      hasExtra: true,
      isPlanExhausted: true,
      percent: 0,
      tone: 'extra',
    })
  })

  it('transitions through sign in and invokes callback', async () => {
    const onSignedIn = vi.fn()
    const client = makeClient()
    const model = createBillingAuthModel({ client, onSignedIn })

    expect(model.isSignedIn.value).toBe(false)
    const result = await model.signIn()

    expect(result?.state).toBe('signedIn')
    expect(model.isSignedIn.value).toBe(true)
    expect(model.status.value.account?.email).toBe('user@example.com')
    expect(model.isBusy.value).toBe(false)
    expect(onSignedIn).toHaveBeenCalledTimes(1)
  })

  it('recovers status and records error when sign in fails', async () => {
    const client = makeClient({
      signIn: vi.fn(async () => {
        throw new Error('browser cancelled')
      }),
    })
    const model = createBillingAuthModel({
      client,
      formatSignInError: (err) => `ERR:${String(err)}`,
    })

    const result = await model.signIn()
    expect(result).toBeNull()
    expect(model.isSignedIn.value).toBe(false)
    expect(model.status.value.state).toBe('signedOut')
    expect(model.error.value).toContain('ERR:')
    expect(model.isBusy.value).toBe(false)
  })

  it('signs out and clears account state', async () => {
    const onSignedOut = vi.fn()
    const signedInStatus: BillingAuthStatus = {
      state: 'signedIn',
      account: {
        accountId: 'acc-1',
        email: 'user@example.com',
        emailVerified: true,
        displayName: 'Alice',
        status: 'active',
        products: [],
      },
      isConfigured: true,
    }
    const client = makeClient({ getStatus: vi.fn(async () => signedInStatus) })
    const model = createBillingAuthModel({ client, onSignedOut })
    await model.refreshStatus()
    expect(model.isSignedIn.value).toBe(true)

    await model.signOut()
    expect(model.isSignedIn.value).toBe(false)
    expect(model.status.value.account).toBeNull()
    expect(onSignedOut).toHaveBeenCalledTimes(1)
  })
})
