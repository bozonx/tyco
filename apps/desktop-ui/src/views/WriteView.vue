<template>
  <div ref="containerRef" class="write-mode-container">
    <!-- an earlier correction stays while the user types on, marked as such -->
    <WriteLivePreview
      v-if="
        isLiveMode &&
        !isComposing &&
        (textCorrectionStore.liveStatus !== 'idle' ||
          Boolean(textCorrectionStore.liveCorrectedText))
      "
      ref="livePreviewRef"
      :status="textCorrectionStore.liveStatus"
      :text="textCorrectionStore.liveCorrectedText"
      :original-text="quickInputStore.value"
      :is-stale="isLivePreviewStale"
      @accept="handleAcceptLiveCorrection"
      @insert-original="insertOriginal"
    />
    <div ref="frameRef" class="write-frame">
      <WriteModeInput
        ref="inputRef"
        class="flex-1"
        :max-height="inputMaxHeight"
        @compositionstart="startComposition"
        @compositionend="isComposing = false"
        @blur="isComposing = false"
      />
    </div>
    <!-- mousedown.prevent keeps the focus and the caret in the input -->
    <div ref="hintRef" class="write-hint">
      <OverlayCloseButton
        class="write-close-action"
        @mousedown.prevent
        @click="cancelFromHint"
      />
      <div class="write-hint-actions">
        <ShortcutButton
          size="sm"
          :keys="['Shift', 'Space']"
          type="button"
          class="write-hint-action"
          @mousedown.prevent
          @click="nextFromHint"
        >
          <span>{{ t('menu.actions') }}</span>
        </ShortcutButton>
        <ShortcutButton
          size="sm"
          :keys="[submitShortcutLabel]"
          variant="primary"
          type="button"
          class="write-hint-action"
          @mousedown.prevent
          @click="submitFromHint"
        >
          <span>{{
            isOffMode ? t('write.insert') : t('write.correctAndInsert')
          }}</span>
        </ShortcutButton>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'

import OverlayCloseButton from '../components/overlay/OverlayCloseButton.vue'
import ShortcutButton from '../components/overlay/ShortcutButton.vue'
import WriteLivePreview from '../components/quick/WriteLivePreview.vue'
import WriteModeInput from '../components/quick/WriteModeInput.vue'
import { useCloseWindowInterceptor } from '../composables/use-close-window-interceptor'
import { useDismissibleLayer } from '../composables/use-dismissible-layer'
import { useI18n } from '../composables/use-i18n'
import { isLongEnoughForCorrection } from '../lib/correction/correction-length'
import {
  resolveInputKeyAction,
  resolveSubmitKey,
  submitShortcut,
} from '../lib/input-keys/input-keys'
import { maxInputHeight } from '../lib/quick-panel/input-height'
import { useCloseWindowStore } from '../stores/close-window'
import { useCorrectionWorkflowStore } from '../stores/correction-workflow'
import { useDesktopStore } from '../stores/desktop'
import { MenuModals, useMenuModalsStore } from '../stores/menu-modals'
import { useNavPanelStore } from '../stores/nav-panel'
import { useQuickInputStore } from '../stores/quick-input'
import { useTextCorrectionStore } from '../stores/text-correction'

const navPanelStore = useNavPanelStore()
const quickInputStore = useQuickInputStore()
const desktopStore = useDesktopStore()
const menuModalsStore = useMenuModalsStore()
const closeWindowStore = useCloseWindowStore()
const correctionWorkflowStore = useCorrectionWorkflowStore()
const textCorrectionStore = useTextCorrectionStore()

const { t } = useI18n()
const submitKey = computed(() =>
  resolveSubmitKey(desktopStore.userConfig?.editor?.submitKey)
)
const correctionMode = computed(
  () => desktopStore.userConfig?.quickWindow?.correctionMode ?? 'onSubmit'
)
const isLiveMode = computed(() => correctionMode.value === 'live')
const isOffMode = computed(() => correctionMode.value === 'off')
const prefetch = computed(
  () =>
    desktopStore.userConfig?.quickWindow?.isCorrectionPrefetchEnabled === true
)
const submitShortcutLabel = computed(() => submitShortcut(submitKey.value))

const containerRef = ref<HTMLElement | null>(null)
const inputRef = ref<InstanceType<typeof WriteModeInput> | null>(null)
const livePreviewRef = ref<InstanceType<typeof WriteLivePreview> | null>(null)
const frameRef = ref<HTMLElement | null>(null)
const hintRef = ref<HTMLElement | null>(null)
// the input grows up to the top of the window, then scrolls
const inputMaxHeight = ref(200)
const isComposing = ref(false)

const px = (value: string) => Number.parseFloat(value) || 0

