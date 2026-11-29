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
      :label="t('chatTools.http.credentials')"
      :info="t('chatTools.http.credentialsHint')"
    >
      <p v-if="!merged.credentials.length" class="http-settings-empty">
        {{ t('chatTools.http.noCredentials') }}
      </p>
      <ul v-else class="http-settings-list">
        <li
          v-for="(grant, index) in merged.credentials"
          :key="`${grant.variableId}:${grant.origin}`"
        >
          <span class="http-settings-mono">
            {{ variableName(grant.variableId) }}
          </span>
          <span class="http-settings-mono http-settings-grow">
            {{ grant.origin }} · {{ grant.header }}: {{ grant.prefix ?? '' }}…
          </span>
          <Badge v-if="!hasValue(grant.variableId)" tone="warning">
            {{ t('chatTools.http.noValueHere') }}
          </Badge>
          <Button
            size="xs"
            variant="ghost"
            icon="mdi:close"
            type="button"
            @click="removeGrant(index)"
          >
            {{ t('chatTools.http.remove') }}
          </Button>
        </li>
      </ul>
      <p v-if="!secretVariables.length" class="http-settings-empty">
        {{ t('chatTools.http.noSecretVariables') }}
      </p>
      <div v-else class="http-settings-add">
        <FieldSelect
          :model-value="pickedVariableId"
          size="sm"
          :aria-label="t('chatTools.http.variable')"
          :options="variableOptions"
          @update:model-value="grantVariableId = $event"
        />
        <FieldInput
          v-model="grantOrigin"
          size="sm"
          :aria-label="t('chatTools.http.origin')"
          placeholder="https://api.example.com"
        />
        <FieldInput
          v-model="grantHeader"
          size="sm"
          :aria-label="t('chatTools.http.header')"
        />
        <FieldInput
          v-model="grantPrefix"
          size="sm"
          :aria-label="t('chatTools.http.prefix')"
        />
        <Button
          size="sm"
          variant="neutral"
          icon="mdi:plus"
          type="button"
          :disabled="!newGrant"
          @click="addGrant"
        >
          {{ t('chatTools.http.addCredential') }}
        </Button>
      </div>
    </FieldRow>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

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
  isSameGrant,
  mergedHttpSettings,
  normalizedOrigin,
  splitHttpSettings,
  withHttpRule,
  withoutHttpRule,
} from '../../lib/chat-tools/http-access'
import Badge from '../common/Badge.vue'
import Button from '../common/Button.vue'
import FieldInput from '../common/FieldInput.vue'
import FieldRow from '../common/FieldRow.vue'
import FieldSelect from '../common/FieldSelect.vue'
import SegmentedControl from '../common/SegmentedControl.vue'
import type {
  AddressClass,
  HttpAccess,
  HttpCredentialGrant,
  HttpRule,
  HttpSettings,
} from '@tyco/shared'

const props = defineProps<{
  kind: HttpContextKind
  /** Synced with the profile or the command */
  shared: HttpSettings | undefined
  /** Kept on this device: the local destinations */
  device: HttpSettings | undefined
  /** The secret variables a grant may name */
  secretVariables: readonly { id: string; name: string }[]
  /** Whether this device has a value for a variable */
  hasValue: (variableId: string) => boolean
}>()
const emit = defineEmits<{
  update: [shared: HttpSettings | undefined, device: HttpSettings | undefined]
}>()
const { t } = useI18n()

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
 * command turned on without a rule for it, a rule or grant whose access is off,
 * a credential that could only go unencrypted to the internet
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
  for (const grant of settings.credentials) {
    const key = accessKeyOfOrigin(grant.origin)
    if (key === 'internetHttp')
      found.push(
        t('chatTools.http.warnPlainCredential', { origin: grant.origin })
      )
    else if (accessOf(key) === 'off')
      found.push(t('chatTools.http.warnAccessOff', { origin: grant.origin }))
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

const variableName = (id: string) =>
  props.secretVariables.find((variable) => variable.id === id)?.name ??
  t('chatTools.http.missingVariable')
const variableOptions = computed(() =>
  props.secretVariables.map((variable) => ({
    id: variable.id,
    name: variable.name,
  }))
)

const grantVariableId = ref<string | number | undefined>()
/** The variable picked, or the first one once the variables are there */
const pickedVariableId = computed(
  () => grantVariableId.value ?? props.secretVariables[0]?.id
)
const grantOrigin = ref('')
const grantHeader = ref('Authorization')
const grantPrefix = ref('Bearer ')
const newGrant = computed((): HttpCredentialGrant | undefined => {
  const origin = normalizedOrigin(grantOrigin.value)
  const variableId = String(pickedVariableId.value ?? '')
  const header = grantHeader.value.trim()
  if (!origin || !variableId || !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(header))
    return undefined
  return {
    variableId,
    origin,
    header,
    ...(grantPrefix.value ? { prefix: grantPrefix.value } : {}),
  }
})
const addGrant = () => {
  const grant = newGrant.value
  if (!grant) return
  emitSplit({
    ...merged.value,
    credentials: [
      ...merged.value.credentials.filter((item) => !isSameGrant(item, grant)),
      grant,
    ],
  })
  grantOrigin.value = ''
}
const removeGrant = (index: number) =>
  emitSplit({
    ...merged.value,
    credentials: merged.value.credentials.filter((_, at) => at !== index),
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
