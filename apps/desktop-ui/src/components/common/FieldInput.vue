<template>
  <input
    ref="inputRef"
    v-bind="controlAttrs()"
    :data-size="size ?? 'md'"
    :type="type"
    :value="String(props.modelValue ?? '')"
    :placeholder="placeholder"
    :autofocus="autofocus"
    class="input"
    :class="{ 'is-plain': appearance === 'plain' }"
    @input="handleInput"
  />
</template>

<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue'

import { useFieldControl } from '../../composables/use-field-control'
import { useTextControl } from '../../composables/use-text-control'
import type { ControlSize } from '../../lib/ui/control-types'

defineOptions({ inheritAttrs: false })
const controlAttrs = useFieldControl()

const props = withDefaults(
  defineProps<{
    appearance?: 'default' | 'plain'
    size?: ControlSize
    modelValue?: string | number
    placeholder?: string
    type?: string
    autofocus?: boolean
    /**
     * Rewrites the text as it is typed, e.g. to capitals; it must map each
     * character to one, as the caret is kept where it was
     */
    normalize?: (value: string) => string
  }>(),
  { type: 'text' }
)

const inputRef = ref<HTMLInputElement | null>(null)
defineExpose(useTextControl(inputRef))

onMounted(() => {
  if (props.autofocus) {
    void nextTick(() => {
      inputRef.value?.focus()
    })
  }
})

const emit = defineEmits<{ (e: 'update:modelValue', value: string): void }>()

function handleInput(event: Event) {
  const input = event.target as HTMLInputElement
  let next = input.value
  if (props.normalize && !(event as InputEvent).isComposing) {
    const normalized = props.normalize(next)
    if (normalized !== next) {
      const { selectionStart, selectionEnd } = input
      input.value = normalized
      if (selectionStart !== null)
        input.setSelectionRange(selectionStart, selectionEnd ?? selectionStart)
      next = normalized
    }
  }

  emit('update:modelValue', next)
}
</script>

<style scoped>
input {
  width: 100%;
}
</style>
