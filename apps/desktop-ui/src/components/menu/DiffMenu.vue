<template>
  <ActionOverlayLayout
    :title="
      t(props.replaceEditor ? 'editor.conflict.title' : 'menu.compareResult')
    "
    :preview-text="draftText"
    esc-mode="auto"
  >
    <template #header-extra>
      <IconButton
        v-if="draftText !== props.newText"
        icon="mdi:restore"
        :label="t('diff.resetResult')"
        size="sm"
        tabindex="-1"
        @click="draftText = props.newText"
      />
      <ActionPagesBar
        v-if="hasPages"
        :page-indexes="pageIndexes"
        :active-index="pageIndex"
        @select="selectPage"
      />
      <ResultViewModeToggle preset="diff" v-model="diffMode" />
    </template>

    <template #preview>
      <Diff
        :old-text="props.oldText"
        v-model:new-text="draftText"
        editable
        :mode="diffMode"
      />
    </template>

    <template #actions>
      <ShortcutList
        editor-shortcut
        :page-index="pageIndex"
        :motion-direction="motionDirection"
        :text="draftText"
        :source-text="props.oldText"
        :left-letter-keys="props.replaceEditor ? [] : leftLetterKeys"
        :space-key="props.replaceEditor ? replaceEditorAction : spaceKey"
        :is-editor-button-visible="!props.replaceEditor && !isEditorTarget"
        esc-mode="auto"
      />
    </template>
  </ActionOverlayLayout>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { usePersistedDiffMode } from '../../composables/use-persisted-view-mode'
import { useResultActions } from '../../composables/use-result-actions'
import { useViewModeArrowKeys } from '../../composables/use-view-mode-arrow-keys'
import type { DiffMenuParams } from '../../lib/modals/menu-modal-params'
import { MenuModals, useMenuModalsStore } from '../../stores/menu-modals'
import Diff from '../common/Diff.vue'
import IconButton from '../common/IconButton.vue'
import ActionOverlayLayout from '../overlay/ActionOverlayLayout.vue'
import ShortcutList from '../overlay/ShortcutList.vue'
import ActionPagesBar from './ActionPagesBar.vue'
import ResultViewModeToggle from './ResultViewModeToggle.vue'
import type { ActionItem } from '@tyco/plugin-sdk'

const props = defineProps<DiffMenuParams>()
const { t } = useI18n()
const menus = useMenuModalsStore()
const draftStepId = menus.currentStepId
const draftText = ref(props.draftText ?? props.newText)
watch(draftText, (value) => {
  if (draftStepId !== undefined)
    menus.updateStep(draftStepId, MenuModals.DIFF, { draftText: value })
})
watch(
  () => props.newText,
  (value) => {
    draftText.value = value
  }
)
const replaceEditorAction = computed<ActionItem>(() => ({
  id: 'replaceEditor',
  labelKey: 'editor.conflict.replace',
  icon: 'mdi:pencil-outline',
  action: async () => props.replaceEditor?.(draftText.value),
}))

const { diffMode, stepMode } = usePersistedDiffMode()

useViewModeArrowKeys(stepMode)

const {
  pageIndex,
  pageIndexes,
  hasPages,
  motionDirection,
  selectPage,
  leftLetterKeys,
  spaceKey,
  isEditorTarget,
} = useResultActions(() => props.oldText, {
  // resolving an editor conflict offers no letter actions to page through
  hasActionKeys: () => !props.replaceEditor,
})
</script>
