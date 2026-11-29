<template>
  <div class="shortcuts-list" :class="{ 'is-typing': effectiveTextFocused }">
    <!-- 5 columns x 3 rows grid for physical keyboard layout: qwert / asdfg / zxcvb -->
    <div
      v-if="hasPresetActions"
      class="shortcuts-grid-5x3"
      :class="{ 'is-dimmed': effectiveTextFocused }"
    >
      <template v-for="slot in slots" :key="slot.key">
        <ShortcutButton
          v-if="slot.action"
          size="sm"
          tile
          :icon="slot.action.icon"
          :content-key="
            pageIndex === undefined
              ? undefined
              : `${slot.action.id}:${slot.label}:${slot.action.icon}`
          "
          :motion-direction="motionDirection"
          :keys="[slot.key.toUpperCase()]"
          :disabled="slot.action.disabled"
          :title="actionTitle(slot.action, slot.label)"
          @click="slot.action.action(props.text || '')"
        >
          {{ slot.label }}
        </ShortcutButton>
        <div v-else class="shortcut-empty-slot" aria-hidden="true" />
      </template>
    </div>
    <!-- Primary / System actions row: Space/Enter, Tab, Esc -->
    <div
      v-if="props.spaceKey || props.isEditorButtonVisible"
      class="shortcuts-primary"
    >
      <ShortcutButton
        v-if="props.isEditorButtonVisible"
        :keys="editorKeys"
        :title="props.editorButtonLabel ?? t('shortcuts.insertIntoEditor')"
        @click="goToEditor"
      >
        {{ props.editorButtonLabel ?? t('shortcuts.insertIntoEditor') }}
      </ShortcutButton>

      <ShortcutButton
        v-if="props.spaceKey"
        :keys="primaryKeys"
        :disabled="props.spaceKey.disabled"
        :title="actionTitle(props.spaceKey, primaryLabel)"
        variant="primary"
        @click="props.spaceKey.action(props.text || '')"
      >
        {{ primaryLabel }}
      </ShortcutButton>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

import { useEditorNavigation } from '../../composables/use-editor-navigation'
import { useI18n } from '../../composables/use-i18n'
import { useInsertTarget } from '../../composables/use-insert-target'
import { useOverlayNav } from '../../composables/use-overlay-nav'
import {
  isCtrlEnter,
  isCtrlShiftEnter,
  isShiftSpace,
} from '../../lib/input-keys/input-keys'
import { isTextEntryTarget } from '../../lib/ui/text-entry-target'
import { type ActionItem } from '../../stores/action-menu'
import { SHORTCUT_SLOT_KEYS } from '../../types'
import ShortcutButton from './ShortcutButton.vue'

interface ShortcutSlotItem {
  key: string
  action?: ActionItem
  label?: string
}

const props = withDefaults(
  defineProps<{
    pageIndex?: number
    motionDirection?: number
    text?: string
    /** What `text` was transformed from, see `routeParams.toEditor`. */
    sourceText?: string
    spaceKey?: ActionItem
    isEditorButtonVisible?: boolean
    editorShortcut?: boolean
    editorButtonLabel?: string
    escVisible?: boolean
    escAction?: () => void
    escMode?: 'close' | 'back' | 'auto'
    leftLetterKeys?: (ActionItem | undefined)[]
    shortcutsDisabled?: boolean
    textFocused?: boolean
  }>(),
  {
    pageIndex: undefined,
    motionDirection: 1,
    text: '',
    sourceText: '',
    spaceKey: undefined,
    isEditorButtonVisible: false,
    editorShortcut: false,
    editorButtonLabel: undefined,
    escVisible: true,
    escAction: undefined,
    escMode: 'auto',
    leftLetterKeys: () => [],
    shortcutsDisabled: false,
    textFocused: undefined,
  }
)

const editorNavigation = useEditorNavigation()
const { t } = useI18n()
const insertTarget = useInsertTarget()
const { handleEsc } = useOverlayNav(() => ({
  escMode: props.escMode,
  onEsc: props.escAction,
}))

