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
        :model-value="httpAccessSetting(kind, merged, key)"
        :options="accessOptions"
        @update:model-value="setAccess(key, $event as HttpAccess)"
      />
    </FieldRow>

    <FieldRow
      vertical
      density="compact"
      :label="t('chatTools.http.rules')"
      :info="
        kind === 'profile'
          ? t('chatTools.http.rulesProfileHint')
          : t('chatTools.http.rulesCommandHint')
      "
    >
      <p v-if="!merged.rules.length" class="http-settings-empty">
        {{ t('chatTools.http.noRules') }}
      </p>
      <ul v-else class="http-settings-list">
        <li v-for="(rule, index) in merged.rules" :key="ruleKey(rule, index)">
          <span class="http-settings-mono">{{ rule.methods.join(', ') }}</span>
          <span class="http-settings-mono http-settings-grow">
            {{ rule.origin }}
          </span>
          <Button
            size="xs"
            variant="ghost"
            icon="mdi:close"
            type="button"
            @click="emitSplit(withoutHttpRule(merged, index))"
          >
            {{ t('chatTools.http.remove') }}
          </Button>
        </li>
      </ul>
      <div v-if="kind === 'aiCommand'" class="http-settings-add">
        <FieldInput
          v-model="ruleOrigin"
          size="sm"
          :aria-label="t('chatTools.http.origin')"
          placeholder="https://api.example.com"
        />
        <FieldInput
          v-model="ruleMethods"
          size="sm"
          :aria-label="t('chatTools.http.methods')"
          placeholder="GET, POST"
        />
        <Button
          size="sm"
          variant="neutral"
          icon="mdi:plus"
          type="button"
          :disabled="!newRule"
          @click="addRule"
        >
          {{ t('chatTools.http.addRule') }}
        </Button>
      </div>
    </FieldRow>

    <FieldRow
      vertical
      density="compact"
      :label="t('chatTools.http.secretVariables')"
      :info="
        t('chatTools.http.secretVariablesHint', {
          example: variablePlaceholder('NAME'),
        })
      "
    >
      <p v-if="!secretVariables.length" class="http-settings-empty">
        {{ t('chatTools.http.noSecretVariables') }}
      </p>
      <ul v-else class="http-settings-list">
        <li v-for="variable in secretVariables" :key="variable.id">
          <FieldCheckbox
            :model-value="isGranted(variable.id)"
            :label="variable.name"
            @update:model-value="setGranted(variable.id, $event)"
          />
          <span
            v-if="variable.aiHttpOrigin"
            class="http-settings-mono http-settings-grow http-settings-muted"
            :title="variable.aiHttpOrigin"
          >
            {{ variable.aiHttpOrigin }}
          </span>
          <span v-else class="http-settings-grow">
            <Badge tone="warning">{{ t('chatTools.http.noSite') }}</Badge>
          </span>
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
        </li>
      </ul>
      <ul v-if="missingVariableIds.length" class="http-settings-list">
        <li v-for="variableId in missingVariableIds" :key="variableId">
          <span class="http-settings-grow http-settings-muted">
            {{ t('chatTools.http.missingVariable') }}
          </span>
          <Button
            size="xs"
            variant="ghost"
            icon="mdi:close"
            type="button"
            @click="setGranted(variableId, false)"
          >
            {{ t('chatTools.http.remove') }}
          </Button>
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
  httpAccessSetting,
  isEmptyHttpSettings,
  isHttpMethod,
  mergedHttpSettings,
  normalizedOrigin,
  splitHttpSettings,
  withHttpRule,
  withSecretVariable,
  withoutHttpRule,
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
  AddressClass,
  HttpAccess,
  HttpRule,
  HttpSettings,
} from '@tyco/shared'

