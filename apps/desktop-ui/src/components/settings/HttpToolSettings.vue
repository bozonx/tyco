<template>
  <div class="http-settings">
    <ul v-if="warnings.length" class="http-settings-warnings" role="status">
      <li v-for="warning in warnings" :key="warning">{{ warning }}</li>
    </ul>
    <FieldRow
      v-for="key in HTTP_ACCESS_KEYS"
      :key="key"
      density="compact"
      :label="t(ACCESS_LABEL_KEYS[key])"
      :info="
        DEVICE_ACCESS_KEYS.has(key)
          ? t('chatTools.http.httpLocalDeviceHint')
          : undefined
      "
    >
      <SegmentedControl
        size="sm"
        :label="t(ACCESS_LABEL_KEYS[key])"
        :model-value="httpAccessSetting(kind, access, key)"
        :options="accessOptions"
        @update:model-value="setAccess(key, $event as HttpAccess)"
      />
    </FieldRow>

    <FieldRow
      vertical
      density="compact"
      :label="t('chatTools.http.secretVariables')"
      :info="
        t(
          kind === 'profile'
            ? 'chatTools.http.secretVariablesProfileHint'
            : 'chatTools.http.secretVariablesCommandHint',
          { example: variablePlaceholder('NAME') }
        )
      "
    >
      <p v-if="!secretVariables.length" class="http-settings-empty">
        {{ t('chatTools.http.noSecretVariables') }}
      </p>
      <template v-else>
        <div v-if="kind === 'profile'" class="http-settings-pick-actions">
          <SegmentedControl
            size="sm"
            :label="t('chatTools.http.secretVariables')"
            :model-value="isPicking ? 'some' : 'all'"
            :options="pickModeOptions"
            @update:model-value="setPicking($event === 'some')"
          />
          <template v-if="isPicking && secretVariables.length > 1">
            <Button
              size="xs"
              variant="ghost"
              type="button"
              :disabled="allSelected"
              @click="selectAll"
            >
              {{ t('chatTools.commands.selectAll') }}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              type="button"
              :disabled="noneSelected"
              @click="deselectAll"
            >
              {{ t('chatTools.commands.deselectAll') }}
            </Button>
          </template>
        </div>
        <ul class="http-settings-list">
          <li v-for="variable in secretVariables" :key="variable.id">
            <div class="http-settings-variable">
              <FieldCheckbox
                v-if="kind === 'aiCommand' || isPicking"
                :model-value="isChecked(variable.id)"
                :label="variable.name"
                @update:model-value="setChecked(variable.id, $event)"
              />
              <span v-else class="http-settings-variable-name">
                {{ variable.name }}
              </span>
              <span class="http-settings-grow" />
              <Badge v-if="!hasValue(variable.id)" tone="warning">
                {{ t('chatTools.http.noValueHere') }}
              </Badge>
              <IconButton
                v-if="settingsContext"
                size="xs"
                variant="ghost"
                icon="mdi:pencil-outline"
                type="button"
                :label="t('chatTools.http.editVariable')"
                :title="t('chatTools.http.editVariable')"
                @click="settingsContext.editVariable(variable.id)"
              />
            </div>
            <div
              v-if="kind === 'aiCommand' && isChecked(variable.id)"
              class="http-settings-origin"
            >
              <FieldInput
                :model-value="originDraftOf(variable.id)"
                size="sm"
                :aria-label="t('chatTools.http.secretOrigin')"
                :aria-invalid="Boolean(originIssueOf(variable.id))"
                placeholder="https://api.example.com"
                @update:model-value="setOrigin(variable.id, String($event))"
              />
              <span
                v-if="originIssueOf(variable.id)"
                class="http-settings-issue"
                role="alert"
              >
                {{ originIssueOf(variable.id) }}
              </span>
            </div>
          </li>
        </ul>
      </template>
      <ul v-if="missingVariableIds.length" class="http-settings-list">
        <li v-for="variableId in missingVariableIds" :key="variableId">
          <div class="http-settings-variable">
            <span class="http-settings-grow http-settings-muted">
              {{ t('chatTools.http.missingVariable') }}
            </span>
            <Button
              size="xs"
              variant="ghost"
              icon="mdi:close"
              type="button"
              @click="setChecked(variableId, false)"
            >
              {{ t('chatTools.http.remove') }}
            </Button>
          </div>
        </li>
      </ul>
    </FieldRow>
  </div>
</template>

