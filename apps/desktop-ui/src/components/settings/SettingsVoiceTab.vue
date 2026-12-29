<template>
  <div class="settings-stack">
    <SettingsSection
      :title="t('settings.sttTab')"
      :info="t('settings.sttTabInfo')"
    >
      <FieldRow :label="t('settings.sttProvider')" :hint="sttProviderHint">
        <FieldSelect
          :model-value="userConfig.stt.provider"
          :options="sttProviderOptions"
          @update:model-value="setSttProvider"
        />
      </FieldRow>
      <FieldRow
        v-if="userConfig.stt.provider === 'sherpaOnnx'"
        :label="t('settings.sttServerUrl')"
        :error="sttServerUrlError"
        device-scoped
      >
        <FieldInput
          :model-value="userConfig.stt.providers.sherpaOnnx.baseUrl"
          placeholder="ws://localhost:6006"
          @update:model-value="setSttServerUrl"
        />
      </FieldRow>
      <template v-else>
        <FieldRow
          v-if="!hasBillingKey"
          :label="t('settings.billingAccount')"
          :hint="t('settings.sttBillingKeyMissing')"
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
              @click="void handleBillingSignIn()"
            >
              {{ t('settings.billingSignIn') }}
            </Button>
            <Button
              size="sm"
              variant="neutral"
              icon="mdi:account-circle-outline"
              @click="openAccountSettings"
            >
              {{ t('settings.accountTab') }}
            </Button>
          </div>
        </FieldRow>
        <FieldRow
          :label="t('settings.model')"
          :hint="billingModelsHint"
          :error="billingSyncError ?? undefined"
        >
          <div class="billing-model-picker">
            <FieldSelect
              class="billing-model-select"
              :model-value="userConfig.stt.providers.billing.modelId"
              :options="billingModelOptions"
              :disabled="!billingModelOptions.length"
              @update:model-value="setBillingModelId"
            />
            <Button
              size="sm"
              variant="ghost"
              icon="mdi:refresh"
              :disabled="!hasBillingKey || isSyncingBillingModels"
              :loading="isSyncingBillingModels"
              @click="void syncBillingSttModels()"
            >
              {{
                isSyncingBillingModels
                  ? t('settings.refreshingModels')
                  : t('settings.refreshModels')
              }}
            </Button>
          </div>
        </FieldRow>
        <FieldRow v-if="isDeepgramSelected" :label="t('settings.sttLanguage')">
          <FieldSelect
            :model-value="
              userConfig.stt.providers.billing.language === 'multi'
                ? DICTATION_LANGUAGE_AUTO
                : userConfig.stt.providers.billing.language ||
                  DICTATION_LANGUAGE_AUTO
            "
            :options="sttLanguageOptions"
            @update:model-value="setSttLanguage"
          />
        </FieldRow>
      </template>
    </SettingsSection>

    <SettingsSection
      :title="t('settings.sttDictationSection')"
      :info="t('settings.sttDictationSectionInfo')"
    >
      <FieldRow
        :label="t('settings.microphoneLabel')"
        :info="t('settings.microphoneHint')"
        :warning="microphoneWarning"
        :error="micTestError"
        device-scoped
      >
        <div class="mic-picker">
          <div class="mic-picker-row">
            <FieldSelect
              class="mic-select"
              :model-value="selectedMicrophoneId"
              :options="microphoneOptions"
              @update:model-value="setMicrophoneId"
            />
            <Button
              size="sm"
              :variant="isTestingMic ? 'primary' : 'ghost'"
              :icon="isTestingMic ? 'mdi:stop' : 'mdi:microphone'"
              @click="void toggleMicTest()"
            >
              {{
                isTestingMic
                  ? t('settings.stopMicTest')
                  : t('settings.testMicrophone')
              }}
            </Button>
          </div>
          <div
            v-if="isTestingMic"
            class="mic-meter"
            role="meter"
            :aria-label="t('settings.microphoneLevel')"
            :aria-valuemin="0"
            :aria-valuemax="100"
            :aria-valuenow="micMeterPercent"
          >
            <div class="mic-meter-track">
              <div
                class="mic-meter-fill"
                :style="{ width: `${micMeterPercent}%` }"
              />
            </div>
            <span class="mic-meter-hint">{{
              t('settings.microphoneTestHint')
            }}</span>
          </div>
        </div>
      </FieldRow>
      <FieldRow :label="t('settings.voiceTextCorrection')">
        <FieldSelect
          :model-value="userConfig.stt.correctionMode"
          :options="voiceCorrectionOptions"
          @update:model-value="setVoiceCorrectionMode"
        />
      </FieldRow>
      <SettingsTaskModel
        v-if="userConfig.stt.correctionMode !== 'off'"
        task="correction"
      />
      <FieldRow
        v-if="userConfig.stt.correctionMode !== 'off'"
        :label="t('settings.sttLlmRules')"
        :info="t('settings.sttLlmRulesInfo')"
        vertical
      >
        <FieldPromptTextArea
          v-model="userConfig.llm.tasks.voiceCorrection.rule"
          :modal-title="t('settings.sttLlmRules')"
        />
      </FieldRow>
      <FieldRow
        :label="t('settings.showStylingBar')"
        :info="t('settings.showStylingBarHint')"
      >
        <FieldSwitch v-model="userConfig.stt.isStylingBarEnabled" />
      </FieldRow>
      <FieldRow
        v-if="userConfig.stt.isStylingBarEnabled"
        class="styling-bar-nested"
        nested
        :separator="false"
        :label="t('settings.stylingBarDirectInsert')"
        :info="t('settings.stylingBarDirectInsertHint')"
      >
        <FieldSwitch v-model="userConfig.stt.isStylingBarDirectInsertEnabled" />
      </FieldRow>
    </SettingsSection>
  </div>
