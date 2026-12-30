<template>
  <div
    ref="containerRef"
    class="relative inline-block text-left"
    :title="disabled ? (title ?? (square ? label : undefined)) : undefined"
    @focusout="onFocusout"
    @keydown.esc="onEscape"
  >
    <Button
      ref="triggerRef"
      type="button"
      class="dropdown-trigger flex items-center gap-1"
      :size="size"
      :variant="variant"
      :active="isOpen"
      :square="square"
      :tone="tone"
      :disabled="disabled"
      :style="{ maxWidth: maxTriggerWidth }"
      :title="title ?? (square ? label : undefined)"
      :aria-expanded="isOpen"
      aria-haspopup="menu"
      :aria-controls="isOpen ? menuId : undefined"
      :aria-label="label ?? title ?? translate('common.more')"
      @keydown.down.stop.prevent="openAndFocus(0)"
      @keydown.up.stop.prevent="openAndFocus(-1)"
      @click="toggleMenu($event)"
    >
      <AppIcon v-if="icon" :icon="icon" size="md" />
      <span v-if="label && !square" class="truncate max-w-44 sm:max-w-64">{{
        label
      }}</span>
      <AppIcon
        v-if="!hideChevron"
        icon="mdi:chevron-down"
        size="md"
        class="opacity-70 transition-transform duration-150 shrink-0"
        :class="{ 'rotate-180': isOpen }"
      />
    </Button>

    <Teleport to="body" :disabled="!canTeleport">
      <MenuSurface
        v-if="isOpen"
        ref="surfaceRef"
        :style="panelStyle"
        :data-theme="panelTheme"
        @focusout="onFocusout"
        class="dropdown-panel min-w-44 max-w-80 max-h-72 overflow-y-auto overscroll-contain"
        :id="menuId"
        role="menu"
        :aria-label="label ?? title ?? translate('common.more')"
        @keydown="onMenuKeydown"
      >
        <template v-for="(item, index) in items" :key="index">
          <div
            v-if="item.separatorBefore"
            class="dropdown-divider"
            role="separator"
          />
          <div
            v-if="item.info"
            class="dropdown-item-row"
            :class="{ 'is-selected': item.selected }"
          >
            <MenuItem
              class="dropdown-item dropdown-item-in-row"
              :label="item.label"
              :icon="item.icon"
              :danger="item.danger"
              :role="item.selected === undefined ? undefined : 'menuitemradio'"
              :aria-checked="item.selected"
              :disabled="item.disabled"
              @click="selectItem(item, $event)"
            />
            <InfoTooltip
              class="dropdown-item-info"
              :text="item.info"
              placement="top"
              align="end"
              size="sm"
            />
          </div>
          <MenuItem
            v-else
            class="dropdown-item"
            :label="item.label"
            :icon="item.icon"
            :danger="item.danger"
            :role="item.selected === undefined ? undefined : 'menuitemradio'"
            :aria-checked="item.selected"
            :class="{ 'is-selected': item.selected }"
            :disabled="item.disabled"
            @click="selectItem(item, $event)"
          />
        </template>
      </MenuSurface>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, useId, watch, watchEffect } from 'vue'

import { useAnchoredPanel } from '../../composables/use-anchored-panel'
import { usePopover } from '../../composables/use-popover'
import { translate } from '../../lib/i18n'
import type {
  ButtonTone,
  ButtonVariant,
  ControlSize,
} from '../../lib/ui/control-types'
import { focusAfterTrigger } from '../../lib/ui/focus-navigation'
import { focusMenuItem, menuButtons } from '../../lib/ui/menu-navigation'
import AppIcon from './AppIcon.vue'
import Button from './Button.vue'
import InfoTooltip from './InfoTooltip.vue'
import MenuItem from './MenuItem.vue'
import MenuSurface from './MenuSurface.vue'

export interface DropdownMenuItem {
  label: string
  icon?: string
  info?: string
  danger?: boolean
  disabled?: boolean
  selected?: boolean
  separatorBefore?: boolean
  action: () => void | Promise<void>
}