function measureInputMaxHeight() {
  const container = containerRef.value
  const frame = frameRef.value
  const hint = hintRef.value
  if (!container || !frame || !hint || container.clientHeight === 0) return
  const frameStyle = getComputedStyle(frame)
  const livePreviewEl: HTMLElement | null = livePreviewRef.value?.$el ?? null
  const liveHeight = livePreviewEl?.offsetHeight ?? 0
  const gap = px(getComputedStyle(container).rowGap)
  inputMaxHeight.value = maxInputHeight({
    containerHeight: container.clientHeight,
    siblingsHeight: hint.offsetHeight + liveHeight,
    gapsHeight: gap * (livePreviewEl ? 2 : 1),
    frameChromeHeight:
      px(frameStyle.borderTopWidth) +
      px(frameStyle.borderBottomWidth) +
      px(frameStyle.paddingTop) +
      px(frameStyle.paddingBottom),
  })
}

let layoutObserver: ResizeObserver | undefined

const canCorrect = (text: string) => isLongEnoughForCorrection(text)

function resetNav() {
  navPanelStore.resetNavPanelState({ panelVisible: false })
}

resetNav()

/** The preview shows the correction of a text the user has typed on from */
const isLivePreviewStale = computed(
  () =>
    quickInputStore.value !== textCorrectionStore.liveResolvedText &&
    quickInputStore.value !== textCorrectionStore.liveCorrectedText
)

function handleAcceptLiveCorrection(corrected: string) {
  if (!acceptsInput() || menuModalsStore.pendingModal) return
  if (
    textCorrectionStore.getCachedLiveCorrection(quickInputStore.value) !==
    corrected
  )
    return
  quickInputStore.setValue(corrected)
  inputRef.value?.focus()
}

watch(
  () => [textCorrectionStore.liveCorrectedText, textCorrectionStore.liveStatus],
  () => nextTick(measureInputMaxHeight)
)

watch(
  () => desktopStore.desktopState?.activationId,
  () => {
    isComposing.value = false
    correctionWorkflowStore.cancelInsert()
    textCorrectionStore.resetLive()
    const { isWindowShown, mode } = desktopStore.desktopState
    if (isWindowShown && mode === 'quickInput') {
      menuModalsStore.cancelPending()
      menuModalsStore.closeAll()
      resetNav()
      quickInputStore.startSession()
      if (desktopStore.desktopState.quickInputText !== undefined)
        quickInputStore.replaceValue(desktopStore.desktopState.quickInputText)
      quickInputStore.requestFocus()
    }
  },
  { immediate: true }
)

function startComposition() {
  isComposing.value = true
  correctionWorkflowStore.cancelInsert()
  correctionWorkflowStore.cancelPrecorrection()
  textCorrectionStore.cancelLive()
}

watch(
  [
    () => quickInputStore.value,
    correctionMode,
    prefetch,
    isComposing,
    () => desktopStore.desktopState.activationId,
  ],
  ([text, mode, canPrefetch, composing], [previousText]) => {
    if (text !== previousText && menuModalsStore.pendingModal)
      correctionWorkflowStore.cancelInsert()
    if (
      composing ||
      !desktopStore.desktopState.isWindowShown ||
      desktopStore.desktopState.mode !== 'quickInput'
    )
      return
    if (mode === 'live') {
      correctionWorkflowStore.cancelPrecorrection()
      textCorrectionStore.handleLiveInput(text)
    } else {
      textCorrectionStore.resetLive()
      correctionWorkflowStore.schedulePrecorrection(
        mode === 'onSubmit' && canPrefetch && canCorrect(text) ? text : null
      )
    }
  },
  { immediate: true }
)

watch(
  () => desktopStore.desktopState?.isWindowShown,
  (isShown) => {
    if (!isShown) {
      isComposing.value = false
      correctionWorkflowStore.cancelInsert()
      correctionWorkflowStore.cancelPrecorrection()
      textCorrectionStore.resetLive()
    }
  }
)

// any close of the window, Ctrl+W too, stops what the input started; the
// close itself drops the text, which stays only in the history
useCloseWindowInterceptor(() => {
  if (desktopStore.desktopState.mode === 'quickInput') {
    correctionWorkflowStore.cancelInsert()
    correctionWorkflowStore.cancelPrecorrection()
    textCorrectionStore.resetLive()
    resetNav()
  }
  return false
})

function cancelAndClose() {
  closeWindowStore.closeAll()
}

/** Whether the input takes commands: not while a modal is over it. */
const acceptsInput = () =>
  !isComposing.value &&
  desktopStore.desktopState.isWindowShown &&
  desktopStore.desktopState.mode === 'quickInput' &&
  !menuModalsStore.hasOpenModal

function submitFromHint() {
  if (!acceptsInput() || menuModalsStore.pendingModal) return
  submit()
}

