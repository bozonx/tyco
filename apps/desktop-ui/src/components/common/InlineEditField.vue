<template>
  <div ref="rootRef" class="inline-edit" @focusout="handleFocusOut">
    <div class="inline-edit-row">
      <FieldInput
        ref="inputRef"
        :model-value="modelValue"
        :class="inputClass"
        :placeholder="placeholder"
        :aria-label="label"
        :aria-invalid="error ? 'true' : undefined"
        :normalize="normalize"
        :size="size"
        :data-testid="testId"
        @update:model-value="emit('update:modelValue', $event)"
        @keydown.enter.prevent="emit('commit')"
        @keydown.esc.stop.prevent="emit('cancel')"
      />
      <IconButton
        icon="mdi:check"
        :size="size"
        :label="t('common.confirm')"
        :data-testid="testId && `${testId}-commit`"
        @click="emit('commit')"
      />
      <IconButton
        icon="mdi:close"
        :size="size"
        :label="t('common.cancel')"
        :data-testid="testId && `${testId}-cancel`"
        @click="emit('cancel')"
      />
    </div>
    <span v-if="error" class="inline-edit-error" role="alert">{{ error }}</span>
    <span v-else-if="note" class="inline-edit-note">{{ note }}</span>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import type { ControlSize } from '../../lib/ui/control-types'
import FieldInput from './FieldInput.vue'
import IconButton from './IconButton.vue'

/**
 * A value edited in place: Enter or the check applies it, Escape or the cross
 * drops it. Leaving the field applies it too, so typed text is not lost; the
 * parent keeps the field open while `error` is set
 */
withDefaults(
  defineProps<{
    modelValue: string
    /** The accessible name of the field */
    label: string
    placeholder?: string
    /** Why the value cannot be applied; shown instead of `note` */
    error?: string
    /** What applying the value will do */
    note?: string
    normalize?: (value: string) => string
    size?: ControlSize
    inputClass?: string
    testId?: string
  }>(),
  { size: 'sm' }
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'commit'): void
  (e: 'cancel'): void
}>()

const { t } = useI18n()

const rootRef = ref<HTMLElement | null>(null)
const inputRef = ref<InstanceType<typeof FieldInput> | null>(null)

/** Focus moving to the buttons is not leaving: they apply or drop it */
function handleFocusOut(event: FocusEvent) {
  const next = event.relatedTarget
  if (next instanceof Node && rootRef.value?.contains(next)) return
  emit('commit')
}

defineExpose({
  focus: () => inputRef.value?.focus(),
  select: () => inputRef.value?.select(),
})
</script>

<style scoped>
.inline-edit {
  display: flex;
  flex-direction: column;
  gap: var(--space-2xs);
  min-width: 0;
}

.inline-edit-row {
  display: flex;
  align-items: center;
  gap: var(--space-2xs);
  min-width: 0;
}

.inline-edit-error,
.inline-edit-note {
  font-size: var(--text-caption);
  line-height: var(--leading-normal);
}

.inline-edit-error {
  color: var(--color-error);
}

.inline-edit-note {
  color: var(--app-text-muted);
}
</style>
