<template>
  <ActionOverlayLayout
    :title="t('menu.reviewResult')"
    :preview-text="currentText"
    esc-mode="auto"
  >
    <template #header-extra>
      <div class="translation-header-tools">
        <IconButton
          v-if="currentText !== props.text"
          icon="mdi:restore"
          :label="t('diff.resetResult')"
          size="sm"
          tabindex="-1"
          @click="currentText = props.text"
        />
        <ActionPagesBar
          v-if="hasPages"
          :page-indexes="pageIndexes"
          :active-index="pageIndex"
          @select="selectPage"
        />
        <ResultViewModeToggle
          preset="parallel"
          v-if="props.sourceText"
          v-model="viewMode"
        />
        <div v-if="props.translationMeta" class="translation-provider-badge">
          <AppIcon icon="mdi:translate" size="sm" class="text-muted" />
          <span>{{ providerLabel }}</span>
          <span v-if="props.translationMeta.model" class="text-muted">
            · {{ props.translationMeta.model }}
          </span>
        </div>
      </div>
    </template>

    <template #preview>
      <div class="preview-menu-content">
        <InlineNotice
          v-if="qualityStatusText"
          class="translation-quality-alert"
          :kind="qualityStatusKind"
          :message="qualityStatusText"
        />
        <div class="flex-1 min-h-0">
          <ParallelTextPreview
            v-if="viewMode === 'split' && props.sourceText"
            :left-text="props.sourceText"
            :right-text="currentText"
            @update:right-text="currentText = $event"
          />
          <ResultTextEditor
            v-else
            v-model="currentText"
            :label="t('diff.modified')"
          />
        </div>
      </div>
    </template>

    <template #actions>
      <ShortcutList
        editor-shortcut
        :page-index="pageIndex"
        :motion-direction="motionDirection"
        :text="currentText"
        :source-text="props.sourceText"
        :left-letter-keys="leftLetterKeys"
        :space-key="spaceKey"
        :is-editor-button-visible="!isEditorTarget"
        esc-mode="auto"
      />
    </template>
  </ActionOverlayLayout>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { usePersistedTranslationViewMode } from '../../composables/use-persisted-view-mode'
import { useResultActions } from '../../composables/use-result-actions'
import { useViewModeArrowKeys } from '../../composables/use-view-mode-arrow-keys'
import type { PreviewMenuParams } from '../../lib/modals/menu-modal-params'
import { MenuModals, useMenuModalsStore } from '../../stores/menu-modals'
import AppIcon from '../common/AppIcon.vue'
import IconButton from '../common/IconButton.vue'
import InlineNotice from '../common/InlineNotice.vue'
import ParallelTextPreview from '../common/ParallelTextPreview.vue'
import ResultTextEditor from '../common/ResultTextEditor.vue'
import ActionOverlayLayout from '../overlay/ActionOverlayLayout.vue'
import ShortcutList from '../overlay/ShortcutList.vue'
import ActionPagesBar from './ActionPagesBar.vue'
import ResultViewModeToggle from './ResultViewModeToggle.vue'

const props = defineProps<PreviewMenuParams>()

const menus = useMenuModalsStore()
const draftStepId = menus.currentStepId
const currentText = ref(props.draftText ?? props.text)
watch(currentText, (value) => {
  if (draftStepId !== undefined)
    menus.updateStep(draftStepId, MenuModals.PREVIEW, { draftText: value })
})
watch(
  () => props.text,
  (newText) => {
    currentText.value = newText
  }
)

const { viewMode, stepMode } = usePersistedTranslationViewMode(() =>
  Boolean(props.sourceText)
)

useViewModeArrowKeys(stepMode, () => Boolean(props.sourceText))

const { t } = useI18n()

const providerLabel = computed(() => {
  if (props.translationMeta?.kind === 'llm') {
    return t('settings.translationProviderLlm')
  }
  const providerKeys: Record<string, string> = {
    deepl: 'settings.translationProviderDeepl',
    google: 'settings.translationProviderGoogle',
    google_translate: 'settings.translationProviderGoogle',
    'google-translate': 'settings.translationProviderGoogle',
    llm: 'settings.translationProviderLlm',
  }
  const key = providerKeys[props.translationMeta?.provider || '']
  return key ? t(key) : props.translationMeta?.provider
})

const problemCodes = computed(() => {
  const quality = props.translationMeta?.quality
  const problems = quality?.remainingProblems.length
    ? quality.remainingProblems
    : (quality?.problems ?? [])
  const uniqueLabels = [
    ...new Set(
      problems.map((problem) => t(`translationProblems.${problem.code}`))
    ),
  ]
  return uniqueLabels.join(', ')
})

const qualityStatusText = computed(() => {
  const quality = props.translationMeta?.quality
  if (!quality) return ''
  if (quality.repairFailed) {
    return problemCodes.value
      ? `${t('menu.translationQualityRepairFailed')}: ${problemCodes.value}`
      : t('menu.translationQualityRepairFailed')
  }
  if (quality.remainingProblems.length) {
    return `${t('menu.translationQualityRemaining')}: ${problemCodes.value}`
  }
  if (quality.repaired) {
    return t('menu.translationQualityRepaired')
  }
  if (quality.problems.length) {
    return `${t('menu.translationQualityProblems')}: ${problemCodes.value}`
  }
  return ''
})

const qualityStatusKind = computed<'info' | 'warning' | 'success'>(() => {
  const quality = props.translationMeta?.quality
  if (!quality) return 'info'
  if (
    quality.repairFailed ||
    quality.remainingProblems.length ||
    quality.problems.length
  ) {
    return 'warning'
  }
  if (quality.repaired) {
    return 'info'
  }
  return 'success'
})

const {
  pageIndex,
  pageIndexes,
  hasPages,
  motionDirection,
  selectPage,
  leftLetterKeys,
  spaceKey,
  isEditorTarget,
} = useResultActions(() => props.sourceText)
</script>

<style scoped>
.preview-menu-content {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
}

.translation-header-tools {
  display: flex;
  flex-wrap: wrap;
  min-width: 0;
  align-items: center;
  gap: var(--space-sm);
}

.translation-provider-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs);
  padding: 0.125rem 0.5rem;
  border-radius: var(--radius-sm);
  background-color: var(--app-surface-raised);
  border: 1px solid var(--app-border-subtle);
  font-size: var(--text-caption);
  color: var(--app-text-muted);
}

.translation-quality-alert {
  padding: var(--space-xs) var(--space-md);
  font-size: var(--text-control);
  border-bottom: 1px solid var(--app-border-subtle);
}
</style>
