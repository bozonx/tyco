import { describe, expect, it, vi } from 'vitest'
import type { BillingAuthStatus } from '@tyco/shared'

import {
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
  it('formats available milli-credits cleanly', () => {
    expect(formatBillingCredits(5000, 0)).toBe('5')
    expect(formatBillingCredits(10_000, 1_500)).toBe('8.50')
    expect(formatBillingCredits(10_000, 1_500, 2_000)).toBe('6.50')
    expect(formatBillingCredits(0, 0, 500)).toBe('-0.50')
    expect(formatBillingCredits(0, 0)).toBe('0')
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