const props = withDefaults(
  defineProps<{
    tone?: ButtonTone
    maxTriggerWidth?: string
    label?: string
    icon?: string
    title?: string
    size?: ControlSize
    variant?: ButtonVariant
    square?: boolean
    hideChevron?: boolean
    placement?: 'bottom' | 'top'
    align?: 'left' | 'right'
    disabled?: boolean
    items: DropdownMenuItem[]
  }>(),
  { size: 'sm', variant: 'ghost', disabled: false }
)

const emit = defineEmits<{
  /** The menu opened or closed, e.g. to watch what it lists only while open */
  (e: 'open-change', open: boolean): void
}>()

const menuId = useId()
const {
  isOpen,
  containerRef,
  triggerRef,
  panelRef,
  close,
  onFocusout,
  onEscape,
} = usePopover()

watch(isOpen, (open) => emit('open-change', open))
const surfaceRef = ref<InstanceType<typeof MenuSurface> | null>(null)
watchEffect(() => {
  panelRef.value = surfaceRef.value?.element ?? null
})
const canTeleport = computed(() => !containerRef.value?.closest('dialog'))
const {
  style: panelStyle,
  theme: panelTheme,
  updatePosition,
} = useAnchoredPanel({
  isOpen: () => isOpen.value,
  anchor: () => containerRef.value?.querySelector('button') ?? null,
  panel: () => panelRef.value,
  placement: () => props.placement ?? 'bottom',
  align: () => (props.align === 'right' ? 'end' : 'start'),
})

/** Focuses the enabled item at `index`; a negative index counts from the end */
async function openAndFocus(index: number) {
  if (props.disabled) return
  isOpen.value = true
  await nextTick()
  panelRef.value = surfaceRef.value?.element ?? null
  updatePosition()
  await nextTick()
  const items = menuButtons(panelRef.value)
  items.at(index)?.focus()
}
function toggleMenu(event?: MouseEvent) {
  if (props.disabled) return
  if (isOpen.value) close(!event || event.detail === 0)
  else void openAndFocus(0)
}
function onMenuKeydown(event: KeyboardEvent) {
  if (event.key === 'Tab') {
    event.preventDefault()
    const trigger = containerRef.value?.querySelector('button')
    if (event.shiftKey) close(true)
    else {
      if (trigger) focusAfterTrigger(trigger, panelRef.value)
      close()
    }
    return
  }
  if (focusMenuItem(panelRef.value, event.key)) {
    event.preventDefault()
    event.stopPropagation()
  }
}
const selectItem = async (item: DropdownMenuItem, event?: MouseEvent) => {
  close(!event || event.detail === 0)
  await item.action()
}
</script>

<style scoped>
.dropdown-panel {
  max-width: min(20rem, calc(100vw - 1rem));
  max-height: min(18rem, calc(100dvh - 1rem));
}
.dropdown-divider {
  border-top: 1px solid var(--app-border-subtle);
  margin: var(--space-xs) 0;
}
.dropdown-item.is-selected,
.dropdown-item-row.is-selected {
  background-color: var(--app-accent-soft);
  color: var(--color-primary);
}
.dropdown-item.is-selected:hover:not(:disabled),
.dropdown-item.is-selected:focus-visible {
  background-color: var(--app-accent-soft);
}
.dropdown-item-row {
  display: flex;
  align-items: center;
  border-radius: var(--radius-sm);
  transition: background-color var(--transition-fast);
}
.dropdown-item-row:hover:not(.is-selected) {
  background-color: var(--app-hover);
}
.dropdown-item-in-row {
  flex: 1;
  min-width: 0;
}
.dropdown-item-in-row:hover:not(:disabled) {
  background-color: transparent;
}
.dropdown-item-row.is-selected .dropdown-item-in-row {
  color: var(--color-primary);
}
.dropdown-item-info {
  flex-shrink: 0;
  margin-right: var(--space-xs);
}
</style>