</template>
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useSettingsContext } from '../../composables/use-settings-context'
import { useSettingsVariables } from '../../composables/use-settings-variables'
import { useSoundCaptureActivity } from '../../composables/use-sound-capture-activity'
import { useVoiceRecordingMeter } from '../../composables/use-voice-recording-meter'
import { describeError } from '../../lib/errors/describe-error'
import {
  COMMON_LANGUAGE_OPTIONS,
  buildLanguageOptions,
} from '../../lib/locale/language'
import { createTauriTransport, tauriNetIpc } from '../../lib/net/tauri-net'
import {
  fetchBillingSttModels,
  mergeBillingSttModels,
} from '../../lib/stt/billing-stt-models'
import {
  asDictationError,
  describeDictationError,
} from '../../lib/stt/dictation-error'
import { DICTATION_LANGUAGE_AUTO } from '../../lib/stt/dictation-language'
import {
  buildMicrophoneOptions,
  createMicrophoneTester,
  listInputDevices,
} from '../../lib/stt/input-devices'
import {
  isDeepgramMultilingualModel,
  isKeyRequiredForSttProvider,
  isSttServerUrlValid,
} from '../../lib/stt/stt-client'
import {
  activeSttModel,
  isDeepgramStt,
  isGeminiLiveStt,
} from '../../lib/stt/stt-config'
import type { ControlOption } from '../../lib/ui/control-option'
import { providerBaseUrl } from '../../lib/variables/command-variables'
import { SOUND_CAPTURE_IDLE_MS } from '../../lib/voice/sound-capture-activity'
import { useBillingAuthStore } from '../../stores/billing-auth'
import { useIpcStore } from '../../stores/ipc'
import { useSecretsStore } from '../../stores/secrets'
import Button from '../common/Button.vue'
import FieldInput from '../common/FieldInput.vue'
import FieldPromptTextArea from '../common/FieldPromptTextArea.vue'
import FieldRow from '../common/FieldRow.vue'
import FieldSelect from '../common/FieldSelect.vue'
import FieldSwitch from '../common/FieldSwitch.vue'
import SettingsSection from './SettingsSection.vue'
import SettingsTaskModel from './SettingsTaskModel.vue'
import {
  type AudioInputDevice,
  STT_PROVIDERS,
  type SttProvider,
  VOICE_CORRECTION_MODES,
  type VoiceCorrectionMode,
  llmSecretId,
} from '@tyco/shared'

