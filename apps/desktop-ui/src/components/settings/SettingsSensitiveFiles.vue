<template>
  <SettingsSection
    :title="t('toolPermissions.sensitiveFilesTitle')"
    :info="t('toolPermissions.sensitiveFilesInfo')"
  >
    <template v-if="!hasDefaultPatterns" #actions>
      <Button
        size="xs"
        variant="ghost"
        icon="mdi:restore"
        @click="resetPatterns"
      >
        {{ t('settings.resetToDefault') }}
      </Button>
    </template>
    <FieldRow :label="t('toolPermissions.sensitiveFilesAccess')">
      <FieldSelect
        size="sm"
        :model-value="rules.access"
        :options="accessOptions"
        @update:model-value="setAccess"
      />
    </FieldRow>
    <FieldRow
      :label="t('toolPermissions.sensitiveFilesPatterns')"
      :info="t('toolPermissions.sensitiveFilesPatternsInfo')"
      vertical
      :separator="false"
    >
      <FieldTextArea
        :model-value="patternsText"
        :rows="6"
        auto-resize
        :max-auto-height="320"
        @update:model-value="updatePatterns"
        @blur="commitPatterns"
      />
    </FieldRow>
  </SettingsSection>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useSettingsContext } from '../../composables/use-settings-context'
import {
  hasDefaultSensitiveFilePatterns,
  withSensitiveFileAccess,
  withSensitiveFilePatterns,
} from '../../lib/chat-tools/sensitive-files-settings'
import Button from '../common/Button.vue'
import FieldRow from '../common/FieldRow.vue'
import FieldSelect from '../common/FieldSelect.vue'
import FieldTextArea from '../common/FieldTextArea.vue'
import SettingsSection from './SettingsSection.vue'
import {
  DEFAULT_SENSITIVE_FILE_PATTERNS,
  SENSITIVE_FILE_ACCESS_MODES,
  type SensitiveFileAccess,
  sensitiveFilePatternsOf,
  sensitiveFileRules,
} from '@tyco/shared'

const { t } = useI18n()
const { draft: userConfig } = useSettingsContext()

const rules = computed(() =>
  sensitiveFileRules(userConfig.value.tools.sensitiveFiles)
)
const hasDefaultPatterns = computed(() =>
  hasDefaultSensitiveFilePatterns(userConfig.value.tools)
)

const ACCESS_LABEL_KEYS: Record<SensitiveFileAccess, string> = {
  ask: 'toolPermissions.sensitiveFilesAsk',
  allow: 'toolPermissions.sensitiveFilesAllow',
  deny: 'toolPermissions.sensitiveFilesDeny',
}
const accessOptions = computed(() =>
  SENSITIVE_FILE_ACCESS_MODES.map((access) => ({
    id: access,
    name: t(ACCESS_LABEL_KEYS[access]),
  }))
)

function setAccess(value: string | number | undefined) {
  if (!SENSITIVE_FILE_ACCESS_MODES.includes(value as SensitiveFileAccess))
    return
  userConfig.value.tools = withSensitiveFileAccess(
    userConfig.value.tools,
    value as SensitiveFileAccess
  )
}

// the text keeps what is typed; the config gets the patterns it holds
const patternsText = ref(rules.value.patterns.join('\n'))
watch(
  () => rules.value.patterns,
  (patterns) => {
    if (
      JSON.stringify(patterns) !==
      JSON.stringify(sensitiveFilePatternsOf(patternsText.value))
    )
      patternsText.value = patterns.join('\n')
  }
)

function updatePatterns(text: string) {
  patternsText.value = text
  userConfig.value.tools = withSensitiveFilePatterns(
    userConfig.value.tools,
    sensitiveFilePatternsOf(text)
  )
}

/** Shows the patterns as they are matched */
function commitPatterns() {
  patternsText.value = rules.value.patterns.join('\n')
}

function resetPatterns() {
  userConfig.value.tools = withSensitiveFilePatterns(
    userConfig.value.tools,
    DEFAULT_SENSITIVE_FILE_PATTERNS
  )
}
</script>