<script setup lang="ts">
import { computed, inject, ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import {
  DEVICE_ACCESS_KEYS,
  HTTP_ACCESS_KEYS,
  type HttpAccessKey,
  type HttpContextKind,
  accessKeyOf,
  assumedClassOfHost,
  emptyHttpCommandSettings,
  emptyHttpSettings,
  httpAccessSetting,
  isEmptyHttpCommandSettings,
  isEmptyHttpSettings,
  isSecretVariablePicked,
  mergedHttpAccess,
  splitHttpAccess,
  typedHttpOrigin,
  withCommandSecretVariable,
  withPickedSecretVariables,
} from '../../lib/chat-tools/http-access'
import { SETTINGS_CONTEXT_KEY } from '../../lib/settings/settings-context'
import Badge from '../common/Badge.vue'
import Button from '../common/Button.vue'
import FieldCheckbox from '../common/FieldCheckbox.vue'
import FieldInput from '../common/FieldInput.vue'
import FieldRow from '../common/FieldRow.vue'
import IconButton from '../common/IconButton.vue'
import SegmentedControl from '../common/SegmentedControl.vue'
import { variablePlaceholder } from '@tyco/shared'
import type {
  HttpAccess,
  HttpCommandSettings,
  HttpSettings,
} from '@tyco/shared'

/**
 * The network access of `http_request` by kind of destination and the secret
 * variables it is given: a profile exposes all or selected secret variables
 * (binding each variable to an origin on first approval in chat); an AI
 * command, where nobody is asked, names the only origin each one goes to
 */
const props = defineProps<{
  kind: HttpContextKind
  /**
   * Synced with the profile (`HttpSettings`) or the command
   * (`HttpCommandSettings`)
   */
  shared: HttpSettings | HttpCommandSettings | undefined
  /** Kept on this device: the access to the local destinations */
  device: HttpSettings | undefined
  /** The secret variables that may be given out */
  secretVariables: readonly { id: string; name: string }[]
  /** Whether this device has a value for a variable */
  hasValue: (variableId: string) => boolean
}>()
const emit = defineEmits<{
  update: [
    shared: HttpSettings | HttpCommandSettings | undefined,
    device: HttpSettings | undefined,
  ]
}>()
const { t } = useI18n()
// opens a variable to edit; absent outside the settings
const settingsContext = inject(SETTINGS_CONTEXT_KEY, null)

const ACCESS_LABEL_KEYS: Record<HttpAccessKey, string> = {
  internetHttps: 'chatTools.http.accessInternetHttps',
  internetHttp: 'chatTools.http.accessInternetHttp',
  localNetwork: 'chatTools.http.accessLocalNetwork',
  loopback: 'chatTools.http.accessLoopback',
}

const profileShared = computed(() =>
  props.kind === 'profile'
    ? ((props.shared as HttpSettings | undefined) ?? emptyHttpSettings())
    : undefined
)
const commandShared = computed(() =>
  props.kind === 'aiCommand'
    ? ((props.shared as HttpCommandSettings | undefined) ??
      emptyHttpCommandSettings())
    : undefined
)

const access = computed(() =>
  mergedHttpAccess(props.shared?.access, props.device?.access)
)

/** Saves the shared part, the device's on its own */
function save(
  shared: HttpSettings | HttpCommandSettings,
  device: HttpSettings | undefined
) {
  const isEmpty =
    'secretVariables' in shared
      ? isEmptyHttpCommandSettings(shared)
      : isEmptyHttpSettings(shared)
  emit('update', isEmpty ? undefined : shared, device)
}

const setAccess = (key: HttpAccessKey, value: HttpAccess) => {
  const split = splitHttpAccess({ ...access.value, [key]: value }, props.device)
  const shared = profileShared.value ?? commandShared.value!
  save({ ...shared, access: split.shared }, split.device)
}

const saveShared = (shared: HttpSettings | HttpCommandSettings) =>
  save(shared, props.device)

const accessOptions = computed(() => [
  { id: 'off', name: t('settings.accessOff') },
  ...(props.kind === 'profile'
    ? [{ id: 'ask', name: t('settings.accessAsk') }]
    : []),
  { id: 'allow', name: t('settings.accessAllow') },
])

const pickModeOptions = computed(() => [
  { id: 'all', name: t('chatTools.commands.pickAll') },
  { id: 'some', name: t('chatTools.commands.pickSome') },
])

const isPicking = computed(
  () =>
    props.kind === 'profile' &&
    profileShared.value?.pickedSecretVariableIds !== undefined
)

const existingPickedIds = () => {
  const ids = new Set(props.secretVariables.map((variable) => variable.id))
  return (profileShared.value?.pickedSecretVariableIds ?? []).filter((id) =>
    ids.has(id)
  )
}

const pickSecrets = (variableIds: readonly string[] | undefined) =>
  saveShared(withPickedSecretVariables(profileShared.value, variableIds))

function setPicking(isOn: boolean) {
  if (isOn === isPicking.value) return
  pickSecrets(
    isOn ? props.secretVariables.map((variable) => variable.id) : undefined
  )
}

const allSelected = computed(() =>
  props.secretVariables.every((variable) =>
    isSecretVariablePicked(profileShared.value, variable.id)
  )
)
const noneSelected = computed(
  () =>
    !props.secretVariables.some((variable) =>
      isSecretVariablePicked(profileShared.value, variable.id)
    )
)

const selectAll = () =>
  pickSecrets([
    ...new Set([
      ...existingPickedIds(),
      ...props.secretVariables.map((variable) => variable.id),
    ]),
  ])

const deselectAll = () => pickSecrets([])

/** The origins typed for the variables of a command, kept while invalid */
const originDrafts = ref<Record<string, string>>({})
/** The variables of a command checked before their origin is valid */
const pendingIds = ref<ReadonlySet<string>>(new Set())

const grantOf = (variableId: string) =>
  commandShared.value?.secretVariables.find(
    (grant) => grant.variableId === variableId
  )

const isChecked = (variableId: string) =>
  props.kind === 'profile'
    ? isSecretVariablePicked(profileShared.value, variableId)
    : Boolean(grantOf(variableId)) || pendingIds.value.has(variableId)

const originDraftOf = (variableId: string) =>
  originDrafts.value[variableId] ?? grantOf(variableId)?.origin ?? ''

const originIssueOf = (variableId: string) => {
  const draft = originDraftOf(variableId)
  if (!draft.trim()) return t('chatTools.http.secretOriginMissing')
  return typedHttpOrigin(draft)
    ? undefined
    : t('chatTools.http.secretOriginInvalid')
}

const withPending = (variableId: string, isPending: boolean) => {
  const next = new Set(pendingIds.value)
  if (isPending) next.add(variableId)
  else next.delete(variableId)
  pendingIds.value = next
}

function setChecked(variableId: string, isOn: boolean) {
  if (props.kind === 'profile') {
    const current = profileShared.value?.pickedSecretVariableIds ?? []
    const others = current.filter((id) => id !== variableId)
    pickSecrets(isOn ? [...others, variableId] : others)
    return
  }
  if (isOn) {
    const origin = typedHttpOrigin(originDraftOf(variableId))
    if (origin)
      saveShared(
        withCommandSecretVariable(commandShared.value, variableId, origin)
      )
    else withPending(variableId, true)
    return
  }
  withPending(variableId, false)
  const { [variableId]: _dropped, ...drafts } = originDrafts.value
  originDrafts.value = drafts
  saveShared(
    withCommandSecretVariable(commandShared.value, variableId, undefined)
  )
}

/** A valid origin is saved as typed; an invalid one waits in its field */
function setOrigin(variableId: string, value: string) {
  originDrafts.value = { ...originDrafts.value, [variableId]: value }
  const origin = typedHttpOrigin(value)
  if (!origin) return
  withPending(variableId, false)
  saveShared(withCommandSecretVariable(commandShared.value, variableId, origin))
}

/** The ids explicitly listed: picked by the profile, or granted by the command */
const grantedIds = computed(() =>
  props.kind === 'profile'
    ? (profileShared.value?.pickedSecretVariableIds ?? [])
    : commandShared.value!.secretVariables.map((grant) => grant.variableId)
)

/** Granted variables deleted since: shown so that they can be taken off */
const missingVariableIds = computed(() =>
  grantedIds.value.filter(
    (id) => !props.secretVariables.some((variable) => variable.id === id)
  )
)

/**
 * Warnings for a command's secret variable origins: plain HTTP sends the secret
 * unencrypted, and an off network row blocks the request
 */
const warnings = computed(() => {
  const found: string[] = []
  for (const grant of commandShared.value?.secretVariables ?? []) {
    const name = props.secretVariables.find(
      (variable) => variable.id === grant.variableId
    )?.name
    if (!name) continue
    const url = new URL(grant.origin)
    const isHttps = url.protocol === 'https:'
    const key = accessKeyOf(isHttps, assumedClassOfHost(url.hostname))
    if (!isHttps)
      found.push(
        t('chatTools.http.warnPlainSecret', { name, origin: grant.origin })
      )
    if (!key || httpAccessSetting(props.kind, access.value, key) === 'off')
      found.push(t('chatTools.http.warnAccessOff', { origin: grant.origin }))
  }
  return [...new Set(found)]
})
</script>

<style scoped>
.http-settings {
  display: flex;
  flex-direction: column;
}
.http-settings-warnings {
  margin: 0 0 var(--space-xs);
  padding-left: var(--space-lg);
  font-size: var(--text-caption);
  color: var(--color-warning, var(--app-text-muted));
}
.http-settings-pick-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-xs);
  margin-bottom: var(--space-xs);
}
.http-settings-variable-name {
  font-size: var(--text-body);
}
.http-settings-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
  margin: 0;
  padding: 0;
  list-style: none;
}
.http-settings-variable {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  min-width: 0;
}
.http-settings-origin {
  display: flex;
  flex-direction: column;
  gap: var(--space-2xs, 2px);
  margin: var(--space-xs) 0 0 var(--space-lg);
}
.http-settings-issue {
  font-size: var(--text-caption);
  color: var(--color-warning, var(--app-text-muted));
}
.http-settings-grow {
  flex: 1;
  min-width: 0;
}
.http-settings-muted {
  overflow: hidden;
  color: var(--app-text-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.http-settings-empty {
  margin: 0;
  font-size: var(--text-caption);
  color: var(--app-text-muted);
}
</style>
