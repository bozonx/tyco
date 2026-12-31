<template>
  <div class="settings-stack">
    <SettingsSection
      v-if="billingProviders.length > 0"
      :title="t('settings.llmBuiltinModels')"
      :description="t('settings.llmBuiltinModelsHint')"
      bare
    >
      <div class="flex flex-col gap-3">
        <SecretStorageNotice />
        <template v-if="billingAuthStore.isSignedIn">
          <LlmConnectionCard
            v-for="provider in billingProviders"
            :key="provider.id"
            :provider="provider"
            :expanded="settings.expandedProviderIds.has(provider.id)"
            @toggle="toggleProvider(provider.id)"
            :label="providerLabel(provider)"
            :llm="llm"
            :can-use-variables="Boolean(userConfig.isInDevelopment)"
            :settings="settings"
            :secrets="secretsStore.secrets"
            :billing-auth="billingAuthStore.status"
            @update="Object.assign(provider, $event)"
          />
        </template>
        <div v-else class="surface billing-sign-in-card">
          <span class="billing-sign-in-text">{{
            t('settings.llmBuiltinSignInPrompt')
          }}</span>
          <Button
            size="sm"
            variant="neutral"
            icon="mdi:account-circle-outline"
            @click="openAccountSettings"
          >
            {{ t('settings.manageAccount') }}
          </Button>
        </div>
      </div>
    </SettingsSection>

    <SettingsSection
      v-if="localProviders.length > 0"
      :title="t('settings.llmLocalConnections')"
      :description="t('settings.llmLocalConnectionsHint')"
      bare
    >
      <div class="flex flex-col gap-3">
        <LlmConnectionCard
          v-for="provider in localProviders"
          :key="provider.id"
          :provider="provider"
          :expanded="settings.expandedProviderIds.has(provider.id)"
          @toggle="toggleProvider(provider.id)"
          :label="providerLabel(provider)"
          :llm="llm"
          :can-use-variables="Boolean(userConfig.isInDevelopment)"
          :settings="settings"
          :secrets="secretsStore.secrets"
          @update="Object.assign(provider, $event)"
        />
      </div>
    </SettingsSection>

    <SettingsSection :title="t('settings.modelsForFeatures')">
      <div class="model-mode-switch">
        <SegmentedControl
          :model-value="modelMode"
          :label="t('settings.modelsForFeatures')"
          :options="modelModeOptions"
          @update:model-value="setModelMode($event as LlmModelMode)"
        />
      </div>

      <FieldRow
        v-if="modelMode === 'all'"
        :label="t('settings.taskModel')"
        :info="
          userConfig.isInDevelopment ? t('settings.taskInfoAiTask') : undefined
        "
      >
        <FieldSelect
          :model-value="commonModelId"
          :options="taskModelOptionsFor(commonModelId)"
          @update:model-value="setCommonModel(String($event ?? ''))"
        />
      </FieldRow>

      <div v-else class="per-task-fields">
        <FieldRow
          v-for="task in visibleTasks"
          :key="task"
          :label="t(TASK_LABEL_KEYS[task])"
          :info="t(TASK_INFO_KEYS[task])"
        >
          <FieldSelect
            :model-value="llm.tasks[task]?.modelId"
            :options="taskModelOptionsFor(llm.tasks[task]?.modelId)"
            @update:model-value="setTaskModel(task, String($event ?? ''))"
          />
        </FieldRow>
      </div>
    </SettingsSection>

    <SettingsSection :title="t('settings.sectionLlmChatLimits')">
      <FieldRow
        :label="t('settings.chatImageQuality')"
        :info="t('settings.chatImageQualityHint')"
      >
        <FieldSelect
          :model-value="llm.imageQuality"
          :options="imageQualityOptions"
          @update:model-value="llm.imageQuality = $event as LlmImageQuality"
        />
      </FieldRow>
      <FieldRow
        v-if="userConfig.isInDevelopment"
        :label="t('settings.maxToolSteps')"
        :info="t('settings.maxToolStepsHint')"
        :error="
          maxToolStepsError ? t('settings.maxToolStepsInvalid') : undefined
        "
      >
        <FieldNumber
          min="1"
          :max="MAX_TOOL_STEPS"
          :model-value="maxToolStepsText"
          :placeholder="String(DEFAULT_MAX_TOOL_STEPS)"
          :aria-invalid="maxToolStepsError || undefined"
          @update:model-value="setMaxToolSteps"
          @invalid-input="maxToolStepsError = true"
        />
      </FieldRow>
    </SettingsSection>

    <SettingsSection
      v-if="userConfig.isInDevelopment"
      :title="t('settings.sectionWebSearch')"
      :info="t('settings.webSearchSectionHint')"
    >
      <FieldRow
        :label="t('settings.webJinaApiKey')"
        :info="t('settings.webJinaApiKeyHint')"
        vertical
      >
        <SecretKeyField
          :key="WEB_SECRET_IDS.jina"
          v-model:model-value="jinaKeyDraft"
          :has-key="hasJinaKey"
          :save="saveJinaKey"
          :remove="removeJinaKey"
        />
      </FieldRow>
    </SettingsSection>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useSettingsContext } from '../../composables/use-settings-context'