const { draft: userConfig } = useSettingsContext()
const { t } = useI18n()
const billingAuthStore = useBillingAuthStore()
const secretsStore = useSecretsStore()
const ipcStore = useIpcStore()
const settingsVariables = useSettingsVariables()
const tauriFetch = createTauriTransport(tauriNetIpc).fetch
const isSyncingBillingModels = ref(false)
const billingSyncError = ref<string | null>(null)
let syncGeneration = 0
const currentSttModel = computed(() => activeSttModel(userConfig.value.stt))

const inputDevices = ref<AudioInputDevice[]>([])
const hasLoadedDevices = ref(false)
const isTestingMic = ref(false)
const micTestError = ref<string>()
let micTestRun = 0
/**
 * Another capture records: a test would take the microphone over from a
 * dictation, or be refused by a dialog. The test's own levels count for a
 * moment after it stops.
 */
const isSoundCaptureActive = useSoundCaptureActivity()
let micTestStoppedAtMs = 0
const isSoundBusyElsewhere = () =>
  isSoundCaptureActive.value &&
  Date.now() - micTestStoppedAtMs > SOUND_CAPTURE_IDLE_MS
const { audioLevel, audioPeak } = useVoiceRecordingMeter(
  () => isTestingMic.value
)

const micMeterPercent = computed(() => {
  const signal = Math.max(audioLevel.value * 2.2, audioPeak.value * 0.9)
  return Math.min(100, Math.max(0, Math.round(signal * 100)))
})

const selectedMicrophoneId = computed(
  () => userConfig.value.stt.microphoneId?.trim() ?? ''
)

const microphoneOptions = computed(() =>
  buildMicrophoneOptions({
    devices: inputDevices.value,
    selectedId: selectedMicrophoneId.value,
    selectedLabel: userConfig.value.stt.microphoneLabel,
    systemDefaultLabel: t('settings.microphoneSystemDefault'),
    defaultTagLabel: t('settings.microphoneDefaultTag'),
    unavailableTagLabel: t('settings.microphoneUnavailableTag'),
  })
)

const microphoneWarning = computed(() => {
  if (!hasLoadedDevices.value || !selectedMicrophoneId.value) return undefined
  if (
    inputDevices.value.some(
      (device) => device.id === selectedMicrophoneId.value
    )
  ) {
    return undefined
  }
  return t('settings.microphoneUnavailableHint')
})

const micTester = createMicrophoneTester({
  ipc: tauriNetIpc,
  onStopped: () => {
    micTestStoppedAtMs = Date.now()
    isTestingMic.value = false
  },
  onError: (message) => {
    micTestError.value = describeDictationError(
      asDictationError('microphoneLost', new Error(message)),
      t
    )
    isTestingMic.value = false
  },
})

async function refreshInputDevices() {
  try {
    inputDevices.value = await listInputDevices(tauriNetIpc)
    hasLoadedDevices.value = true
  } catch {
    // Keep existing list if enumeration fails in a test/browser shell.
  }
}

async function startMicTest(deviceId = selectedMicrophoneId.value) {
  const run = ++micTestRun
  micTestError.value = undefined
  if (!isTestingMic.value && isSoundBusyElsewhere()) {
    micTestError.value = t('settings.microphoneTestBusy')
    return
  }
  // a microphone plugged in since the list was read shows up
  void refreshInputDevices()
  try {
    isTestingMic.value = true
    await micTester.start(deviceId || undefined)
  } catch (error) {
    if (run !== micTestRun) return
    isTestingMic.value = false
    micTestError.value = describeDictationError(
      asDictationError('microphone', error),
      t
    )
  }
}

async function stopMicTest() {
  micTestRun += 1
  micTestStoppedAtMs = Date.now()
  isTestingMic.value = false
  await micTester.stop()
}

async function toggleMicTest() {
  if (isTestingMic.value) await stopMicTest()
  else await startMicTest()
}

