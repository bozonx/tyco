<template>
  <FieldRow
    vertical
    density="compact"
    :label="t('variables.aiHttpOrigin')"
    :info="t('variables.aiHttpOriginHint')"
    :error="error"
  >
    <FieldInput
      :model-value="text ?? modelValue ?? ''"
      size="sm"
      class="font-mono"
      placeholder="https://api.example.com"
      :aria-label="t('variables.aiHttpOrigin')"
      @update:model-value="setText"
      @blur="commit"
      @keydown.enter="commit"
    />
  </FieldRow>
</template>

<script setup lang="ts">
import { ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { typedAiHttpOrigin } from '../../lib/variables/variables-settings'
import FieldInput from '../common/FieldInput.vue'
import FieldRow from '../common/FieldRow.vue'

/**
 * The only site where an AI request may send a secret variable: applied when
 * the field is left or Enter is pressed, and only when it is an origin
 */
const props = defineProps<{ modelValue: string | undefined }>()
const emit = defineEmits<{ 'update:modelValue': [origin: string | null] }>()
const { t } = useI18n()

/** The text being typed; undefined when it shows the saved site */
const text = ref<string>()
const error = ref<string>()

function setText(value: string) {
  text.value = value
  error.value = undefined
}

function commit() {
  if (text.value === undefined) return
  const origin = typedAiHttpOrigin(text.value)
  if (origin === undefined) {
    error.value = t('variables.aiHttpOriginInvalid')
    return
  }
  if (origin !== (props.modelValue ?? null)) emit('update:modelValue', origin)
  text.value = undefined
}
</script>