import { useSettingsVariables } from '../../composables/use-settings-variables'
import useToast from '../../composables/use-toast'
import { describeError } from '../../lib/errors/describe-error'
import { fetchBillingModels } from '../../lib/llm/billing-models'
import { usableModels } from '../../lib/llm/llm-catalog'
import { filterSelectableModels, modelLabel } from '../../lib/llm/llm-config'
import { createLlmConnectionChecker } from '../../lib/llm/llm-connection'
import { createLlmSettingsModel } from '../../lib/llm/llm-settings-model'
import { createTauriTransport, tauriNetIpc } from '../../lib/net/tauri-net'
import { createSecretKeyEditor } from '../../lib/settings/secret-key-editor'
import {
  fetchBillingSttModels,
  mergeBillingSttModels,
} from '../../lib/stt/billing-stt-models'
import { withProviderVariables } from '../../lib/variables/command-variables'
import { appNavigation } from '../../navigation'
import { useBillingAuthStore } from '../../stores/billing-auth'
import { useSecretsStore } from '../../stores/secrets'
import Button from '../common/Button.vue'
import FieldNumber from '../common/FieldNumber.vue'
import FieldRow from '../common/FieldRow.vue'
import FieldSelect from '../common/FieldSelect.vue'
import SegmentedControl from '../common/SegmentedControl.vue'
import LlmConnectionCard from './LlmConnectionCard.vue'
import SecretKeyField from './SecretKeyField.vue'
import SecretStorageNotice from './SecretStorageNotice.vue'
import SettingsSection from './SettingsSection.vue'
import {
  DEFAULT_MAX_TOOL_STEPS,
  LLM_TASKS,
  type LlmImageQuality,
  type LlmModelMode,
  type LlmProvider,
  MAX_TOOL_STEPS,
  WEB_SECRET_IDS,
  llmSecretId,
} from '@tyco/shared'

const TASK_LABEL_KEYS = {
  translation: 'action.translationMenu',
  dialogTranslation: 'settings.dialogTranslationTask',
  correction: 'settings.textCorrection',
  rewrite: 'settings.textRewrite',
  aiTask: 'commands.aiTaskModel',
} as const

/** Where each model is used and what to pick for it */
const TASK_INFO_KEYS = {
  translation: 'settings.taskInfoTranslation',
  dialogTranslation: 'settings.taskInfoDialogTranslation',
  correction: 'settings.taskInfoCorrection',
  rewrite: 'settings.taskInfoRewrite',
  aiTask: 'settings.taskInfoAiTask',
} as const

