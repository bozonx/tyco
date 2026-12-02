<template>
  <ActionOverlayLayout
    :other-actions-text="draftText"
    :title="t(props.kind.titleKey)"
  >
    <template #preview>
      <ContextPreview
        v-model:text="draftText"
        editable
        :allow-disable="false"
      />
    </template>

    <template #actions>
      <ShortcutList
        v-if="hasRules"
        :text="draftText"
        :left-letter-keys="leftLetterKeys"
        :shortcuts-disabled="props.shortcutsDisabled"
      />
      <template v-else>
        <StateMessage :message="t(props.kind.emptyKey)" />
        <InlineNotice
          class="rule-library-notice"
          kind="info"
          :message="t(props.kind.emptyHintKey)"
        >
          <Button size="sm" variant="ghost" tabindex="-1" @click="openSettings">
            {{ t('common.openSettings') }}
          </Button>
        </InlineNotice>
      </template>
    </template>
  </ActionOverlayLayout>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useMenuStartup } from '../../composables/use-menu-startup'
import { useMenuStepRun } from '../../composables/use-menu-step-run'
import useToast from '../../composables/use-toast'
import { historyOperationOf } from '../../lib/history/history-operation'
import type { RuleLibraryMenuKind } from '../../lib/modals/rule-library-menu'
import {
  findSlotItem,
  slotItemLabel,
  slotItemList,
} from '../../lib/shortcut-slots/slot-library'
import type { ActionItem } from '../../stores/action-menu'
import { useDesktopStore } from '../../stores/desktop'
import { useInvocationsStore } from '../../stores/invocations'
import { useIpcStore } from '../../stores/ipc'
import { MenuModals, useMenuModalsStore } from '../../stores/menu-modals'
import Button from '../common/Button.vue'
import InlineNotice from '../common/InlineNotice.vue'
import StateMessage from '../common/StateMessage.vue'
import ActionOverlayLayout from '../overlay/ActionOverlayLayout.vue'
import ContextPreview from '../overlay/ContextPreview.vue'
import ShortcutList from '../overlay/ShortcutList.vue'

/** A menu of the rules of a library: the styles or the transformations */
const props = withDefaults(
  defineProps<{
    kind: RuleLibraryMenuKind
    text?: string
    shortcutsDisabled?: boolean
    /** Runs this rule immediately when the menu opens */
    itemId?: string
  }>(),
  { text: '', shortcutsDisabled: false, itemId: undefined }
)

const menuModalsStore = useMenuModalsStore()
const desktopStore = useDesktopStore()
const invocations = useInvocationsStore()
const ipcStore = useIpcStore()
const { toastKey } = useToast()
const runStep = useMenuStepRun()
const { t } = useI18n()

const draftStepId = menuModalsStore.currentStepId
const draftText = ref(props.text)
watch(
  () => props.text,
  (text) => {
    draftText.value = text
  }
)
watch(draftText, (text) => {
  const id = draftStepId
  if (id !== undefined) {
    const currentModal = menuModalsStore.currentStep?.modal
    if (
      currentModal === MenuModals.TRANSFORMATION ||
      currentModal === MenuModals.STYLING
    ) {
      menuModalsStore.updateStep(id, currentModal, { text })
    }
  }
})

onUnmounted(() => {
  if (menuModalsStore.pendingModal) {
    menuModalsStore.cancelPending()
  }
})

const library = () => props.kind.getLibrary(desktopStore.userConfig)

const leftLetterKeys = computed<(ActionItem | undefined)[]>(() =>
  slotItemList(library()).map((item) =>
    item?.rule.trim()
      ? { name: slotItemLabel(item), action: () => runItem(item.id) }
      : undefined
  )
)
const hasRules = computed(() => leftLetterKeys.value.some(Boolean))

function openSettings() {
  void ipcStore.callOrNotify('activate_mode', {
    mode: 'config',
    settingsTab: props.kind.settingsTab,
  })
}

async function runItem(itemId: string) {
  const item = findSlotItem(library()?.items, itemId)
  if (!item?.rule.trim()) {
    // e.g. removed in the settings while the menu was open
    toastKey('menu.ruleNotFound', 'warn')
    return
  }
  await runRule(item.rule, slotItemLabel(item))
}

useMenuStartup({
  getValue: () => props.itemId,
  consume: () => {
    const stepId = menuModalsStore.currentStepId
    if (stepId !== undefined) props.kind.clearStartupItem(stepId)
  },
  run: runItem,
})

async function runRule(rule: string, itemLabel?: string) {
  const trimmedText = draftText.value.trim()

  if (!trimmedText) {
    toastKey('toast.noTextToProcess', 'warn')
    return
  }

  if (trimmedText.length < props.kind.minTextLength) {
    toastKey('toast.textTooShortToProcess', 'warn')
    return
  }

  const leading = draftText.value.match(/^\s*/)?.[0] ?? ''
  const trailing = draftText.value.match(/\s*$/)?.[0] ?? ''

  await runStep({
    text: trimmedText,
    sourceText: draftText.value,
    operation: historyOperationOf(props.kind.operationId) ?? 'aiTask',
    instruction: { text: rule.trim(), inputKind: 'typed' },
    pending: itemLabel
      ? { ...props.kind.pending, label: itemLabel }
      : props.kind.pending,
    invoke: (signal) =>
      invocations.call(props.kind.operationId, trimmedText, {
        signal,
        operationConfig: { prompt: rule },
      }),
    // an empty result is a failed one: the tool has said so already
    read: (result) => {
      if (result.content == null) return null
      return leading || trailing
        ? `${leading}${result.content.trim()}${trailing}`
        : result.content
    },
    show: (newText) =>
      menuModalsStore.nextModal(MenuModals.DIFF, {
        oldText: draftText.value,
        newText,
      }),
  })
}
</script>

<style scoped>
.rule-library-notice {
  margin-top: var(--space-xs);
}
</style>
