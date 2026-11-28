<template>
  <Teleport to="body">
    <MenuSurface
      ref="menuSurfaceRef"
      class="tab-context-menu"
      :style="style"
      role="menu"
      @focusout="onFocusout"
      @keydown.escape.prevent.stop="emit('close')"
      @contextmenu.prevent
      @mousedown.prevent
    >
      <MenuItem
        class="tab-context-menu__item"
        :label="label"
        icon="mdi:cog-outline"
        @click="select"
      />
    </MenuSurface>
  </Teleport>
</template>

<script setup lang="ts">
import { type CSSProperties, computed, nextTick, onMounted, ref } from 'vue'

import { placeMenu } from '../../lib/editor/menu-placement'
import MenuItem from '../common/MenuItem.vue'
import MenuSurface from '../common/MenuSurface.vue'

/** The menu of a navigation tab: one item that opens its settings */
const props = defineProps<{ x: number; y: number; label: string }>()

const emit = defineEmits<{ (e: 'select'): void; (e: 'close'): void }>()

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

function select() {
  emit('select')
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