const props = defineProps<{
  kind: HttpContextKind
  /** Synced with the profile or the command */
  shared: HttpSettings | undefined
  /** Kept on this device: the local destinations */
  device: HttpSettings | undefined
  /** The secret variables that may be granted, with their sites */
  secretVariables: readonly {
    id: string
    name: string
    aiHttpOrigin?: string
  }[]
  /** Whether this device has a value for a variable */
  hasValue: (variableId: string) => boolean
}>()
const emit = defineEmits<{
  update: [shared: HttpSettings | undefined, device: HttpSettings | undefined]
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

const merged = computed(() => mergedHttpSettings(props.shared, props.device))

/** The access key a rule or grant origin falls under, as assumed */
const accessKeyOfOrigin = (origin: string, addressClass?: AddressClass) => {
  const url = new URL(origin)
  return accessKeyOf(
    url.protocol === 'https:',
    addressClass ?? assumedClassOfHost(url.hostname)
  )
}

/**
 * What is set up but cannot work, shown before anything runs: an access a
 * command turned on without a rule for it, a rule or granted variable whose
 * access is off, a variable that could only go unencrypted to the internet
 */
const warnings = computed(() => {
  const settings = merged.value
  const found: string[] = []
  const accessOf = (key: HttpAccessKey | undefined) =>
    key ? httpAccessSetting(props.kind, settings, key) : 'off'
  if (props.kind === 'aiCommand')
    for (const key of HTTP_ACCESS_KEYS) {
      if (key === 'internetHttps' || accessOf(key) === 'off') continue
      const hasRule = settings.rules.some(
        (rule) => accessKeyOfOrigin(rule.origin, rule.addressClass) === key
      )
      if (!hasRule)
        found.push(
          t('chatTools.http.warnNoRule', {
            destination: t(ACCESS_LABEL_KEYS[key]),
          })
        )
    }
  for (const rule of settings.rules)
    if (accessOf(accessKeyOfOrigin(rule.origin, rule.addressClass)) === 'off')
      found.push(t('chatTools.http.warnAccessOff', { origin: rule.origin }))
  for (const variable of props.secretVariables) {
    const origin = variable.aiHttpOrigin
    if (!origin || !settings.secretVariableIds.includes(variable.id)) continue
    const key = accessKeyOfOrigin(origin)
    if (key === 'internetHttp')
      found.push(
        t('chatTools.http.warnPlainSecret', { name: variable.name, origin })
      )
    else if (accessOf(key) === 'off')
      found.push(t('chatTools.http.warnAccessOff', { origin }))
  }
  return [...new Set(found)]
})

const accessOptions = computed(() => [
  { id: 'off', name: t('chatTools.http.accessOff') },
  ...(props.kind === 'profile'
    ? [{ id: 'askEach', name: t('chatTools.http.accessAskEach') }]
    : []),
  {
    id: 'regular',
    name:
      props.kind === 'profile'
        ? t('chatTools.http.accessRegular')
        : t('chatTools.http.accessAllowed'),
  },
])

/** Saves the settings, each part where it belongs */
const emitSplit = (settings: HttpSettings) => {
  const { shared, device } = splitHttpSettings(settings)
  emit(
    'update',
    isEmptyHttpSettings(shared) ? undefined : shared,
    isEmptyHttpSettings(device) ? undefined : device
  )
}

const setAccess = (key: HttpAccessKey, access: HttpAccess) =>
  emitSplit({
    ...merged.value,
    access: { ...merged.value.access, [key]: access },
  })

const ruleKey = (rule: HttpRule, index: number) =>
  `${rule.origin}:${rule.addressClass ?? ''}:${index}`

const ruleOrigin = ref('')
const ruleMethods = ref('GET')
const newRule = computed((): HttpRule | undefined => {
  const origin = normalizedOrigin(ruleOrigin.value)
  const methods = ruleMethods.value
    .split(/[\s,]+/)
    .map((method) => method.trim().toUpperCase())
    .filter(Boolean)
  if (!origin || !methods.length || !methods.every(isHttpMethod))
    return undefined
  return { origin, methods: [...new Set(methods)] }
})
const addRule = () => {
  if (!newRule.value) return
  emitSplit(withHttpRule(merged.value, newRule.value))
  ruleOrigin.value = ''
}

const isGranted = (variableId: string) =>
  merged.value.secretVariableIds.includes(variableId)
const setGranted = (variableId: string, isOn: boolean) =>
  emitSplit(withSecretVariable(merged.value, variableId, isOn))
/** Granted variables deleted since: shown so that they can be taken off */
const missingVariableIds = computed(() =>
  merged.value.secretVariableIds.filter(
    (id) => !props.secretVariables.some((variable) => variable.id === id)
  )
)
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
.http-settings-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
  margin: 0;
  padding: 0;
  list-style: none;
}
.http-settings-list li {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  min-width: 0;
}
.http-settings-grow {
  overflow: hidden;
  flex: 1;
  min-width: 0;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.http-settings-mono {
  font-family: var(--font-mono, monospace);
  font-size: var(--text-caption);
}
.http-settings-muted {
  color: var(--app-text-muted);
}
.http-settings-empty {
  margin: 0;
  font-size: var(--text-caption);
  color: var(--app-text-muted);
}
.http-settings-add {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
  margin-top: var(--space-xs);
}
</style>