const { t } = useI18n()
const { draft: userConfig } = useSettingsContext()
const llm = computed(() => userConfig.value.llm)
const visibleTasks = computed(() =>
  LLM_TASKS.filter(
    (task) =>
      userConfig.value.isInDevelopment ||
      (task !== 'dialogTranslation' && task !== 'aiTask')
  )
)
const { toastKey, toastError, toastText } = useToast()
const settingsVariables = useSettingsVariables()
const billingAuthStore = useBillingAuthStore()
const secretsStore = useSecretsStore()
const billingProviders = computed(() =>
  llm.value.providers.filter((provider) => provider.type === 'billing')
)
const localProviders = computed(() =>
  llm.value.providers.filter((provider) => provider.type !== 'billing')
)
function openAccountSettings() {
  void appNavigation.goToConfig('account')
}
const tauriFetch = createTauriTransport(tauriNetIpc).fetch
const checkLlmConnection = createLlmConnectionChecker({
  fetch: tauriFetch,
  hasKey,
  getModelId: (providerId) =>
    llm.value.models.find((model) => model.providerId === providerId)
      ?.providerModelId,
})
const settings = createLlmSettingsModel({
  getConfig: () => llm.value,
  setSecret: async (id, value, origins) => {
    await secretsStore.setSecret(id, value, origins)
  },
  removeSecret: (id) => secretsStore.removeSecret(id),
  checkConnection: checkLlmConnection,
  fetchBillingModels: async (provider) => {
    const models = await fetchBillingModels({
      fetch: tauriFetch,
      baseUrl: provider.baseUrl,
      hasKey: billingAuthStore.isSignedIn,
    })
    try {
      const sttModels = await fetchBillingSttModels({
        fetch: tauriFetch,
        baseUrl: provider.baseUrl,
        hasKey: billingAuthStore.isSignedIn,
      })
      userConfig.value.stt = mergeBillingSttModels(
        userConfig.value.stt,
        sttModels
      )
    } catch {
      // Keep LLM sync succeeding even if STT catalog sync fails
    }
    return models
  },
  notifyKeyError: (error) => toastError(error, 'settings.keySaveFailed'),
  notifyInvalidUrl: () => toastKey('settings.invalidBaseUrl', 'error'),
  formatConnectionError: (error) =>
    `${t('settings.connectionFailed')}\n${describeError(error, t)}`,
  formatSyncError: (error) =>
    `${t('settings.billingSyncFailed')}\n${describeError(error, t)}`,
  variables: settingsVariables,
  notifyVariablesNotSet: (names) =>
    toastText(`${t('toast.variablesNotSet')}\n${names.join(', ')}`, 'error'),
})
const { dispose } = settings
onBeforeUnmount(dispose)

const areAllTaskModelsSame = computed(() => {
  const modelIds = LLM_TASKS.map((task) => llm.value.tasks[task]?.modelId ?? '')
  return modelIds.every((id) => id === modelIds[0])
})

const modelMode = computed<LlmModelMode>(() => {
  if (llm.value.modelMode) return llm.value.modelMode
  return areAllTaskModelsSame.value ? 'all' : 'perTask'
})

const modelModeOptions = computed(() => [
  { id: 'all' as const, name: t('settings.modelModeAll') },
  { id: 'perTask' as const, name: t('settings.modelModePerTask') },
])

const commonModelId = computed(() => {
  if (llm.value.commonModelId !== undefined) {
    return llm.value.commonModelId
  }
  return (
    llm.value.tasks[LLM_TASKS[0]]?.modelId ||
    llm.value.models.find((m) => !m.isDeprecated)?.id ||
    llm.value.models[0]?.id ||
    ''
  )
})

if (llm.value.commonModelId === undefined) {
  llm.value.commonModelId = commonModelId.value
}

function setModelMode(mode: LlmModelMode) {
  llm.value.modelMode = mode
  if (mode === 'all') {
    if (!llm.value.customTaskModels) {
      llm.value.customTaskModels = {}
    }
    for (const task of LLM_TASKS) {
      llm.value.customTaskModels[task] = llm.value.tasks[task]?.modelId ?? ''
    }

    const commonId = commonModelId.value
    llm.value.commonModelId = commonId
    for (const task of LLM_TASKS) {
      const taskConfig = llm.value.tasks[task]
      if (taskConfig) {
        taskConfig.modelId = commonId
      }
    }
  } else {
    const saved = llm.value.customTaskModels
    const fallback = commonModelId.value
    for (const task of LLM_TASKS) {
      const taskConfig = llm.value.tasks[task]
      if (taskConfig) {
        const savedId = saved?.[task]
        taskConfig.modelId = savedId !== undefined ? savedId : fallback
      }
    }
  }
}

function setCommonModel(modelId: string) {
  llm.value.commonModelId = modelId
  for (const task of LLM_TASKS) {
    const taskConfig = llm.value.tasks[task]
    if (taskConfig) {
      taskConfig.modelId = modelId
    }
  }
}

function setTaskModel(task: (typeof LLM_TASKS)[number], modelId: string) {
  const taskConfig = llm.value.tasks[task]
  if (taskConfig) {
    taskConfig.modelId = modelId
  }
  if (!llm.value.customTaskModels) {
    llm.value.customTaskModels = {}
  }
  llm.value.customTaskModels[task] = modelId
}

