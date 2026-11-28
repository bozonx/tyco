<template>
  <Teleport to="body">
    <MenuSurface
      ref="menuSurfaceRef"
      class="tab-context-menu"
      :style="style"
      role="menu"
      @focusout="onFocusout"
      @keydown="onKeydown"
      @keydown.escape.prevent.stop="emit('close')"
      @contextmenu.prevent
      @mousedown.prevent
    >
      <MenuItem
        v-for="item in items"
        :key="item.id"
        class="tab-context-menu__item"
        :label="item.label"
        :icon="item.icon"
        @click="select(item.id)"
      />
    </MenuSurface>
  </Teleport>
</template>

<script setup lang="ts">
import { type CSSProperties, computed, nextTick, onMounted, ref } from 'vue'

import { placeMenu } from '../../lib/editor/menu-placement'
import { focusMenuItem } from '../../lib/ui/menu-navigation'
import MenuItem from '../common/MenuItem.vue'
import MenuSurface from '../common/MenuSurface.vue'

export interface TabMenuItem {
  id: string
  label: string
  icon: string
}

/** The menu of a navigation tab: its settings, and what else the tab has */
const props = defineProps<{ x: number; y: number; items: TabMenuItem[] }>()

const emit = defineEmits<{
  (e: 'select', id: string): void
  (e: 'close'): void
}>()

const menuSurfaceRef = ref<InstanceType<typeof MenuSurface> | null>(null)
const position = ref({ x: props.x, y: props.y })
const isPlaced = ref(false)

const style = computed<CSSProperties>(() => ({
  position: 'fixed',
  left: `${position.value.x}px`,
  top: `${position.value.y}px`,
  visibility: isPlaced.value ? 'visible' : 'hidden',
  zIndex: 'var(--z-context-menu, 9999)',
}))

const surface = () => menuSurfaceRef.value?.$el as HTMLElement | undefined

function onFocusout(event: FocusEvent) {
  const next = event.relatedTarget as Node | null
  const element = surface()
  if (element && next && element.contains(next)) return
  emit('close')
}

function onKeydown(event: KeyboardEvent) {
  if (focusMenuItem(surface(), event.key)) event.preventDefault()
}

function select(id: string) {
  emit('select', id)
  emit('close')
}

onMounted(async () => {
  await nextTick()
  const element = surface()
  if (!element) return
  const { width, height } = element.getBoundingClientRect()
  position.value = placeMenu(
    { x: props.x, y: props.y },
    { width, height },
    'point',
    { width: window.innerWidth, height: window.innerHeight }
  )
  isPlaced.value = true
  element.focus()
})
</script>

<style scoped>
.tab-context-menu {
  min-width: 13rem;
  padding: var(--space-2xs);
  display: flex;
  flex-direction: column;
}
</style>