const isTextFocused = ref(false)

function updateFocusState() {
  isTextFocused.value = isTextEntryTarget(document.activeElement)
}

const effectiveTextFocused = computed(
  () => props.textFocused ?? isTextFocused.value
)

const primaryKeys = computed(() => {
  if (effectiveTextFocused.value) {
    return ['Ctrl', 'Enter']
  }
  return ['Space', 'Enter']
})

/** Whether the editor button is the secondary action with its own keys */
const hasEditorShortcut = computed(
  () => props.editorShortcut && props.isEditorButtonVisible
)

const editorKeys = computed(() => {
  if (!hasEditorShortcut.value) return []
  if (effectiveTextFocused.value) return ['Ctrl', 'Shift', 'Enter']
  return ['Shift', 'Space']
})

/**
 * Exactly 15 slots mapping 1:1 to physical keys: Row 1 (0..4): Q W E R T Row 2
 * (5..9): A S D F G Row 3 (10..14): Z X C V B
 */
const slots = computed<ShortcutSlotItem[]>(() =>
  SHORTCUT_SLOT_KEYS.map((key, index) => {
    const action = props.leftLetterKeys[index]
    const label = action ? getActionLabel(action) : ''
    return {
      key,
      action: label ? action : undefined,
      label: label || undefined,
    }
  })
)

/**
 * Text on screen when each key went down. A key acts on its release, and only
 * if it went down here and the text did not change meanwhile: the key that
 * opened this list, or a correction arriving mid-press, must not run an action
 * on a text the user has not seen
 */
const pressedKeys = new Map<string, string>()

watch(
  () => props.pageIndex,
  () => pressedKeys.clear(),
  { flush: 'sync' }
)

const handleWindowBlur = () => {
  pressedKeys.clear()
  isTextFocused.value = false
}

const hasPresetActions = computed(() =>
  slots.value.some((slot) => Boolean(slot.action))
)

onMounted(() => {
  updateFocusState()
  window.addEventListener('focusin', updateFocusState)
  window.addEventListener('focusout', updateFocusState)
  window.addEventListener('keydown', handleKeyDown)
  window.addEventListener('keyup', handleShortcutKeyUp)
  window.addEventListener('blur', handleWindowBlur)
})

onUnmounted(() => {
  window.removeEventListener('focusin', updateFocusState)
  window.removeEventListener('focusout', updateFocusState)
  window.removeEventListener('keydown', handleKeyDown)
  window.removeEventListener('keyup', handleShortcutKeyUp)
  window.removeEventListener('blur', handleWindowBlur)
})

/** Keys typed into a field belong to its text; only Escape stays a shortcut */
function isTypingKey(event: KeyboardEvent) {
  return event.code !== 'Escape' && isTextEntryTarget(event.target)
}

/** Whether Space/Enter on this target activates a focused clickable element */
function isClickableTarget(target: EventTarget | null) {
  return (
    target instanceof Element &&
    Boolean(target.closest('button, a, [role=button]'))
  )
}

function handleKeyDown(event: KeyboardEvent) {
  if (props.shortcutsDisabled || event.defaultPrevented || event.isComposing)
    return
  if (isCtrlEnter(event) && props.spaceKey && !props.spaceKey.disabled) {
    event.preventDefault()
    void props.spaceKey.action(props.text || '')
    return
  }
  if (isCtrlShiftEnter(event) && hasEditorShortcut.value) {
    event.preventDefault()
    goToEditor()
    return
  }
  if (isTypingKey(event)) {
    pressedKeys.delete(event.code)
    return
  }
  if (
    (event.code === 'Space' || event.code === 'Enter') &&
    isClickableTarget(event.target)
  ) {
    pressedKeys.delete(event.code)
    return
  }
  if (
    event.code === 'Tab' &&
    (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)
  ) {
    return
  }
  if (!event.repeat) pressedKeys.set(event.code, props.text)

  if (isShiftSpace(event) && hasEditorShortcut.value) {
    event.preventDefault()
    return
  }

  // Prevent browser default tab focus movement and space scroll
  if (
    (event.code === 'Space' || event.code === 'Enter') &&
    props.spaceKey &&
    !props.spaceKey.disabled
  ) {
    event.preventDefault()
  }
}

