import { defineStore } from 'pinia'

import { createBillingAuthModel } from '../lib/billing/billing-auth-model'
import { invokeDesktop } from '../lib/desktop/invoke'
import { describeError } from '../lib/errors/describe-error'
import { translate } from '../lib/i18n'
import { useSecretsStore } from './secrets'

export const useBillingAuthStore = defineStore('billing-auth', () => {
  const secretsStore = useSecretsStore()

  const model = createBillingAuthModel({
    client: {
      getStatus: () => invokeDesktop('get_billing_auth_status'),
      signIn: () => invokeDesktop('sign_in_billing'),
      cancelSignIn: () => invokeDesktop('cancel_billing_sign_in'),
      signOut: () => invokeDesktop('sign_out_billing'),
      refreshAccount: () => invokeDesktop('refresh_billing_account'),
    },
    onSignedIn: async () => {
      await secretsStore.refreshSecrets()
    },
    onSignedOut: async () => {
      await secretsStore.refreshSecrets()
    },
    formatSignInError: (error) =>
      `${translate('settings.billingSignInFailed')}\n${describeError(error, translate)}`,
    formatSignOutError: (error) =>
      `${translate('settings.billingSignOutFailed')}\n${describeError(error, translate)}`,
  })

  return model
})