function setMicrophoneId(value: string | number | undefined) {
  const next = String(value ?? '').trim()
  const label = inputDevices.value.find((device) => device.id === next)?.label
  if (next) {
    userConfig.value.stt.microphoneId = next
  } else {
    delete userConfig.value.stt.microphoneId
  }
  // a disconnected choice that is kept keeps the name it was chosen with
  if (label) userConfig.value.stt.microphoneLabel = label
  else if (!next) delete userConfig.value.stt.microphoneLabel
  if (isTestingMic.value) {
    void startMicTest(next)
  }
}

/** Back from the system sound settings: the microphones may have changed */
const refreshOnFocus = () => void refreshInputDevices()

onMounted(() => {
  void refreshInputDevices()
  window.addEventListener('focus', refreshOnFocus)
  void Promise.all([
    billingAuthStore.refreshStatus().catch(() => undefined),
    Promise.resolve(secretsStore.refreshSecrets()),
  ])
    .then(() => {
      if (userConfig.value.stt.provider === 'billing' && hasBillingKey.value) {
        void syncBillingSttModels()
      }
    })
    .catch(() => undefined)
})

onUnmounted(() => {
  syncGeneration += 1
  window.removeEventListener('focus', refreshOnFocus)
  void micTester.stop()
})

const sttNeedsKey = computed(() =>
  isKeyRequiredForSttProvider(currentSttModel.value.provider)
)

const hasBillingKey = computed(
  () =>
    billingAuthStore.isSignedIn ||
    Object.hasOwn(secretsStore.secrets, llmSecretId('billing'))
)

const isDeepgramSelected = computed(() => isDeepgramStt(userConfig.value.stt))

const billingModelOptions = computed(() =>
  (userConfig.value.stt.providers.billing.models ?? []).map((model) => ({
    id: model.id,
    name: model.name || model.id,
  }))
)

const billingModelsHint = computed(() => {
  if (
    hasBillingKey.value &&
    !isSyncingBillingModels.value &&
    !billingSyncError.value &&
    billingModelOptions.value.length === 0
  ) {
    return t('settings.sttBillingNoModels')
  }
  return undefined
})

const sttProviderOptions = computed(() => [
  { id: 'billing', name: t('settings.sttProviderBilling') },
  { id: 'sherpaOnnx', name: t('settings.sttProviderSherpaOnnx') },
])

const sttProviderHint = computed(() => {
  if (userConfig.value.stt.provider === 'sherpaOnnx') {
    return t('settings.sttServerUrlHint')
  }
  const model = currentSttModel.value
  if (isGeminiLiveStt(userConfig.value.stt)) {
    return t('settings.sttGeminiLiveHint')
  }
  if (isDeepgramStt(userConfig.value.stt)) {
    return isDeepgramMultilingualModel(model.modelId)
      ? t('settings.sttLanguageHint')
      : t('settings.sttLanguageExplicitHint')
  }
  return t('settings.sttBillingHint')
})

const setSttProvider = (value: string | number | undefined) => {
  if (STT_PROVIDERS.includes(value as SttProvider))
    userConfig.value.stt.provider = value as SttProvider
}

function openAccountSettings() {
  void ipcStore.callOrNotify('activate_mode', {
    mode: 'config',
    settingsTab: 'account',
  })
}

async function handleBillingSignIn() {
  const result = await billingAuthStore.signIn()
  if (result?.state === 'signedIn') {
    await syncBillingSttModels()
  }
}

