<template>
  <div
    ref="groupRef"
    v-bind="groupAttrs()"
    class="segmented-control"
    :class="{ 'hide-labels': hideLabelsOnSmallScreens }"
    :data-size="size ?? 'md'"
    role="radiogroup"
    :aria-label="label"
  >
    <label
      v-for="(option, index) in options"
      :key="option.id"
      class="segmented-option"
      :class="{
        active: option.id === props.modelValue,
        'is-dragged':
          isSortable(index) && draggedIndex === index - (sortableFrom ?? 0),
      }"
      :style="shiftStyle(index)"
      :title="isSorting ? undefined : (option.title ?? option.name)"
      :data-sortable-item="isSortable(index) ? '' : undefined"
      @pointerdown="onPointerDown(index, $event)"
    >
      <input
        class="sr-only"
        type="radio"
        :disabled="controlAttrs().disabled"
        :required="controlAttrs().required"
        :name="name"
        :value="option.id"
        :aria-label="option.name"
        :checked="option.id === props.modelValue"
        @change="selectOption(option.id)"
      />
      <AppIcon v-if="option.icon" :icon="option.icon" size="sm" />
      <span class="option-label">{{ option.name }}</span>
    </label>
  </div>
</template>

<script setup lang="ts" generic="T extends string | number">
import { ref, useId } from 'vue'

import { useFieldControl } from '../../composables/use-field-control'
import { useSortableList } from '../../composables/use-sortable-list'
import type { ControlOption } from '../../lib/ui/control-option'
import type { ControlSize } from '../../lib/ui/control-types'
import { preventMouseFocus } from '../../lib/ui/focus'
import AppIcon from './AppIcon.vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  modelValue?: T
  label: string
  options: ControlOption<T>[]
  size?: ControlSize
  hideLabelsOnSmallScreens?: boolean
  /**
   * The options from this index on can be dragged into another order; the ones
   * before it stay where they are
   */
  sortableFrom?: number
}>()
const controlAttrs = useFieldControl({
  register: false,
  getLabel: () => props.label,
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: T): void
  /** Indexes among the sortable options */
  (e: 'move', from: number, to: number): void
}>()

const groupRef = ref<HTMLElement | null>(null)
const isSortable = (index: number) =>
  props.sortableFrom !== undefined && index >= props.sortableFrom
const { draggedIndex, isSorting, startDrag, itemOffset } = useSortableList(
  groupRef,
  (from, to) => emit('move', from, to),
  { axis: 'x', getItemKeys: () => props.options.map(({ id }) => id) }
)

function onPointerDown(index: number, event: PointerEvent) {
  if (isSortable(index) && !controlAttrs().disabled)
    startDrag(index - props.sortableFrom!, event)
  else preventMouseFocus(event)
}

function shiftStyle(index: number) {
  if (!isSortable(index)) return undefined
  const offset = itemOffset(index - props.sortableFrom!)
  return offset ? { transform: `translateX(${offset}px)` } : undefined
}

function groupAttrs() {
  const { disabled, required, ...attrs } = controlAttrs()
  return {
    ...attrs,
    'aria-disabled': disabled || undefined,
    'aria-required': required || undefined,
  }
}

function selectOption(id: T) {
  emit('update:modelValue', id)
}

// Radio groups need a unique name for arrow-key navigation within the group.
const name = useId()
</script>

<style scoped>
.segmented-control {
  display: inline-flex;
  flex-wrap: nowrap;
  white-space: nowrap;
  flex-shrink: 0;
  gap: var(--segment-gap);
  padding: var(--segment-padding);
  border-radius: var(--radius-md);
  background-color: var(--app-surface-sunken);
}

/*
 * Holds the visually hidden radio: without it, the absolutely positioned
 * input belongs to the page, and focusing it scrolls the whole page away
 */
.segmented-option {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: var(--segment-option-padding);
  border-radius: calc(var(--radius-md) - 2px);
  color: var(--app-text-muted);
  font-size: var(--text-control);
  font-weight: 500;
  line-height: 1.25;
  cursor: pointer;
  white-space: nowrap;
  transition:
    color var(--transition-fast),
    background-color var(--transition-fast),
    box-shadow var(--transition-fast);
}

.segmented-option.is-dragged {
  z-index: 1;
  box-shadow: var(--app-shadow-md);
  cursor: grabbing;
}

.segmented-option:has(:disabled) {
  opacity: 0.5;
  cursor: default;
}

.segmented-option:not(:has(:disabled)):hover {
  color: var(--color-base-content);
}

.segmented-option.active {
  background-color: var(--app-surface);
  color: var(--color-base-content);
  box-shadow: var(--app-shadow-segment);
}

.segmented-option:has(:focus-visible) {
  outline: var(--app-focus-outline-width) solid var(--color-primary);
  outline-offset: 1px;
}
.segmented-control[data-size='sm'] {
  padding: 2px;
  border: 1px solid var(--app-border-subtle);
}
.segmented-control[data-size='sm'] .segmented-option {
  padding: 0.25rem 0.5rem;
  font-size: var(--text-caption);
  line-height: 1;
}
@container (max-width: 40rem) {
  .hide-labels .option-label {
    display: none;
  }
  .segmented-control[data-size='sm'].hide-labels .segmented-option {
    padding: 0.3rem 0.4rem;
  }
}
.segmented-control[data-size='xs'] .segmented-option {
  padding: 0.125rem 0.375rem;
  font-size: var(--text-caption);
}
</style>
