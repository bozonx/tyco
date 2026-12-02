<template>
  <div class="editor-toolbar flex flex-wrap items-center gap-2">
    <div
      data-testid="editor-toolbar-left"
      class="flex min-w-0 flex-[1_1_min-content] flex-wrap items-center gap-1"
    >
      <IconButton
        size="sm"
        variant="ghost"
        class="view-mode-toggle"
        :tone="isMarkupShown ? 'accent' : 'muted'"
        :active="isMarkupShown"
        :aria-pressed="isMarkupShown"
        @click="toggleShowMarkup"
        :label="viewModeTitle"
        :icon="
          isMarkupShown ? 'mdi:language-markdown-outline' : 'mdi:format-text'
        "
      />
      <IconButton
        size="sm"
        variant="ghost"
        :label="t('editor.search.title')"
        icon="mdi:magnify"
        @click="editorInputStore.requestSearch"
      />
      <DropdownMenu :label="t('editor.case')" :items="caseDropdownItems" />
      <DropdownMenu :label="t('editor.format')" :items="formatDropdownItems" />
      <div
        v-if="leftToolbarItems.length"
        class="toolbar-divider"
        aria-hidden="true"
      />
      <EditorToolbarItems :items="leftToolbarItems" />
    </div>

    <div
      data-testid="editor-toolbar-right"
      class="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1"
    >
      <EditorToolbarItems :items="rightToolbarItems" />
      <div
        v-if="rightToolbarItems.length"
        class="toolbar-divider"
        aria-hidden="true"
      />
      <IconButton
        size="sm"
        variant="ghost"
        :disabled="!editorInputStore.actionText().trim()"
        :label="
          scoped(
            isSavedAsFavorite
              ? t('action.savedAsFavorite')
              : t('action.saveAsFavorite')
          )
        "
        :icon="isSavedAsFavorite ? 'mdi:check' : 'mdi:bookmark-plus-outline'"
        @click="saveFavorite"
      />
      <IconButton
        v-if="desktopStore.userConfig.isInDevelopment"
        size="sm"
        variant="ghost"
        class="ask-ai"
        :disabled="!editorInputStore.value.trim()"
        @click="emit('ask-ai')"
        :label="scoped(t('editor.askAi'))"
        icon="mdi:chat-question-outline"
      />
      <IconButton
        size="sm"
        variant="ghost"
        @click="emit('styling')"
        :label="scoped(t('action.stylingMenu'))"
        icon="mdi:palette-outline"
      />
      <IconButton
        size="sm"
        variant="ghost"
        @click="emit('transformation')"
        :label="scoped(t('action.transformationMenu'))"
        icon="mdi:auto-fix"
      />
      <IconButton
        size="sm"
        variant="ghost"
        @click="emit('translation')"
        :label="scoped(t('action.translationMenu'))"
        icon="mdi:translate"
      />
      <IconButton
        size="sm"
        variant="ghost"
        :disabled="!insertTarget.canInsert.value"
        @click="emit('insert-to-window')"
        :label="scoped(insertLabel)"
        icon="mdi:application-export"
      />
      <Button
        size="sm"
        variant="neutral"
        icon="mdi:lightning-bolt-outline"
        :title="actionsLabel"
        @click="emit('open-actions')"
      >
        {{ actionsLabel }}
      </Button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'

import { useEditorActions } from '../../composables/use-editor-actions'
import { useI18n } from '../../composables/use-i18n'
import { useInsertTarget } from '../../composables/use-insert-target'
import { useMarkupMode } from '../../composables/use-markup-mode'
import useToast from '../../composables/use-toast'
import { scopedActionLabel } from '../../lib/editor/editor-toolbar-item'
import { addFavorite } from '../../lib/favorites/favorites-model'
import { useDesktopStore } from '../../stores/desktop'
import type { EditItem } from '../../stores/edit-menu'
import { useEditMenuStore } from '../../stores/edit-menu'
import { useEditorInputStore } from '../../stores/editor-input'
import { useToolbarStore } from '../../stores/toolbar'
import Button from '../common/Button.vue'
import DropdownMenu, { type DropdownMenuItem } from '../common/DropdownMenu.vue'
import IconButton from '../common/IconButton.vue'
import EditorToolbarItems from './EditorToolbarItems.vue'

const emit = defineEmits<{
  'open-actions': []
  'ask-ai': []
  styling: []
  transformation: []
  translation: []
  'insert-to-window': []
}>()

const editorInputStore = useEditorInputStore()
const editMenuStore = useEditMenuStore()
const toolbarStore = useToolbarStore()
const desktopStore = useDesktopStore()
const insertTarget = useInsertTarget()
/** The application when it is known; a disabled button speaks for itself */
const insertLabel = computed(() =>
  insertTarget.appName.value
    ? (insertTarget.title.value ?? t('action.insertIntoWindow'))
    : t('action.insertIntoWindow')
)
const { t } = useI18n()
const actionsLabel = computed(() => `${t('menu.actions')} (Esc)`)
const { toastKey, toastError } = useToast()

const isSavedAsFavorite = ref(false)
let savedFavoriteTimer: ReturnType<typeof setTimeout> | null = null

async function saveFavorite() {
  const text = editorInputStore.actionText().trim()
  if (!text) return
  const result = addFavorite(desktopStore.userConfig.favorites.items, text)
  if (!result.success) {
    if (result.reason === 'duplicate')
      toastKey('toast.favoriteAlreadyExists', 'warn')
    return
  }
  const response = await desktopStore.updateUserConfig({
    favorites: { items: result.items },
  })
  if (!response.success) {
    toastError(response.error)
    return
  }
  isSavedAsFavorite.value = true
  if (savedFavoriteTimer) clearTimeout(savedFavoriteTimer)
  savedFavoriteTimer = setTimeout(() => {
    isSavedAsFavorite.value = false
  }, 1500)
}

onUnmounted(() => {
  if (savedFavoriteTimer) clearTimeout(savedFavoriteTimer)
})
const { getLabel, doEdit } = useEditorActions()
const { isMarkupShown, toggleShowMarkup } = useMarkupMode()

const viewModeTitle = computed(() =>
  t(
    isMarkupShown.value
      ? 'editor.markup.switchToFormatted'
      : 'editor.markup.switchToSource'
  )
)

const toDropdownItem = (item: EditItem): DropdownMenuItem => ({
  label: getLabel(item),
  icon: item.icon,
  disabled: item.selectionOnly && !editorInputStore.hasSelection,
  action: () => doEdit(item),
})
const caseDropdownItems = computed(() =>
  editMenuStore.getCaseItems().map(toDropdownItem)
)
const formatDropdownItems = computed(() =>
  editMenuStore.getFormatItems().map(toDropdownItem)
)

const leftToolbarItems = computed(() => toolbarStore.getLeftToolbarItems())
const rightToolbarItems = computed(() => toolbarStore.getRightToolbarItems())

const scoped = (label: string) =>
  scopedActionLabel(label, editorInputStore.hasSelection, t)
</script>

<style scoped>
.editor-toolbar {
  padding: var(--space-xs) 0.375rem var(--space-xs) var(--space-md);
  border-bottom: 1px solid var(--app-border-subtle);
  background-color: var(--app-surface);
}

.toolbar-divider {
  flex: none;
  height: 1rem;
  margin-inline: var(--space-xs);
  border-inline-start: 1px solid var(--app-border);
}
</style>