async function syncBillingSttModels() {
  const billingProvider = userConfig.value.llm.providers.find(
    (item) => item.id === 'billing'
  )
  if (!billingProvider) {
    billingSyncError.value = `${t('settings.billingSyncFailed')}\n${t('settings.invalidBaseUrl')}`
    return
  }
  const resolved = providerBaseUrl(billingProvider, settingsVariables())
  if (!resolved.ok) {
    billingSyncError.value = `${t('settings.billingSyncFailed')}\n${t('toast.variablesNotSet')}: ${resolved.missing.join(', ')}`
    return
  }
  if (!resolved.value) {
    billingSyncError.value = `${t('settings.billingSyncFailed')}\n${t('settings.invalidBaseUrl')}`
    return
  }
  const generation = ++syncGeneration
  isSyncingBillingModels.value = true
  billingSyncError.value = null
  try {
    const synced = await fetchBillingSttModels({
      fetch: tauriFetch,
      baseUrl: resolved.value,
      hasKey: hasBillingKey.value,
    })
    if (generation !== syncGeneration) return
    userConfig.value.stt = mergeBillingSttModels(userConfig.value.stt, synced)
  } catch (error) {
    if (generation !== syncGeneration) return
    billingSyncError.value = `${t('settings.billingSyncFailed')}\n${describeError(error, t)}`
  } finally {
    if (generation === syncGeneration) isSyncingBillingModels.value = false
  }
}

const voiceCorrectionOptions = computed<ControlOption<VoiceCorrectionMode>[]>(
  () => [
    { id: 'live', name: t('settings.quickCorrectionLive') },
    { id: 'onSubmit', name: t('settings.quickCorrectionOnSubmit') },
    { id: 'off', name: t('settings.quickCorrectionOff') },
  ]
)

const setVoiceCorrectionMode = (value: string | number | undefined) => {
  if (
    typeof value === 'string' &&
    (VOICE_CORRECTION_MODES as readonly string[]).includes(value)
  ) {
    userConfig.value.stt.correctionMode = value as VoiceCorrectionMode
  }
}

/** Told here, not only when a dictation fails to start */
const sttServerUrlError = computed(() =>
  !sttNeedsKey.value &&
  !isSttServerUrlValid(userConfig.value.stt.providers.sherpaOnnx.baseUrl)
    ? t('settings.sttServerUrlInvalid')
    : undefined
)

const setSttServerUrl = (value: string) => {
  userConfig.value.stt.providers.sherpaOnnx.baseUrl = value.trim()
}

const setBillingModelId = (value: string | number | undefined) => {
  userConfig.value.stt.providers.billing.modelId = String(value ?? '')
}

const setSttLanguage = (value: string | number | undefined) => {
  userConfig.value.stt.providers.billing.language = String(
    value || DICTATION_LANGUAGE_AUTO
  )
}

const sttLanguageOptions = computed(() => {
  const current = userConfig.value.stt.providers.billing.language?.trim()
  const base = [
    { id: DICTATION_LANGUAGE_AUTO, name: t('language.auto') },
    ...buildLanguageOptions([], false, t, COMMON_LANGUAGE_OPTIONS),
  ]
  if (
    current &&
    current !== 'multi' &&
    !base.some((option) => option.id === current)
  ) {
    base.push({ id: current, name: current })
  }
  return base
})
</script>

<style scoped>
.styling-bar-nested {
  background-color: var(--app-surface-sunken);
  border-left: 2px solid var(--app-border-strong);
  padding-top: var(--space-sm);
  padding-bottom: var(--space-sm);
}

.styling-bar-nested :deep(.field-row-title) {
  font-size: var(--text-control);
  color: var(--app-text-muted);
}

.mic-picker {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
  width: 100%;
  min-width: 0;
}

.mic-picker-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-xs);
  min-width: 0;
}

:deep(.mic-select) {
  flex: 1 1 14rem;
  min-width: 10rem;
}

.mic-meter {
  display: flex;
  flex-direction: column;
  gap: var(--space-2xs, 0.25rem);
}

.mic-meter-track {
  height: 0.375rem;
  width: 100%;
  border-radius: var(--radius-full, 9999px);
  background: var(--app-surface-sunken);
  overflow: hidden;
}

.mic-meter-fill {
  height: 100%;
  border-radius: var(--radius-full, 9999px);
  background: var(--color-primary);
  transition: width 60ms linear;
}

.mic-meter-hint {
  font-size: var(--text-caption);
  color: var(--app-text-muted);
}

.billing-model-picker {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-xs);
  width: 100%;
  min-width: 0;
}

:deep(.billing-model-select) {
  flex: 1 1 14rem;
  min-width: 10rem;
}
</style>
