<template>
  <IconButton
    :size="size"
    :variant="variant"
    :tone="tone"
    :label="isCopied() ? (copiedLabel ?? t('common.copied')) : label"
    :icon="isCopied() ? 'mdi:check' : 'mdi:content-copy'"
    @click="handleCopy"
  />
</template>

<script setup lang="ts">
import { useCopyValue } from '../../composables/use-copy-value'
import { useI18n } from '../../composables/use-i18n'
import type {
  ButtonTone,
  ButtonVariant,
  ControlSize,
} from '../../lib/ui/control-types'
import IconButton from './IconButton.vue'

const props = defineProps<{
  value: string
  label: string
  copiedLabel?: string
  size?: ControlSize
  variant?: ButtonVariant
  tone?: ButtonTone
}>()

const emit = defineEmits<{ copied: [value: string] }>()

const { t } = useI18n()
const { copy, isCopied } = useCopyValue()

async function handleCopy() {
  if (await copy(props.value)) emit('copied', props.value)
}
</script>