function insertOriginal() {
  if (
    !acceptsInput() ||
    menuModalsStore.pendingModal ||
    !isLiveMode.value ||
    textCorrectionStore.liveStatus !== 'error'
  )
    return
  void correctionWorkflowStore.insertDirect(quickInputStore.value)
}

function nextFromHint() {
  if (!acceptsInput() || menuModalsStore.pendingModal) return
  const text = quickInputStore.value
  if (!text.trim()) return
  // the text stays in the input until it leaves the app: a failed or
  // cancelled insertion keeps it, see `useQuickInputStore`
  void quickInputStore.flushHistory().catch(() => {})
  if (isLiveMode.value && canCorrect(text)) {
    void correctionWorkflowStore.nextLive(text)
    return
  }
  menuModalsStore.nextModal(MenuModals.INSERT, { text })
}

function cancelFromHint() {
  if (!acceptsInput()) return
  cancelAndClose()
}

/** Inserts a line break at the caret for the newline shortcut. */
async function insertNewline() {
  const input = inputRef.value
  const selection = input?.getSelection()
  const text = quickInputStore.value
  const start = selection?.start ?? text.length
  const end = selection?.end ?? text.length
  quickInputStore.setValue(`${text.slice(0, start)}\n${text.slice(end)}`)
  await nextTick()
  input?.focus()
  input?.select(start + 1, start + 1)
}

useDismissibleLayer({
  isOpen: acceptsInput,
  elements: () => [containerRef.value],
  canDismissOutside: false,
  keyboardPhase: 'bubble',
  dismiss: cancelAndClose,
})

function handleKeyDown(event: KeyboardEvent) {
  if (!acceptsInput() || event.defaultPrevented) return

  const action = resolveInputKeyAction(event, submitKey.value)
  if (action === 'cancel') return

  if (menuModalsStore.pendingModal) {
    if (action !== 'none') event.preventDefault()
    return
  }

  if (action !== 'none') {
    event.preventDefault()
    if (event.repeat) return
    if (action === 'actions') nextFromHint()
    else if (action === 'newline') void insertNewline()
    else submit()
    return
  }
  // Tab takes the live correction, as a click on the preview does
  if (
    event.key === 'Tab' &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    livePreviewRef.value?.canAccept
  ) {
    event.preventDefault()
    handleAcceptLiveCorrection(textCorrectionStore.liveCorrectedText)
    return
  }
  // the unused Enter variant neither sends nor breaks the line
  if (event.code === 'Enter' && !event.isComposing) event.preventDefault()
}

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown)
  layoutObserver = new ResizeObserver(measureInputMaxHeight)
  if (containerRef.value) layoutObserver.observe(containerRef.value)
  if (hintRef.value) layoutObserver.observe(hintRef.value)
  measureInputMaxHeight()
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeyDown)
  layoutObserver?.disconnect()
  correctionWorkflowStore.cancelInsert()
  correctionWorkflowStore.cancelPrecorrection()
  textCorrectionStore.resetLive()
})

function submit() {
  const text = quickInputStore.value
  if (!text.trim()) return
  // the text stays in the input until it leaves the app
  void quickInputStore.flushHistory().catch(() => {})
  // a text too short to correct goes out as typed
  if (isOffMode.value || !canCorrect(text)) {
    void correctionWorkflowStore.insertDirect(text)
  } else if (isLiveMode.value) {
    void correctionWorkflowStore.insertLive(text)
  } else {
    void correctionWorkflowStore.insert(text)
  }
}
</script>

<style scoped>
.write-mode-container {
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: var(--space-sm);
  width: 100%;
  height: 100%;
}

.write-frame {
  display: flex;
  align-items: center;
  min-height: 2.25rem;
  border: 1px solid var(--app-border);
  border-radius: var(--radius-lg);
  background-color: var(--app-quick-surface);
  backdrop-filter: var(--app-quick-backdrop);
  box-shadow: var(--app-shadow-md);
  transition:
    border-color var(--transition-fast),
    box-shadow var(--transition-fast);
  flex-shrink: 0;
}

.write-frame:focus-within {
  border-color: var(--color-primary);
  box-shadow: var(--app-shadow-sm), var(--app-focus-ring);
}

/* The window is transparent: the plate keeps the hint readable over whatever
   lies below it */
.write-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
  margin: 0;
  padding: 0.25rem 0.375rem 0.25rem 0.375rem;
  border: 1px solid var(--app-border);
  border-radius: var(--radius-lg);
  background-color: var(--app-quick-hint-surface);
  backdrop-filter: var(--app-quick-backdrop);
  box-shadow: var(--app-shadow-sm);
  font-size: var(--text-caption);
  color: var(--app-text-muted);
  flex-shrink: 0;
  width: 100%;
  box-sizing: border-box;
}

.write-hint-actions {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.write-close-action {
  flex-shrink: 0;
}

.write-hint-action.shortcut {
  width: auto;
  max-width: none;
}
</style>
