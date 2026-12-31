<template>
  <div class="settings-stack">
    <SettingsSection>
      <template #description>
        <I18nText keypath="settings.translationsPageHint">
          <template #tab>
            <InlineAction @click="navigate('languages')">{{
              t('settings.languagesTab')
            }}</InlineAction>
          </template>
        </I18nText>
      </template>

      <FieldRow :label="t('settings.translationProvider')">
        <FieldSelect
          class="w-full"
          :model-value="translation.provider"
          :options="providerOptions"
          @update:model-value="updateProvider"
        />
      </FieldRow>

      <InlineNotice
        v-if="isSelectedMachineProviderUnavailable"
        kind="warning"
        :message="t('settings.translationProviderUnavailableOnServer')"
      />

      <FieldRow
        v-if="translation.provider !== 'llm' && !hasBillingKey"
        :label="t('settings.billingAccount')"
        :hint="t('settings.translationBillingKeyMissing')"
      >
        <div class="flex items-center gap-2">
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
          <Button
            size="sm"
            variant="neutral"
            icon="mdi:account-circle-outline"
            @click="navigate('account')"
          >
            {{ t('settings.accountTab') }}
          </Button>
        </div>
      </FieldRow>

      <template v-if="usesTranslationRules">
        <SettingsTaskModel task="translation" />
        <FieldRow
          :label="t('settings.translationRules')"
          :info="t('settings.translationRulesInfo')"
          vertical
        >
          <FieldPromptTextArea
            v-model="userConfig.llm.tasks.translation.rule"
            :modal-title="t('settings.translationRules')"
          />
        </FieldRow>
      </template>

      <FieldRow
        :label="t('settings.translationCorrection')"
        :info="t('settings.translationCorrectionInfo')"
      >
        <div class="flex w-full flex-col items-start gap-2">
          <FieldSelect
            class="w-full"
            :model-value="translation.qualityGate"
            :options="qualityOptions"
            @update:model-value="updateQualityGate"
          />
          <Button
            v-if="
              translation.qualityGate === 'always' && !qualityGatePromptOpen
            "
            size="xs"
            variant="ghost"
            icon="mdi:plus"
            @click="qualityGatePromptOpen = true"
          >
            {{ t('settings.translationCorrectionPromptAdd') }}
          </Button>
        </div>
      </FieldRow>

      <SettingsTaskModel
        v-if="!usesTranslationRules && translation.qualityGate !== 'off'"
        task="translation"
      />

      <FieldRow
        v-if="translation.qualityGate === 'always' && qualityGatePromptOpen"
        :label="t('settings.translationCorrectionPrompt')"
        :info="t('settings.translationCorrectionPromptInfo')"
        vertical
      >
        <FieldPromptTextArea
          v-model="userConfig.llm.tasks.translation.qualityGateRule"
          :modal-title="t('settings.translationCorrectionPrompt')"
        />
      </FieldRow>

      <FieldRow
        v-if="userConfig.isInDevelopment"
        :label="t('settings.translationVoiceCommand')"
        :info="t('settings.translationVoiceCommandInfo')"
      >
        <FieldSwitch
          :model-value="translation.isVoiceCommandEnabled ?? true"
          @update:model-value="updateVoiceCommand"
        />
      </FieldRow>
    </SettingsSection>

    <SettingsSection
      id="translation-glossary"
      :title="t('settings.translationGlossary')"
      :info="t('settings.translationGlossaryInfo')"
      :description="glossaryHint"
    >
      <FieldTextArea
        :model-value="glossaryText"
        :placeholder="t('settings.translationGlossaryPlaceholder')"
        @update:model-value="updateGlossary"
        @blur="commitGlossary"
      />
    </SettingsSection>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useSettingsContext } from '../../composables/use-settings-context'
import { isSecretUsable } from '../../lib/net/secrets'
import { createTranslationSettingsModel } from '../../lib/translation/translation-settings-model'
import { useBillingAuthStore } from '../../stores/billing-auth'
import { useSecretsStore } from '../../stores/secrets'
import { useTranslationStore } from '../../stores/translation'
import Button from '../common/Button.vue'
import FieldPromptTextArea from '../common/FieldPromptTextArea.vue'
import FieldRow from '../common/FieldRow.vue'
import FieldSelect from '../common/FieldSelect.vue'
import FieldSwitch from '../common/FieldSwitch.vue'
import FieldTextArea from '../common/FieldTextArea.vue'
import I18nText from '../common/I18nText.vue'
import InlineAction from '../common/InlineAction.vue'
import InlineNotice from '../common/InlineNotice.vue'
import SettingsSection from './SettingsSection.vue'
import SettingsTaskModel from './SettingsTaskModel.vue'
import { llmSecretId } from '@tyco/shared'

const { t } = useI18n()
const { draft: userConfig, navigate } = useSettingsContext()
const billingAuthStore = useBillingAuthStore()
const secretsStore = useSecretsStore()
const translationStore = useTranslationStore()
const hasBillingKey = computed(
  () =>
    billingAuthStore.isSignedIn ||
    isSecretUsable(secretsStore.secrets, llmSecretId('billing'))
)
const isSelectedMachineProviderUnavailable = computed(
  () =>
    translation.value.provider !== 'llm' &&
    hasBillingKey.value &&
    translationStore.hasSyncedBillingModels &&
    !translationStore.billingModels.some(
      (model) => model.provider === translation.value.provider
    )
)
onMounted(() => {
  void billingAuthStore.refreshStatus().catch(() => undefined)
  if (hasBillingKey.value) {
    void translationStore.syncBillingModels()
  }
})
watch(hasBillingKey, (ready) => {
  if (ready) {
    void translationStore.syncBillingModels()
  }
})
const {
  translation,
  glossaryText,
  usesTranslationRules,
  updateProvider,
  updateQualityGate,
  updateGlossary,
  commitGlossary,
  updateVoiceCommand,
} = createTranslationSettingsModel({
  getConfig: () => userConfig.value.translation,
  setConfig: (config) => {
    userConfig.value.translation = config
  },
})
// An empty prompt starts collapsed each time the page opens.
const qualityGatePromptOpen = ref(
  Boolean(userConfig.value.llm.tasks.translation.qualityGateRule.trim())
)
const providerOptions = computed(() => [
  { id: 'deepl', name: t('settings.translationProviderDeepl') },
  { id: 'google', name: t('settings.translationProviderGoogle') },
  { id: 'llm', name: t('settings.translationProviderLlm') },
])
const qualityOptions = computed(() => [
  { id: 'off', name: t('settings.translationCorrectionOff') },
  { id: 'onProblems', name: t('settings.translationCorrectionOnProblems') },
  { id: 'always', name: t('settings.translationCorrectionAlways') },
])
// Without the AI correction pass, `term = use` rules are only checked,
// never applied, by DeepL and Google.
const glossaryHint = computed(() =>
  translation.value.provider !== 'llm' &&
  translation.value.qualityGate === 'off'
    ? t('settings.translationGlossaryMachineHint')
    : ''
)
</script>