function handleShortcutKeyUp(event: KeyboardEvent) {
  const textAtKeyDown = pressedKeys.get(event.code)
  pressedKeys.delete(event.code)
  if (props.shortcutsDisabled || textAtKeyDown === undefined) return
  if (isTypingKey(event)) return
  if (
    (event.code === 'Space' || event.code === 'Enter') &&
    isClickableTarget(event.target)
  )
    return
  if (textAtKeyDown !== props.text) return
  if (isShiftSpace(event) && hasEditorShortcut.value) {
    event.preventDefault()
    goToEditor()
    return
  }
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return

  if (
    (event.code === 'Space' || event.code === 'Enter') &&
    props.spaceKey &&
    !props.spaceKey.disabled
  ) {
    void props.spaceKey.action(props.text || '')
  } else if (event.code === 'Escape' && props.escVisible) {
    event.preventDefault()
    handleEsc()
  } else {
    let codeLetter: string | undefined
    if (event.code.length === 4 && event.code.startsWith('Key')) {
      codeLetter = event.code.slice(3).toLowerCase()
    }

    const index = SHORTCUT_SLOT_KEYS.findIndex((key) => key === codeLetter)
    if (index >= 0) {
      const action = props.leftLetterKeys[index]
      if (action && !action.disabled) {
        void action.action(props.text || '')
      }
    }
  }
}

function goToEditor() {
  // Intentionally insert into the editor with replacement: replaces current editor content
  // directly without showing a diff comparison between existing text and new text.
  editorNavigation.toEditor(props.text)
}

const isInsertAction = (item?: ActionItem) => item?.id === 'insertIntoWindow'

/** An insert action names the application it inserts into, when known */
function getActionLabel(item?: ActionItem) {
  if (!item) return ''
  if (isInsertAction(item) && insertTarget.appName.value)
    return insertTarget.label.value
  return item.labelKey ? t(item.labelKey) : item.label || item.name || ''
}

/**
 * The primary insert action says so when there is no window to insert into, the
 * way every insert button does
 */
const primaryLabel = computed(() =>
  isInsertAction(props.spaceKey) && !insertTarget.canInsert.value
    ? t('menu.noInsertTarget')
    : getActionLabel(props.spaceKey)
)

function actionTitle(item: ActionItem, label = getActionLabel(item)) {
  if (item.hint) return `${label} (${item.hint})`
  if (isInsertAction(item)) return insertTarget.title.value ?? label
  return label
}
</script>

<style scoped>
.shortcuts-list {
  display: flex;
  flex-direction: column;
  gap: var(--quick-section-gap);
  width: 100%;
}

/* Footer: the main action sits last, at the right, like a dialog's confirm */
.shortcuts-primary {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: var(--space-sm);
  padding-top: var(--quick-section-gap);
  border-top: 1px solid var(--quick-divider);

  --shortcut-width: auto;
}

/* 5 x 3 tiles mirror the physical keys: an empty slot keeps its place */
.shortcuts-grid-5x3 {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  grid-auto-rows: var(--quick-tile-height);
  gap: var(--quick-tile-gap);
}

.shortcuts-grid-5x3.is-dimmed {
  opacity: 0.5;
  transition: opacity var(--transition-fast);
}

.shortcuts-grid-5x3.is-dimmed:hover {
  opacity: 0.85;
}

.shortcut-empty-slot {
  border: 1px dashed var(--quick-tile-empty-border);
  border-radius: var(--quick-tile-radius);
  opacity: 0.6;
}
</style>