const imageQualityOptions = computed(() => [
  { id: 'economy', name: t('settings.imageQualityEconomy') },
  { id: 'balanced', name: t('settings.imageQualityBalanced') },
  { id: 'original', name: t('settings.imageQualityOriginal') },
])
function toggleProvider(providerId: string) {
  const expanded = settings.expandedProviderIds
  if (expanded.has(providerId)) {
    expanded.delete(providerId)
    return
  }
  expanded.add(providerId)
  const provider = llm.value.providers.find((item) => item.id === providerId)
  if (provider?.type === 'billing' && billingAuthStore.isSignedIn) {
    void settings.syncBillingModels(provider)
  }
}

const usableModelEntries = computed(() =>
  usableModels(withProviderVariables(llm.value, settingsVariables()))
)

function taskModelOptionsFor(selectedId?: string) {
  const options = filterSelectableModels(
    usableModelEntries.value.map((entry) => ({
      ...entry,
      id: entry.model.id,
      isDeprecated: entry.model.isDeprecated,
    })),
    selectedId
  ).map(({ model, provider }) => ({
    id: model.id,
    name: [
      modelLabel(model),
      providerName(provider.id),
      ...(model.canUseTools ? [] : [t('chat.noToolCalling')]),
      ...(model.isDeprecated ? [t('settings.modelDeprecated')] : []),
    ].join(' · '),
  }))
  return [{ id: '', name: t('settings.taskModelNone') }, ...options]
}

function providerLabel(provider: LlmProvider) {
  return provider.name?.trim() || provider.baseUrl?.trim() || provider.id
}
function providerName(id: string) {
  const provider = llm.value.providers.find((item) => item.id === id)
  return provider ? providerLabel(provider) : id
}
function hasKey(providerId: string) {
  return (
    (providerId === 'billing' && billingAuthStore.isSignedIn) ||
    Object.hasOwn(secretsStore.secrets, llmSecretId(providerId))
  )
}

const jinaKeyDraft = ref('')
const hasJinaKey = computed(() =>
  Boolean(Object.hasOwn(secretsStore.secrets, WEB_SECRET_IDS.jina))
)
const jinaKeyEditor = createSecretKeyEditor({
  getSecretId: () => WEB_SECRET_IDS.jina,
  getDraft: () => jinaKeyDraft.value,
  setDraft: (value) => {
    jinaKeyDraft.value = value
  },
  setSecret: secretsStore.setSecret,
  removeSecret: secretsStore.removeSecret,
  reportError: (error) => toastError(error, 'settings.keySaveFailed'),
})
const saveJinaKey = () => jinaKeyEditor.save()
const removeJinaKey = jinaKeyEditor.remove

const maxToolStepsError = ref(false)
const maxToolStepsText = ref(String(llm.value.maxToolSteps ?? ''))
/** Empty takes the default; a number out of range is not taken */
function setMaxToolSteps(text: string) {
  maxToolStepsText.value = text
  const trimmed = text.trim()
  if (!trimmed) {
    maxToolStepsError.value = false
    delete llm.value.maxToolSteps
    return
  }
  const steps = Number(trimmed)
  maxToolStepsError.value = !(
    Number.isInteger(steps) &&
    steps >= 1 &&
    steps <= MAX_TOOL_STEPS
  )
  if (!maxToolStepsError.value) llm.value.maxToolSteps = steps
}

onMounted(() => {
  void Promise.all([
    billingAuthStore.refreshStatus().catch(() => undefined),
    secretsStore.refreshSecrets(),
  ])
    .then(() => {
      const billing = llm.value.providers.find((item) => item.id === 'billing')
      if (billing && billingAuthStore.isSignedIn) {
        void settings.syncBillingModels(billing)
      }
    })
    .catch((error: unknown) => {
      toastError(error, 'settings.keySaveFailed')
    })
})
</script>

<style scoped>
.model-mode-switch {
  display: flex;
  padding: var(--space-md) var(--space-lg);
  border-bottom: 1px solid var(--app-border-subtle);
}
.billing-sign-in-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  flex-wrap: wrap;
  padding: var(--space-md) var(--space-lg);
  border-color: var(--app-border);
  box-shadow: var(--app-shadow-sm);
}
.billing-sign-in-text {
  font-size: var(--text-body);
  color: var(--color-text-muted);
}
</style>
