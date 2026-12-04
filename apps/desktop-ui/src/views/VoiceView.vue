<template>
  <!-- the bar sits at the bottom like the quick input, without padding -->
  <div v-if="props.bar && !isInsertMenuVisible" class="voice-bar-layer">
    <VoiceRecognitionMenu
      variant="bar"
      target="external"
      finish-behavior="insertIntoTarget"
      :activation-mode="activationMode"
      :reference-text="referenceText"
      :can-switch-mode="isQuickWindow()"
      :keep-error-visible="isQuickWindow()"
      :can-collapse="props.bar"
      @corrected="handleCorrected"
      @cancelled="handleCancelled"
    />
  </div>
  <ContentPadding v-else>
    <VoiceRecognitionMenu
      v-if="!isInsertMenuVisible"
      target="external"
      finish-behavior="insertIntoTarget"
      :activation-mode="activationMode"
      :reference-text="referenceText"
      @corrected="handleCorrected"
      @cancelled="handleCancelled"
    />
    <template v-else>
      <InsertMenu
        :text="dictationResultText"
        :old-text="dictationOldText"
        :allow-insert-button="true"
        :shortcuts-disabled="menuModalsStore.hasOpenModal"
      />
    </template>
  </ContentPadding>
</template>

<script setup lang="ts">
import { computed, watch } from 'vue'

import ContentPadding from '../components/common/ContentPadding.vue'
import InsertMenu from '../components/menu/InsertMenu.vue'
import VoiceRecognitionMenu from '../components/menu/VoiceRecognitionMenu.vue'
import { useEditorNavigation } from '../composables/use-editor-navigation'
import { useVoiceResultStep } from '../composables/use-voice-result-step'
import { isQuickWindow } from '../lib/desktop/window'
import { APP_ROUTES } from '../lib/navigation/routes'
import type { VoiceFinishIntent } from '../lib/stt/voice-finish-intent'
import { appNavigation } from '../navigation'
import { type ActionItem, useActionMenuStore } from '../stores/action-menu'
import { useDesktopStore } from '../stores/desktop'
import { useIpcStore } from '../stores/ipc'
import { useMenuModalsStore } from '../stores/menu-modals'
import { useNavPanelStore } from '../stores/nav-panel'
import { useQuickInputStore } from '../stores/quick-input'
import { useVoiceInsertSpacingStore } from '../stores/voice-insert-spacing'
import { useVoiceReferenceStore } from '../stores/voice-reference'
import { useVoiceResultStore } from '../stores/voice-result'
import { useWindowStore } from '../stores/window'

const props = withDefaults(
  defineProps<{
    /** Dictate in a bar at the bottom of the screen, as the quick window does */
    bar?: boolean
  }>(),
  { bar: false }
)

const emit = defineEmits<{
  /** The dictation is over and its result is shown in the insert menu */
  (e: 'result-shown', shown: boolean): void
}>()

const navPanelStore = useNavPanelStore()
const menuModalsStore = useMenuModalsStore()
const windowStore = useWindowStore()
const desktopStore = useDesktopStore()
const actionMenuStore = useActionMenuStore()
const editorNavigation = useEditorNavigation()
const quickInput = useQuickInputStore()
const ipc = useIpcStore()

navPanelStore.resetNavPanelState({ panelVisible: false })
const voiceReferenceStore = useVoiceReferenceStore()
/** The source text is displayed for reference only. */
const referenceText = computed(() =>
  isQuickWindow()
    ? voiceReferenceStore.contextFor(desktopStore.desktopState.activationId)
    : undefined
)

/** Only the quick window is opened by the `voice` activation */
const activationMode = isQuickWindow() ? ('voice' as const) : undefined
const {
  isInsertMenuVisible,
  dictationResultText,
  dictationOldText,
  showResult,
  resetResult,
} = useVoiceResultStep(
  () => activationMode,
  // the quick window keeps the result until the user takes or drops it
  isQuickWindow() ? useVoiceResultStore().step : undefined
)

watch(isInsertMenuVisible, (shown) => emit('result-shown', shown), {
  immediate: true,
})

watch(
  () => [
    desktopStore.desktopState?.isWindowShown,
    desktopStore.desktopState?.mode,
    desktopStore.desktopState.activationId,
  ],
  ([isShown, mode, activationId], previous) => {
    // the quick window keeps an untaken result, see `useVoiceResultStore`
    if (isQuickWindow()) return
    if (!isShown || mode !== 'voice' || activationId !== previous?.[2]) {
      resetResult()
    }
  }
)

async function handleCorrected(
  resultText: string,
  recognizedText: string,
  _correctedText: string | undefined,
  intent: VoiceFinishIntent
) {
  if (intent === 'edit') {
    quickInput.startSession()
    quickInput.replaceValue(resultText)
    const transferred = await ipc.callOrNotify('activate_mode', {
      mode: 'quickInput',
      text: resultText,
    })
    if (!transferred.success) showResult(resultText, recognizedText)
    return
  }
  if (intent === 'copy') {
    void actionMenuStore.runDefaultAction('copyToClipboard', resultText)
    return
  }
  if (intent === 'editor') {
    editorNavigation.toEditor(resultText)
    return
  }
  if (typeof intent === 'object' && intent !== null) {
    actionMenuStore.openPage(0)
    showResult(resultText, recognizedText !== resultText ? recognizedText : '')
    const slotAction = actionMenuStore.getShortcutActions()[intent.slotIndex]
    if (slotAction && !slotAction.disabled) {
      void slotAction.action(resultText)
    }
    return
  }
  const insertAction = actionMenuStore
    .getDefaultActions()
    .find((action) => action.id === 'insertIntoWindow')
  // without a target window the text stays in the actions step, not lost
  if (intent !== 'next' && insertAction && desktopStore.canInsertIntoWindow) {
    void insertDictation(insertAction, resultText)
    return
  }
  actionMenuStore.openPage(0)
  showResult(resultText, recognizedText !== resultText ? recognizedText : '')
}

/** Inserts the dictation, apart from the one inserted into the window before */
async function insertDictation(insertAction: ActionItem, text: string) {
  const { spacing } = useVoiceInsertSpacingStore()
  const windowId = desktopStore.desktopState.windowId
  const inserted = spacing.textToInsert(windowId, text)
  await insertAction.action(inserted)
  spacing.remember(windowId, inserted)
}

function handleCancelled() {
  if (
    !desktopStore.desktopState.isWindowShown ||
    desktopStore.desktopState.mode !== 'voice'
  )
    return

  if (isQuickWindow()) {
    void windowStore.hide()
  } else {
    void appNavigation.push(APP_ROUTES.EDITOR.path)
  }
}
</script>

<style scoped>
.voice-bar-layer {
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  width: 100%;
  height: 100%;
}
</style>
